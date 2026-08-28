/**
 * Lightweight JSON-file "database".
 *
 * This avoids native modules (like better-sqlite3 or Postgres/MongoDB drivers)
 * that need extra servers or a C++ compiler to install — important for a demo
 * app that should "just work" with `npm install` on any machine (Windows/Mac/
 * Linux) without extra setup.
 *
 * For a real production app with many concurrent users, swap this out for a
 * real database. The functions below are the only place that would need to
 * change — the rest of the app talks to the database only through this file.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DB_PATH = path.join(__dirname, '..', 'data', 'db.json');

const EMPTY_DB = {
  users: [],
  messages: [],
  groups: [],
  statuses: [],
  posts: [],
  pushSubscriptions: [],
  sessions: [],
};

function ensureDb() {
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify(EMPTY_DB, null, 2));
  }
}

function readDb() {
  ensureDb();
  const raw = fs.readFileSync(DB_PATH, 'utf-8');
  try {
    const data = JSON.parse(raw);
    // Backfill any new top-level keys for DBs created by older versions of this app
    return Object.assign({}, EMPTY_DB, data);
  } catch {
    return { ...EMPTY_DB };
  }
}

function writeDb(data) {
  ensureDb();
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

// --- Users -------------------------------------------------------------

function findUserByUsername(username) {
  const db = readDb();
  return db.users.find((u) => u.username.toLowerCase() === username.toLowerCase()) || null;
}

function findUserById(id) {
  const db = readDb();
  return db.users.find((u) => u.id === id) || null;
}

function createUser(user) {
  const db = readDb();
  db.users.push(user);
  writeDb(db);
  return user;
}

function getAllUsersPublic() {
  const db = readDb();
  return db.users.map((u) => ({ id: u.id, username: u.username, avatarColor: u.avatarColor, publicKey: u.publicKey || null }));
}

// --- WebAuthn (fingerprint/Face ID) credentials -------------------------------

function addCredentialToUser(userId, credential) {
  const db = readDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return null;
  user.credentials = user.credentials || [];
  user.credentials.push(credential);
  writeDb(db);
  return user;
}

function findUserByCredentialId(credentialId) {
  const db = readDb();
  return db.users.find((u) => (u.credentials || []).some((c) => c.id === credentialId)) || null;
}

function updateCredentialCounter(userId, credentialId, newCounter) {
  const db = readDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return;
  const cred = (user.credentials || []).find((c) => c.id === credentialId);
  if (cred) { cred.counter = newCounter; writeDb(db); }
}

// --- E2EE public key (for encrypted direct messages) --------------------------

function setUserPublicKey(userId, publicKeyJwk) {
  const db = readDb();
  const user = db.users.find((u) => u.id === userId);
  if (!user) return null;
  user.publicKey = publicKeyJwk;
  writeDb(db);
  return user;
}

// --- Messages (with edit / delete / read receipts) --------------------------

function saveMessage(message) {
  const db = readDb();
  db.messages.push(message);
  if (db.messages.length > 8000) {
    db.messages = db.messages.slice(db.messages.length - 8000);
  }
  writeDb(db);
  return message;
}

/**
 * Paginated room history. Pass `beforeTimestamp` to load messages older than
 * a given point (for "load more" / infinite scroll upward in a chat).
 */
function getRoomHistory(room, { limit = 30, beforeTimestamp = null, forUserId = null } = {}) {
  const db = readDb();
  let msgs = db.messages.filter((m) => m.room === room);
  if (forUserId) {
    msgs = msgs.filter((m) => !(m.deletedFor || []).includes(forUserId));
  }
  if (beforeTimestamp) {
    msgs = msgs.filter((m) => m.timestamp < beforeTimestamp);
  }
  const hasMore = msgs.length > limit;
  const page = msgs.slice(Math.max(0, msgs.length - limit));
  return { messages: page, hasMore };
}

function findMessageById(messageId) {
  const db = readDb();
  return db.messages.find((m) => m.id === messageId) || null;
}

function updateMessageReactions(messageId, reactions) {
  const db = readDb();
  const msg = db.messages.find((m) => m.id === messageId);
  if (!msg) return null;
  msg.reactions = reactions;
  writeDb(db);
  return msg;
}

function editMessage(messageId, userId, newText) {
  const db = readDb();
  const msg = db.messages.find((m) => m.id === messageId);
  if (!msg || msg.userId !== userId || msg.deletedForEveryone) return null;
  msg.text = newText;
  msg.edited = true;
  writeDb(db);
  return msg;
}

function deleteMessage(messageId, userId, forEveryone) {
  const db = readDb();
  const msg = db.messages.find((m) => m.id === messageId);
  if (!msg || msg.userId !== userId) return null;

  if (forEveryone) {
    msg.deletedForEveryone = true;
    msg.text = null;
    msg.attachment = null;
  } else {
    msg.deletedFor = msg.deletedFor || [];
    if (!msg.deletedFor.includes(userId)) msg.deletedFor.push(userId);
  }
  writeDb(db);
  return msg;
}

function markMessagesRead(messageIds, userId) {
  const db = readDb();
  const updated = [];
  messageIds.forEach((id) => {
    const msg = db.messages.find((m) => m.id === id);
    if (!msg) return;
    msg.readBy = msg.readBy || [];
    if (!msg.readBy.includes(userId)) {
      msg.readBy.push(userId);
      updated.push({ messageId: id, readBy: msg.readBy });
    }
  });
  if (updated.length) writeDb(db);
  return updated;
}

