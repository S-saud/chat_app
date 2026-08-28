/**
 * Real-Time Chat Application Server (v2)
 * Node.js + Express.js + Socket.io
 *
 * Features:
 *  - User accounts (register/login) with hashed passwords
 *  - Multi-room chat + 1-to-1 direct messages (DMs)
 *  - Message history (persisted to a local JSON file store)
 *  - Emoji reactions on messages
 *  - File & image sharing (uploaded to disk, served statically)
 *  - Typing indicators, online user list
 *  - Message search within a room
 *  - 1-to-1 audio/video calling (WebRTC, mesh)
 *  - Group audio/video calling (WebRTC mesh — good for small groups)
 *  - Basic input sanitization & rate limiting
 *  - Graceful shutdown
 */

'use strict';

require('dotenv').config();

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const compression = require('compression');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const webpush = require('web-push');
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');
const { Server } = require('socket.io');

const db = require('./lib/db');

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const PORT = process.env.PORT || 3000;
const MAX_MESSAGE_LENGTH = 1000;
const MAX_USERNAME_LENGTH = 20;
const MIN_USERNAME_LENGTH = 3;
const MIN_PASSWORD_LENGTH = 6;
const MESSAGE_RATE_LIMIT = 8;        // max messages
const MESSAGE_RATE_WINDOW_MS = 5000;  // per 5 seconds
const DEFAULT_ROOM = 'general';
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10MB
const BLOCKED_EXTENSIONS = ['.exe', '.sh', '.bat', '.cmd', '.msi', '.com', '.scr'];
const QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const STATUS_EXPIRY_MS = 24 * 60 * 60 * 1000; // 24 hours, like WhatsApp Status
const HISTORY_PAGE_SIZE = 30;
const FEED_PAGE_SIZE = 10;
const MAX_GROUP_NAME_LENGTH = 40;

// ---------------------------------------------------------------------------
// Web Push (VAPID) setup — lets us notify users even when the browser tab
// (or the whole browser) is closed, via the browser's own push service.
// ---------------------------------------------------------------------------

const VAPID_PATH = path.join(__dirname, 'data', 'vapid.json');
function loadOrCreateVapidKeys() {
  const dir = path.dirname(VAPID_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(VAPID_PATH)) {
    return JSON.parse(fs.readFileSync(VAPID_PATH, 'utf-8'));
  }
  const keys = webpush.generateVAPIDKeys();
  fs.writeFileSync(VAPID_PATH, JSON.stringify(keys, null, 2));
  return keys;
}
const vapidKeys = loadOrCreateVapidKeys();
webpush.setVapidDetails('mailto:admin@example.com', vapidKeys.publicKey, vapidKeys.privateKey);

// ---------------------------------------------------------------------------
// WebAuthn (fingerprint / Face ID / Windows Hello) setup
// ---------------------------------------------------------------------------
//
// The actual biometric scan NEVER touches this server — it happens inside
// the user's device's secure hardware. The device just tells us "yes, this
// is genuinely the registered person" (a cryptographic proof), which is why
// a photocopy/fake finger can't fool it — that check happens in hardware we
// don't control and can't be tricked from here.
//
// NOTE: WebAuthn requires HTTPS in production (a plain http:// site only
// works for this on localhost). RP_ID should be your real domain once you
// deploy (e.g. "mychatapp.com"); it defaults to "localhost" for local dev.

const RP_NAME = process.env.RP_NAME || 'Real-Time Chat';
const RP_ID = process.env.RP_ID || 'localhost';
const ORIGIN = process.env.ORIGIN || `http://localhost:${PORT}`;

/** Temporary challenge storage while a WebAuthn ceremony is in progress.
 * Map<username, { challenge, expiresAt }> */
const webauthnChallenges = new Map();
function storeChallenge(key, challenge) {
  webauthnChallenges.set(key, { challenge, expiresAt: Date.now() + 5 * 60 * 1000 });
}
function consumeChallenge(key) {
  const entry = webauthnChallenges.get(key);
  webauthnChallenges.delete(key);
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry.challenge;
}

/** Sends a push notification to a user's subscribed devices, but only if
 * they have no currently-connected socket (i.e. the app is fully closed). */
function pushToOfflineUser(userId, payload) {
  const stillOnline = Array.from(onlineSockets.values()).some((u) => u.userId === userId);
  if (stillOnline) return;

  const subs = db.getPushSubscriptionsForUser(userId);
  subs.forEach((sub) => {
    webpush.sendNotification(sub, JSON.stringify(payload)).catch((err) => {
      // Subscription is no longer valid (user revoked permission, etc.) — clean it up.
      if (err.statusCode === 404 || err.statusCode === 410) {
        db.removePushSubscription(sub.endpoint);
      } else {
        console.error('Push send error:', err.message);
      }
    });
  });
}

// ---------------------------------------------------------------------------
// App / Server / Socket.io setup
// ---------------------------------------------------------------------------

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.CORS_ORIGIN || '*',
    methods: ['GET', 'POST'],
  },
  pingTimeout: 20000,
  pingInterval: 25000,
});

app.use(helmet({
  contentSecurityPolicy: false, // relaxed for inline demo client; tighten in real deployments
  crossOriginResourcePolicy: false,
}));
app.use(compression());
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok', uptime: process.uptime() });
});

// ---------------------------------------------------------------------------
// In-memory state
// ---------------------------------------------------------------------------

/** authTokens: Map<token, userId> — hydrated from disk on startup so a
 * server restart (including nodemon's dev-mode auto-restart) doesn't log
 * everyone out. */
const authTokens = new Map();
db.getAllSessions().forEach((s) => authTokens.set(s.token, s.userId));

/** onlineSockets: Map<socketId, { userId, username, room }> */
const onlineSockets = new Map();

/** rateLimits: Map<socketId, number[]> */
const rateLimits = new Map();

/** callParticipants: Map<room, Set<socketId>> — for group calls */
const callParticipants = new Map();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sanitize(input) {
  if (typeof input !== 'string') return '';
  return input.replace(/</g, '&lt;').replace(/>/g, '&gt;').trim();
}

function isValidUsername(name) {
  return (
    typeof name === 'string' &&
    /^[a-zA-Z0-9_]+$/.test(name) &&
    name.length >= MIN_USERNAME_LENGTH &&
    name.length <= MAX_USERNAME_LENGTH
  );
}

function isValidPassword(pw) {
  return typeof pw === 'string' && pw.length >= MIN_PASSWORD_LENGTH;
}

function isValidMessageText(msg) {
  return typeof msg === 'string' && msg.trim().length > 0 && msg.trim().length <= MAX_MESSAGE_LENGTH;
}

function isRateLimited(socketId) {
  const now = Date.now();
  const timestamps = rateLimits.get(socketId) || [];
  const recent = timestamps.filter((t) => now - t < MESSAGE_RATE_WINDOW_MS);
  if (recent.length >= MESSAGE_RATE_LIMIT) {
    rateLimits.set(socketId, recent);
    return true;
  }
  recent.push(now);
  rateLimits.set(socketId, recent);
  return false;
}