function searchMessages(room, query, limit = 30) {
  const db = readDb();
  const q = query.toLowerCase();
  return db.messages
    .filter((m) => m.room === room && m.text && !m.deletedForEveryone && m.text.toLowerCase().includes(q))
    .slice(-limit);
}

// --- Groups (private, invite/membership based) -------------------------------

function createGroup(group) {
  const db = readDb();
  db.groups.push(group);
  writeDb(db);
  return group;
}

function findGroupById(groupId) {
  const db = readDb();
  return db.groups.find((g) => g.id === groupId) || null;
}

function getUserGroups(userId) {
  const db = readDb();
  return db.groups.filter((g) => g.members.includes(userId));
}

function isGroupMember(groupId, userId) {
  const db = readDb();
  const group = db.groups.find((g) => g.id === groupId);
  return !!group && group.members.includes(userId);
}

// --- Status / Stories (24h expiry, WhatsApp-style) ---------------------------

function createStatus(status) {
  const db = readDb();
  db.statuses.push(status);
  writeDb(db);
  return status;
}

function getActiveStatusesGroupedByUser() {
  const db = readDb();
  const now = Date.now();
  const active = db.statuses.filter((s) => s.expiresAt > now);
  const byUser = new Map();
  active.forEach((s) => {
    if (!byUser.has(s.userId)) byUser.set(s.userId, []);
    byUser.get(s.userId).push(s);
  });
  return Array.from(byUser.entries()).map(([userId, items]) => ({
    userId,
    username: items[0].username,
    avatarColor: items[0].avatarColor,
    items: items.sort((a, b) => a.createdAt - b.createdAt),
  }));
}

function addStatusView(statusId, userId) {
  const db = readDb();
  const status = db.statuses.find((s) => s.id === statusId);
  if (!status) return null;
  status.viewedBy = status.viewedBy || [];
  if (!status.viewedBy.includes(userId)) status.viewedBy.push(userId);
  writeDb(db);
  return status;
}

function pruneExpiredStatuses() {
  const db = readDb();
  const now = Date.now();
  const before = db.statuses.length;
  db.statuses = db.statuses.filter((s) => s.expiresAt > now);
  if (db.statuses.length !== before) writeDb(db);
}

// --- Feed posts (Facebook-style, with likes/comments, paginated) -------------

function createPost(post) {
  const db = readDb();
  db.posts.push(post);
  writeDb(db);
  return post;
}

function getPostsPaginated({ limit = 10, beforeTimestamp = null } = {}) {
  const db = readDb();
  let posts = db.posts.slice().sort((a, b) => b.createdAt - a.createdAt);
  if (beforeTimestamp) posts = posts.filter((p) => p.createdAt < beforeTimestamp);
  const page = posts.slice(0, limit);
  const hasMore = posts.length > limit;
  return { posts: page, hasMore };
}

function toggleLike(postId, userId) {
  const db = readDb();
  const post = db.posts.find((p) => p.id === postId);
  if (!post) return null;
  post.likes = post.likes || [];
  const idx = post.likes.indexOf(userId);
  if (idx === -1) post.likes.push(userId);
  else post.likes.splice(idx, 1);
  writeDb(db);
  return post;
}

function addComment(postId, comment) {
  const db = readDb();
  const post = db.posts.find((p) => p.id === postId);
  if (!post) return null;
  post.comments = post.comments || [];
  post.comments.push(comment);
  writeDb(db);
  return post;
}

// --- Push subscriptions (Web Push, for notifications while browser is closed) --

function savePushSubscription(userId, subscription) {
  const db = readDb();
  db.pushSubscriptions = db.pushSubscriptions.filter(
    (s) => s.endpoint !== subscription.endpoint
  );
  db.pushSubscriptions.push({ userId, ...subscription });
  writeDb(db);
}

function removePushSubscription(endpoint) {
  const db = readDb();
  db.pushSubscriptions = db.pushSubscriptions.filter((s) => s.endpoint !== endpoint);
  writeDb(db);
}

function getPushSubscriptionsForUser(userId) {
  const db = readDb();
  return db.pushSubscriptions.filter((s) => s.userId === userId);
}

// --- Sessions (persisted so a server restart doesn't log everyone out) -------

function saveSession(token, userId) {
  const db = readDb();
  db.sessions.push({ token, userId, createdAt: Date.now() });
  writeDb(db);
}

function deleteSession(token) {
  const db = readDb();
  db.sessions = db.sessions.filter((s) => s.token !== token);
  writeDb(db);
}

function getAllSessions() {
  const db = readDb();
  return db.sessions;
}

module.exports = {
  readDb,
  writeDb,
  findUserByUsername,
  findUserById,
  createUser,
  getAllUsersPublic,
  saveMessage,
  getRoomHistory,
  findMessageById,
  updateMessageReactions,
  editMessage,
  deleteMessage,
  markMessagesRead,
  searchMessages,
  createGroup,
  findGroupById,
  getUserGroups,
  isGroupMember,
  createStatus,
  getActiveStatusesGroupedByUser,
  addStatusView,
  pruneExpiredStatuses,
  createPost,
  getPostsPaginated,
  toggleLike,
  addComment,
  savePushSubscription,
  removePushSubscription,
  getPushSubscriptionsForUser,
  saveSession,
  deleteSession,
  getAllSessions,
  addCredentialToUser,
  findUserByCredentialId,
  updateCredentialCounter,
  setUserPublicKey,
};