function randomAvatarColor() {
  const colors = ['#6366f1', '#22c55e', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899', '#8b5cf6', '#14b8a6'];
  return colors[Math.floor(Math.random() * colors.length)];
}

function makeToken() {
  return crypto.randomBytes(24).toString('hex');
}

function dmRoomName(userIdA, userIdB) {
  return `dm__${[userIdA, userIdB].sort().join('__')}`;
}

function isDmRoom(room) {
  return typeof room === 'string' && room.startsWith('dm__');
}

function groupRoomName(groupId) {
  return `group__${groupId}`;
}

function isGroupRoom(room) {
  return typeof room === 'string' && room.startsWith('group__');
}

function groupIdFromRoom(room) {
  return room.replace('group__', '');
}

function getRoomOnlineUsers(room) {
  const list = [];
  for (const [socketId, info] of onlineSockets.entries()) {
    if (info.room === room) list.push({ id: socketId, userId: info.userId, username: info.username });
  }
  return list;
}

function publicUser(user) {
  return { id: user.id, username: user.username, avatarColor: user.avatarColor, publicKey: user.publicKey || null, hasFingerprint: !!(user.credentials && user.credentials.length) };
}

// ---------------------------------------------------------------------------
// Auth REST API
// ---------------------------------------------------------------------------

app.post('/api/register', (req, res) => {
  const username = sanitize(req.body?.username);
  const password = req.body?.password;

  if (!isValidUsername(username)) {
    return res.status(400).json({ ok: false, error: 'Username must be 3-20 characters (letters, numbers, underscore only).' });
  }
  if (!isValidPassword(password)) {
    return res.status(400).json({ ok: false, error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` });
  }
  if (db.findUserByUsername(username)) {
    return res.status(409).json({ ok: false, error: 'Username already taken.' });
  }

  const passwordHash = bcrypt.hashSync(password, 10);
  const user = {
    id: crypto.randomUUID(),
    username,
    passwordHash,
    avatarColor: randomAvatarColor(),
    createdAt: Date.now(),
  };
  db.createUser(user);

  const token = makeToken();
  authTokens.set(token, user.id);
  db.saveSession(token, user.id);

  res.json({ ok: true, token, user: publicUser(user) });
});

app.post('/api/login', (req, res) => {
  const username = sanitize(req.body?.username);
  const password = req.body?.password;

  const user = db.findUserByUsername(username);
  if (!user || !user.passwordHash || !bcrypt.compareSync(String(password || ''), user.passwordHash)) {
    return res.status(401).json({ ok: false, error: user && !user.passwordHash ? 'This account uses fingerprint login only.' : 'Invalid username or password.' });
  }

  const token = makeToken();
  authTokens.set(token, user.id);
  db.saveSession(token, user.id);

  res.json({ ok: true, token, user: publicUser(user) });
});

app.post('/api/logout', (req, res) => {
  const token = req.headers['x-auth-token'];
  if (token) {
    authTokens.delete(token);
    db.deleteSession(token);
  }
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const token = req.headers['x-auth-token'];
  const userId = authTokens.get(token);
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated.' });
  const user = db.findUserById(userId);
  if (!user) return res.status(401).json({ ok: false, error: 'User not found.' });
  res.json({ ok: true, user: publicUser(user) });
});

// ---------------------------------------------------------------------------
// WebAuthn — fingerprint / Face ID signup & login
// ---------------------------------------------------------------------------

// Step 1 of signup-with-fingerprint: create a new (passwordless) account and
// ask the browser to start a registration ceremony with the device's
// biometric hardware.
app.post('/api/webauthn/register-options', async (req, res) => {
  const username = sanitize(req.body?.username);
  if (!isValidUsername(username)) {
    return res.status(400).json({ ok: false, error: 'Username must be 3-20 characters (letters, numbers, underscore only).' });
  }
  if (db.findUserByUsername(username)) {
    return res.status(409).json({ ok: false, error: 'Username already taken.' });
  }

  // Create the account now (with no password — fingerprint is the only credential)
  const user = {
    id: crypto.randomUUID(),
    username,
    passwordHash: null,
    avatarColor: randomAvatarColor(),
    credentials: [],
    createdAt: Date.now(),
  };
  db.createUser(user);

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: RP_ID,
    userID: Buffer.from(user.id),
    userName: user.username,
    attestationType: 'none',
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required', authenticatorAttachment: 'platform' },
  });
  storeChallenge(username, options.challenge);

  res.json({ ok: true, options, userId: user.id });
});

app.post('/api/webauthn/register-verify', async (req, res) => {
  const username = sanitize(req.body?.username);
  const attestationResponse = req.body?.response;
  const user = db.findUserByUsername(username);
  if (!user) return res.status(400).json({ ok: false, error: 'Account not found — please try signing up again.' });

  const expectedChallenge = consumeChallenge(username);
  if (!expectedChallenge) return res.status(400).json({ ok: false, error: 'Registration expired — please try again.' });

  try {
    const verification = await verifyRegistrationResponse({
      response: attestationResponse,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
    });
    if (!verification.verified || !verification.registrationInfo) {
      return res.status(400).json({ ok: false, error: 'Fingerprint registration could not be verified.' });
    }

    const { credential } = verification.registrationInfo;
    db.addCredentialToUser(user.id, {
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64'),
      counter: credential.counter,
      transports: attestationResponse.response?.transports || [],
    });

    const token = makeToken();
    authTokens.set(token, user.id);
    db.saveSession(token, user.id);

    res.json({ ok: true, token, user: publicUser(user) });
  } catch (err) {
    console.error('WebAuthn register-verify error:', err);
    res.status(400).json({ ok: false, error: 'Fingerprint registration failed. Your device may not support this, or the site needs HTTPS.' });
  }
});

// Add a fingerprint to an ALREADY logged-in account (e.g. one created with a password)
app.post('/api/webauthn/add-options', async (req, res) => {
  const token = req.headers['x-auth-token'];
  const userId = authTokens.get(token);
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated.' });
  const user = db.findUserById(userId);

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: RP_ID,
    userID: Buffer.from(user.id),
    userName: user.username,
    attestationType: 'none',
    excludeCredentials: (user.credentials || []).map((c) => ({ id: c.id, transports: c.transports })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required', authenticatorAttachment: 'platform' },
  });
  storeChallenge(`add:${user.username}`, options.challenge);
  res.json({ ok: true, options });
});

app.post('/api/webauthn/add-verify', async (req, res) => {
  const token = req.headers['x-auth-token'];
  const userId = authTokens.get(token);
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated.' });
  const user = db.findUserById(userId);

  const expectedChallenge = consumeChallenge(`add:${user.username}`);
  if (!expectedChallenge) return res.status(400).json({ ok: false, error: 'Request expired — please try again.' });

  try {
    const verification = await verifyRegistrationResponse({
      response: req.body?.response,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
    });
    if (!verification.verified || !verification.registrationInfo) {
      return res.status(400).json({ ok: false, error: 'Could not verify fingerprint.' });
    }
    const { credential } = verification.registrationInfo;
    db.addCredentialToUser(user.id, {
      id: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64'),
      counter: credential.counter,
      transports: req.body?.response?.response?.transports || [],
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('WebAuthn add-verify error:', err);
    res.status(400).json({ ok: false, error: 'Could not add fingerprint on this device.' });
  }
});

// Login with fingerprint. Supports both "I typed my username" and fully
// usernameless/discoverable login (leave username blank) on devices/browsers
// that support resident keys.
app.post('/api/webauthn/login-options', async (req, res) => {
  const username = sanitize(req.body?.username);
  let allowCredentials;
  const challengeKey = username || '__discoverable__';

  if (username) {
    const user = db.findUserByUsername(username);
    if (!user || !(user.credentials || []).length) {
      return res.status(400).json({ ok: false, error: 'No fingerprint registered for this username.' });
    }
    allowCredentials = user.credentials.map((c) => ({ id: c.id, transports: c.transports }));
  }

  const options = await generateAuthenticationOptions({
    rpID: RP_ID,
    userVerification: 'required',
    allowCredentials,
  });
  storeChallenge(challengeKey, options.challenge);
  res.json({ ok: true, options, challengeKey });
});

app.post('/api/webauthn/login-verify', async (req, res) => {
  const { challengeKey, response } = req.body || {};
  const expectedChallenge = consumeChallenge(challengeKey);
  if (!expectedChallenge) return res.status(400).json({ ok: false, error: 'Login expired — please try again.' });

  const user = db.findUserByCredentialId(response?.id);
  if (!user) return res.status(400).json({ ok: false, error: 'Unrecognized fingerprint credential.' });
  const credential = user.credentials.find((c) => c.id === response.id);

  try {
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: ORIGIN,
      expectedRPID: RP_ID,
      credential: {
        id: credential.id,
        publicKey: Buffer.from(credential.publicKey, 'base64'),
        counter: credential.counter,
        transports: credential.transports,
      },
    });
    if (!verification.verified) {
      return res.status(400).json({ ok: false, error: 'Fingerprint could not be verified.' });
    }
    db.updateCredentialCounter(user.id, credential.id, verification.authenticationInfo.newCounter);

    const token = makeToken();
    authTokens.set(token, user.id);
    db.saveSession(token, user.id);

    res.json({ ok: true, token, user: publicUser(user) });
  } catch (err) {
    console.error('WebAuthn login-verify error:', err);
    res.status(400).json({ ok: false, error: 'Fingerprint login failed.' });
  }
});

// ---------------------------------------------------------------------------
// E2EE public key exchange (for encrypted direct messages)
// ---------------------------------------------------------------------------

app.post('/api/e2ee/public-key', (req, res) => {
  const token = req.headers['x-auth-token'];
  const userId = authTokens.get(token);
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated.' });
  const publicKeyJwk = req.body?.publicKey;
  if (!publicKeyJwk || typeof publicKeyJwk !== 'object') {
    return res.status(400).json({ ok: false, error: 'Invalid public key.' });
  }
  db.setUserPublicKey(userId, publicKeyJwk);
  res.json({ ok: true });
});

app.get('/api/users', (req, res) => {
  const token = req.headers['x-auth-token'];
  if (!authTokens.has(token)) return res.status(401).json({ ok: false, error: 'Not authenticated.' });
  res.json({ ok: true, users: db.getAllUsersPublic() });
});

app.get('/api/search', (req, res) => {
  const token = req.headers['x-auth-token'];
  if (!authTokens.has(token)) return res.status(401).json({ ok: false, error: 'Not authenticated.' });

  const room = sanitize(req.query.room);
  const query = sanitize(req.query.q);
  if (!room || !query) return res.status(400).json({ ok: false, error: 'room and q are required.' });

  const results = db.searchMessages(room, query);
  res.json({ ok: true, results });
});

// ---------------------------------------------------------------------------
// Private groups (invite-only rooms)
// ---------------------------------------------------------------------------

app.post('/api/groups', (req, res) => {
  const token = req.headers['x-auth-token'];
  const userId = authTokens.get(token);
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated.' });

  const name = sanitize(req.body?.name);
  const memberUsernames = Array.isArray(req.body?.memberUsernames) ? req.body.memberUsernames : [];

  if (!name || name.length > MAX_GROUP_NAME_LENGTH) {
    return res.status(400).json({ ok: false, error: `Group name must be 1-${MAX_GROUP_NAME_LENGTH} characters.` });
  }

  const memberIds = new Set([userId]);
  for (const uname of memberUsernames) {
    const u = db.findUserByUsername(sanitize(uname));
    if (u) memberIds.add(u.id);
  }
  if (memberIds.size < 2) {
    return res.status(400).json({ ok: false, error: 'Add at least one other valid member.' });
  }

  const group = db.createGroup({
    id: crypto.randomUUID(),
    name,
    ownerId: userId,
    members: Array.from(memberIds),
    createdAt: Date.now(),
  });

  // Notify any currently-online members that they've been added to a new group
  group.members.forEach((memberId) => {
    for (const [socketId, info] of onlineSockets.entries()) {
      if (info.userId === memberId) {
        io.to(socketId).emit('group:added', { group });
      }
    }
  });

  res.json({ ok: true, group });
});

app.get('/api/groups', (req, res) => {
  const token = req.headers['x-auth-token'];
  const userId = authTokens.get(token);
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated.' });
  res.json({ ok: true, groups: db.getUserGroups(userId) });
});

// ---------------------------------------------------------------------------
// Web Push subscriptions
// ---------------------------------------------------------------------------

app.get('/api/push/vapid-public-key', (req, res) => {
  res.json({ ok: true, publicKey: vapidKeys.publicKey });
});

app.post('/api/push/subscribe', (req, res) => {
  const token = req.headers['x-auth-token'];
  const userId = authTokens.get(token);
  if (!userId) return res.status(401).json({ ok: false, error: 'Not authenticated.' });

  const subscription = req.body?.subscription;
  if (!subscription || !subscription.endpoint) {
    return res.status(400).json({ ok: false, error: 'Invalid subscription.' });
  }
  db.savePushSubscription(userId, subscription);
  res.json({ ok: true });
});

app.post('/api/push/unsubscribe', (req, res) => {
  const endpoint = req.body?.endpoint;
  if (endpoint) db.removePushSubscription(endpoint);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// File upload (images, documents, audio, etc.)
// ---------------------------------------------------------------------------

const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const safeName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
    cb(null, safeName);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_BYTES },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (BLOCKED_EXTENSIONS.includes(ext)) {
      return cb(new Error('This file type is not allowed.'));
    }
    cb(null, true);
  },
});

app.post('/api/upload', (req, res) => {
  const token = req.headers['x-auth-token'];
  if (!authTokens.has(token)) return res.status(401).json({ ok: false, error: 'Not authenticated.' });

  upload.single('file')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'File too large (max 10MB).' : (err.message || 'Upload failed.');
      return res.status(400).json({ ok: false, error: msg });
    }
    if (!req.file) return res.status(400).json({ ok: false, error: 'No file provided.' });

    res.json({
      ok: true,
      file: {
        url: `/uploads/${req.file.filename}`,
        filename: sanitize(req.file.originalname),
        mimetype: req.file.mimetype,
        size: req.file.size,
      },
    });
  });
});

// ---------------------------------------------------------------------------
// Socket.io auth middleware
// ---------------------------------------------------------------------------

io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  const userId = authTokens.get(token);
  if (!userId) return next(new Error('unauthorized'));

  const user = db.findUserById(userId);
  if (!user) return next(new Error('unauthorized'));

  socket.userId = user.id;
  socket.username = user.username;
  next();
});

// ---------------------------------------------------------------------------
// Socket.io event handling
// ---------------------------------------------------------------------------

io.on('connection', (socket) => {
  console.log(`[connect] ${socket.username} connected (${socket.id})`);

  let currentRoom = null;

  // --- Join / switch room --------------------------------------------------
  socket.on('room:join', (payload, callback) => {
    try {
      let room = sanitize(payload?.room) || DEFAULT_ROOM;
      let targetUser = null;
      let groupInfo = null;

      // Direct-message shortcut: { targetUserId }
      if (payload?.targetUserId) {
        targetUser = db.findUserById(payload.targetUserId);
        if (!targetUser) return callback?.({ ok: false, error: 'User not found.' });
        room = dmRoomName(socket.userId, targetUser.id);
      }

      // Group shortcut: { groupId }
      if (payload?.groupId) {
        groupInfo = db.findGroupById(payload.groupId);
        if (!groupInfo) return callback?.({ ok: false, error: 'Group not found.' });
        if (!groupInfo.members.includes(socket.userId)) {
          return callback?.({ ok: false, error: 'You are not a member of this group.' });
        }
        room = groupRoomName(groupInfo.id);
      }

      if (isDmRoom(room) && !room.includes(socket.userId)) {
        return callback?.({ ok: false, error: 'Not allowed to join this conversation.' });
      }
      if (isGroupRoom(room) && !db.isGroupMember(groupIdFromRoom(room), socket.userId)) {
        return callback?.({ ok: false, error: 'You are not a member of this group.' });
      }

      // Leave previous room
      if (currentRoom) {
        socket.leave(currentRoom);
        onlineSockets.delete(socket.id);
        if (!isDmRoom(currentRoom) && !isGroupRoom(currentRoom)) {
          socket.to(currentRoom).emit('system:message', {
            type: 'leave',
            text: `${socket.username} has left the chat.`,
            timestamp: Date.now(),
          });
          io.to(currentRoom).emit('room:users', getRoomOnlineUsers(currentRoom));
        }
      }

      currentRoom = room;
      socket.join(room);
      onlineSockets.set(socket.id, { userId: socket.userId, username: socket.username, room });

      if (!isDmRoom(room) && !isGroupRoom(room)) {
        socket.to(room).emit('system:message', {
          type: 'join',
          text: `${socket.username} has joined the chat.`,
          timestamp: Date.now(),
        });
        io.to(room).emit('room:users', getRoomOnlineUsers(room));
      }

      const { messages: history, hasMore } = db.getRoomHistory(room, {
        limit: HISTORY_PAGE_SIZE,
        forUserId: socket.userId,
      });

      // Mark all messages from others as delivered/read now that this user has opened the room
      const unreadIds = history.filter((m) => m.userId !== socket.userId).map((m) => m.id);
      if (unreadIds.length) {
        const updates = db.markMessagesRead(unreadIds, socket.userId);
        updates.forEach((u) => io.to(room).emit('message:read-update', u));
      }

      callback?.({
        ok: true,
        room,
        isDm: isDmRoom(room),
        isGroup: isGroupRoom(room),
        targetUser: targetUser ? publicUser(targetUser) : null,
        group: groupInfo,
        history,
        hasMore,
      });

      console.log(`[join] ${socket.username} -> room "${room}"`);
    } catch (err) {
      console.error('Error in room:join handler:', err);
      callback?.({ ok: false, error: 'Server error while joining room.' });
    }
  });

  // --- Load older messages (infinite scroll upward) ---------------------------
  socket.on('message:loadMore', ({ beforeTimestamp }, callback) => {
    if (!currentRoom) return callback?.({ ok: false, error: 'Join a room first.' });
    const { messages, hasMore } = db.getRoomHistory(currentRoom, {
      limit: HISTORY_PAGE_SIZE,
      beforeTimestamp,
      forUserId: socket.userId,
    });
    callback?.({ ok: true, messages, hasMore });
  });

  // --- Chat message (text and/or file attachment) ---------------------------
  socket.on('message:send', (payload, callback) => {
    try {
      if (!currentRoom) return callback?.({ ok: false, error: 'Join a room first.' });
      if (isRateLimited(socket.id)) return callback?.({ ok: false, error: 'You are sending messages too fast.' });

      const text = payload?.text ? sanitize(payload.text) : '';
      const attachment = payload?.attachment;
      const encrypted = payload?.encrypted; // { ciphertext, iv } — only used for DMs (E2EE)

      let safeEncrypted = null;
      if (encrypted && isDmRoom(currentRoom)) {
        if (typeof encrypted.ciphertext !== 'string' || typeof encrypted.iv !== 'string' ||
            encrypted.ciphertext.length > 4000 || encrypted.iv.length > 200) {
          return callback?.({ ok: false, error: 'Invalid encrypted payload.' });
        }
        // NOTE: this is opaque ciphertext — the server cannot read it, so it is
        // stored and relayed as-is without any text validation on its contents.
        safeEncrypted = { ciphertext: encrypted.ciphertext, iv: encrypted.iv };
      }

      if (!text && !attachment && !safeEncrypted) return callback?.({ ok: false, error: 'Empty message.' });
      if (text && !isValidMessageText(text)) return callback?.({ ok: false, error: 'Invalid message text.' });

      let safeAttachment = null;
      if (attachment && typeof attachment.url === 'string' && attachment.url.startsWith('/uploads/')) {
        safeAttachment = {
          url: attachment.url,
          filename: sanitize(attachment.filename || 'file'),
          mimetype: sanitize(attachment.mimetype || 'application/octet-stream'),
          size: Number(attachment.size) || 0,
        };
      }

      const message = {
        id: crypto.randomUUID(),
        room: currentRoom,
        userId: socket.userId,
        username: socket.username,
        text: text || null,
        encrypted: safeEncrypted,
        attachment: safeAttachment,
        reactions: {},
        timestamp: Date.now(),
      };

      db.saveMessage(message);
      io.to(currentRoom).emit('message:new', message);

      // Push-notify offline recipients (only for DMs and private groups, where
      // we know exactly who the intended audience is).
      if (isDmRoom(currentRoom)) {
        const otherId = currentRoom.replace('dm__', '').split('__').find((id) => id !== socket.userId);
        if (otherId) {
          pushToOfflineUser(otherId, {
            title: socket.username,
            body: safeEncrypted ? '🔒 New encrypted message' : (message.text || (message.attachment ? `Sent a file: ${message.attachment.filename}` : 'New message')),
            room: currentRoom,
          });
        }
      } else if (isGroupRoom(currentRoom)) {
        const group = db.findGroupById(groupIdFromRoom(currentRoom));
        if (group) {
          group.members.filter((id) => id !== socket.userId).forEach((memberId) => {
            pushToOfflineUser(memberId, {
              title: `${socket.username} in ${group.name}`,
              body: message.text || (message.attachment ? `Sent a file: ${message.attachment.filename}` : 'New message'),
              room: currentRoom,
            });
          });
        }
      }

      callback?.({ ok: true, message });
    } catch (err) {
      console.error('Error in message:send handler:', err);
      callback?.({ ok: false, error: 'Server error while sending message.' });
    }
  });

  // --- Edit / delete messages -------------------------------------------------
  socket.on('message:edit', ({ messageId, text }, callback) => {
    try {
      if (!currentRoom) return callback?.({ ok: false, error: 'Join a room first.' });
      const newText = sanitize(text);
      if (!isValidMessageText(newText)) return callback?.({ ok: false, error: 'Invalid message text.' });

      const updated = db.editMessage(messageId, socket.userId, newText);
      if (!updated) return callback?.({ ok: false, error: 'Cannot edit this message.' });

      io.to(currentRoom).emit('message:edited', { messageId, text: newText });
      callback?.({ ok: true });
    } catch (err) {
      console.error('Error in message:edit handler:', err);
      callback?.({ ok: false, error: 'Server error while editing message.' });
    }
  });

  socket.on('message:delete', ({ messageId, forEveryone }, callback) => {
    try {
      if (!currentRoom) return callback?.({ ok: false, error: 'Join a room first.' });
      const updated = db.deleteMessage(messageId, socket.userId, !!forEveryone);
      if (!updated) return callback?.({ ok: false, error: 'Cannot delete this message.' });

      if (forEveryone) {
        io.to(currentRoom).emit('message:deleted', { messageId, forEveryone: true });
      } else {
        // "Delete for me" only affects the requester's own view
        socket.emit('message:deleted', { messageId, forEveryone: false });
      }
      callback?.({ ok: true });
    } catch (err) {
      console.error('Error in message:delete handler:', err);
      callback?.({ ok: false, error: 'Server error while deleting message.' });
    }
  });

  // --- Read receipts -----------------------------------------------------------
  socket.on('message:read', ({ messageIds }) => {
    if (!currentRoom || !Array.isArray(messageIds) || !messageIds.length) return;
    const updates = db.markMessagesRead(messageIds, socket.userId);
    updates.forEach((u) => io.to(currentRoom).emit('message:read-update', u));
  });

  // --- Reactions -------------------------------------------------------------
  socket.on('message:react', ({ messageId, emoji }, callback) => {
    try {
      if (!currentRoom || !QUICK_REACTIONS.includes(emoji)) {
        return callback?.({ ok: false, error: 'Invalid reaction.' });
      }
      const message = db.findMessageById(messageId);
      if (!message || message.room !== currentRoom) {
        return callback?.({ ok: false, error: 'Message not found.' });
      }

      const reactions = message.reactions || {};
      const users = new Set(reactions[emoji] || []);
      if (users.has(socket.userId)) {
        users.delete(socket.userId); // toggle off
      } else {
        users.add(socket.userId);
      }
      reactions[emoji] = Array.from(users);
      if (reactions[emoji].length === 0) delete reactions[emoji];

      db.updateMessageReactions(messageId, reactions);
      io.to(currentRoom).emit('message:reaction-update', { messageId, reactions });
      callback?.({ ok: true });
    } catch (err) {
      console.error('Error in message:react handler:', err);
      callback?.({ ok: false, error: 'Server error while reacting.' });
    }
  });

  // --- Search ---------------------------------------------------------------
  socket.on('message:search', ({ query }, callback) => {
    if (!currentRoom) return callback?.({ ok: false, error: 'Join a room first.' });
    const q = sanitize(query);
    if (!q) return callback?.({ ok: false, error: 'Empty query.' });
    const results = db.searchMessages(currentRoom, q);
    callback?.({ ok: true, results });
  });

  // --- Status / Stories (WhatsApp-style, 24h expiry) ---------------------------
  socket.on('status:create', ({ type, content, url }, callback) => {
    try {
      if (!['text', 'image'].includes(type)) return callback?.({ ok: false, error: 'Invalid status type.' });

      const status = {
        id: crypto.randomUUID(),
        userId: socket.userId,
        username: socket.username,
        type,
        content: type === 'text' ? sanitize(content).slice(0, 300) : null,
        url: type === 'image' && typeof url === 'string' && url.startsWith('/uploads/') ? url : null,
        viewedBy: [],
        createdAt: Date.now(),
        expiresAt: Date.now() + STATUS_EXPIRY_MS,
      };

      const user = db.findUserById(socket.userId);
      status.avatarColor = user?.avatarColor || '#6366f1';

      db.createStatus(status);
      io.emit('status:new', status); // status is visible to everyone, like the sidebar user list
      callback?.({ ok: true, status });
    } catch (err) {
      console.error('Error in status:create handler:', err);
      callback?.({ ok: false, error: 'Server error while posting status.' });
    }
  });

  socket.on('status:list', (callback) => {
    db.pruneExpiredStatuses();
    callback?.({ ok: true, statusGroups: db.getActiveStatusesGroupedByUser() });
  });

  socket.on('status:view', ({ statusId }) => {
    const status = db.addStatusView(statusId, socket.userId);
    if (!status) return;
    // Let the status owner see the updated viewer list live, if they're online
    for (const [socketId, info] of onlineSockets.entries()) {
      if (info.userId === status.userId) {
        io.to(socketId).emit('status:viewed', { statusId, viewedBy: status.viewedBy, viewerUsername: socket.username });
      }
    }
  });

  // --- Feed (Facebook-style posts with likes/comments, infinite scroll) --------
  socket.on('feed:create', ({ text, attachment }, callback) => {
    try {
      const cleanText = text ? sanitize(text).slice(0, 2000) : '';
      let safeAttachment = null;
      if (attachment && typeof attachment.url === 'string' && attachment.url.startsWith('/uploads/')) {
        safeAttachment = {
          url: attachment.url,
          filename: sanitize(attachment.filename || 'file'),
          mimetype: sanitize(attachment.mimetype || 'application/octet-stream'),
        };
      }
      if (!cleanText && !safeAttachment) return callback?.({ ok: false, error: 'Empty post.' });

      const user = db.findUserById(socket.userId);
      const post = {
        id: crypto.randomUUID(),
        userId: socket.userId,
        username: socket.username,
        avatarColor: user?.avatarColor || '#6366f1',
        text: cleanText || null,
        attachment: safeAttachment,
        likes: [],
        comments: [],
        createdAt: Date.now(),
      };

      db.createPost(post);
      io.emit('feed:new', post);
      callback?.({ ok: true, post });
    } catch (err) {
      console.error('Error in feed:create handler:', err);
      callback?.({ ok: false, error: 'Server error while creating post.' });
    }
  });

  socket.on('feed:load', ({ beforeTimestamp }, callback) => {
    const { posts, hasMore } = db.getPostsPaginated({ limit: FEED_PAGE_SIZE, beforeTimestamp });
    callback?.({ ok: true, posts, hasMore });
  });

  socket.on('feed:like', ({ postId }, callback) => {
    const post = db.toggleLike(postId, socket.userId);
    if (!post) return callback?.({ ok: false, error: 'Post not found.' });
    io.emit('feed:like-update', { postId, likes: post.likes });
    callback?.({ ok: true });
  });

  socket.on('feed:comment', ({ postId, text }, callback) => {
    const cleanText = sanitize(text).slice(0, 500);
    if (!cleanText) return callback?.({ ok: false, error: 'Empty comment.' });

    const comment = {
      id: crypto.randomUUID(),
      userId: socket.userId,
      username: socket.username,
      text: cleanText,
      createdAt: Date.now(),
    };
    const post = db.addComment(postId, comment);
    if (!post) return callback?.({ ok: false, error: 'Post not found.' });

    io.emit('feed:comment-new', { postId, comment });
    callback?.({ ok: true, comment });
  });

  // --- Typing indicator ------------------------------------------------------
  socket.on('typing:start', () => {
    if (currentRoom) socket.to(currentRoom).emit('typing:update', { username: socket.username, isTyping: true });
  });
  socket.on('typing:stop', () => {
    if (currentRoom) socket.to(currentRoom).emit('typing:update', { username: socket.username, isTyping: false });
  });

  // --- 1-to-1 WebRTC call signaling ------------------------------------------
  socket.on('call:invite', ({ toSocketId, callType }) => {
    if (!onlineSockets.has(toSocketId)) return;
    io.to(toSocketId).emit('call:incoming', {
      fromSocketId: socket.id,
      fromUsername: socket.username,
      callType: callType === 'audio' ? 'audio' : 'video',
    });
  });
  socket.on('call:accept', ({ toSocketId }) => {
    if (!onlineSockets.has(toSocketId)) return;
    io.to(toSocketId).emit('call:accepted', { fromSocketId: socket.id });
  });
  socket.on('call:reject', ({ toSocketId }) => {
    if (!onlineSockets.has(toSocketId)) return;
    io.to(toSocketId).emit('call:rejected', { fromSocketId: socket.id });
  });
  socket.on('call:signal', ({ toSocketId, signal }) => {
    if (!onlineSockets.has(toSocketId)) return;
    io.to(toSocketId).emit('call:signal', { fromSocketId: socket.id, signal });
  });
  socket.on('call:end', ({ toSocketId }) => {
    if (!onlineSockets.has(toSocketId)) return;
    io.to(toSocketId).emit('call:ended', { fromSocketId: socket.id });
  });

  // --- Group WebRTC call signaling (mesh) -------------------------------------
  socket.on('callroom:join', (callback) => {
    if (!currentRoom) return callback?.({ ok: false, error: 'Join a room first.' });

    if (!callParticipants.has(currentRoom)) callParticipants.set(currentRoom, new Set());
    const participants = callParticipants.get(currentRoom);

    const existing = Array.from(participants).map((id) => ({
      socketId: id,
      username: onlineSockets.get(id)?.username || 'Unknown',
    }));

    participants.add(socket.id);

    // Tell existing participants a new peer joined — they will initiate the offer
    socket.to(currentRoom).emit('callroom:new-peer', { socketId: socket.id, username: socket.username });

    callback?.({ ok: true, existingParticipants: existing });
  });

  socket.on('callroom:signal', ({ toSocketId, signal }) => {
    if (!onlineSockets.has(toSocketId)) return;
    io.to(toSocketId).emit('callroom:signal', { fromSocketId: socket.id, signal });
  });

  socket.on('callroom:leave', () => {
    leaveCallRoom();
  });

  function leaveCallRoom() {
    if (!currentRoom) return;
    const participants = callParticipants.get(currentRoom);
    if (participants && participants.has(socket.id)) {
      participants.delete(socket.id);
      socket.to(currentRoom).emit('callroom:peer-left', { socketId: socket.id });
      if (participants.size === 0) callParticipants.delete(currentRoom);
    }
  }

  // --- Disconnect --------------------------------------------------------
  socket.on('disconnect', (reason) => {
    leaveCallRoom();

    // Notify any active 1-1 call partner
    socket.broadcast.emit('call:ended', { fromSocketId: socket.id });

    if (currentRoom) {
      onlineSockets.delete(socket.id);
      if (!isDmRoom(currentRoom)) {
        socket.to(currentRoom).emit('system:message', {
          type: 'leave',
          text: `${socket.username} has left the chat.`,
          timestamp: Date.now(),
        });
        io.to(currentRoom).emit('room:users', getRoomOnlineUsers(currentRoom));
      }
    }
    rateLimits.delete(socket.id);
    console.log(`[disconnect] ${socket.username} (${socket.id}) — reason: ${reason}`);
  });

  socket.on('error', (err) => {
    console.error(`Socket error on ${socket.id}:`, err);
  });
});

// ---------------------------------------------------------------------------
// Start server
// ---------------------------------------------------------------------------

server.listen(PORT, () => {
  console.log(`🚀 Chat server running on http://localhost:${PORT}`);
});

// Prune expired (24h+) statuses once an hour
setInterval(() => db.pruneExpiredStatuses(), 60 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// Graceful shutdown
// ---------------------------------------------------------------------------

function shutdown(signal) {
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);
  io.close(() => {
    server.close(() => {
      console.log('Server closed.');
      process.exit(0);
    });
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
