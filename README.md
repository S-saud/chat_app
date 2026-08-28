# 💬 Real-Time Chat App

A full-featured, social-media-style real-time chat application built with **Node.js**, **Express.js**, and **Socket.io** — accounts, DMs, private groups, file sharing, reactions, edit/delete, read receipts, search, WhatsApp-style Status, a Facebook-style Feed, dark/light themes, push notifications (even with the browser closed), and audio/video calling with screen sharing and experimental background blur.

## Features

### Security & Privacy
- 👆 **Fingerprint / Face ID login (WebAuthn)** — passwordless signup and login using your device's built-in biometric hardware. The fingerprint scan itself never leaves your device — the server only ever gets a cryptographic "yes, verified" signal, never the biometric data.
- 🔒 **End-to-end encryption for Direct Messages** — DM text is encrypted in your browser before it's sent; the server stores and relays only ciphertext it cannot read. Uses ECDH (P-256) key exchange + AES-GCM, all via the browser's built-in Web Crypto API.
- 🔐 Password accounts still fully supported (fingerprint is optional, not required)
- Session persistence across server restarts (login tokens saved to disk)

### Chat
- 🔴 Real-time messaging with Socket.io
- 🏠 Public rooms + 💌 1-to-1 direct messages + 👥 private invite-only groups
- 💾 Message history with infinite-scroll pagination
- ✏️ Edit messages, 🗑️ delete for everyone or delete for me
- ✅✅ Read receipts
- 😀 Emoji reactions, ✍️ rich text, 📎 file & image sharing (up to 10MB)
- 🔍 Message search (plaintext rooms/groups only — see Known Limitations)
- 👀 Live online user list, ⌨️ typing indicators

### Social
- ⭕ Status/Stories (24-hour expiry, "seen by" list)
- 📰 Feed — posts, likes, comments, infinite scroll

### Calling
- 📞🎥 1-to-1 audio & video calling (WebRTC)
- 👥🎥 Group calling (WebRTC mesh)
- 🖥️ Screen sharing, 🌫️ experimental background blur

### Platform
- 🌗 Dark/light theme, 📲 installable as a PWA
- 🔔 Real push notifications (even with the browser fully closed)
- 🚦 Rate limiting, 🛡️ input sanitization, blocked dangerous file types

## Tech Stack

- **Backend:** Node.js, Express.js, Socket.io, bcryptjs, Multer, web-push
- **Storage:** A local JSON file (`data/db.json`) — no external database server needed
- **Frontend:** Plain HTML/CSS/JS (single file), a Service Worker for PWA + push
- **Calling:** WebRTC (peer-to-peer / mesh), signaled through Socket.io
- **Background blur:** MediaPipe Selfie Segmentation, loaded from a CDN on demand

## Project Structure

```
chat-app/
├── server.js              # Main Express + Socket.io server
├── lib/
│   └── db.js                 # JSON-file "database" helper functions
├── package.json
├── .env.example
├── data/
│   ├── db.json                 # Created automatically (gitignored)
│   └── vapid.json               # Push notification keys, auto-generated (gitignored)
└── public/
    ├── index.html               # The entire client app (UI + JS)
    ├── manifest.json             # PWA manifest
    ├── service-worker.js         # PWA + push notification handler
    ├── icons/                    # App icons
    └── uploads/                  # Uploaded files/images (gitignored)
```

## Prerequisites

- [Node.js](https://nodejs.org) v18 or higher (includes npm)

## Getting Started

1. **Install dependencies**
   ```bash
   npm install
   ```
2. **(Optional) Configure environment variables** — copy `.env.example` to `.env` if you want a different port. Not required otherwise.
3. **Start the server**
   ```bash
   npm start
   ```
4. **Open the app** at [http://localhost:3000](http://localhost:3000), click **Sign up**, and create an account.
5. **Test with a second account** — open a second browser (or incognito window), sign up with a different username, and try messaging, calling, Status, and the Feed between the two.

## How to Use Each Feature

| Feature | How |
|---|---|
| **Fingerprint signup** | On the login screen, type a username, then click "Continue with Fingerprint / Face ID" instead of setting a password. Your device will prompt for your fingerprint/Face ID. |
| **Fingerprint login** | Same button — type your username and use your fingerprint instead of a password. |
| **Add fingerprint to a password account** | Once logged in with a password, click the 👆 icon in the top bar to add fingerprint login to that account. |
| **Encrypted DMs** | Automatic — open any Direct Message and if both people have opened the app since this update, you'll see "🔒 End-to-end encrypted" in the chat header. Nothing to turn on manually. |
| **Rooms** | Type a room name in the sidebar → "Go". |
| **Direct messages** | Click a username under "Direct Messages". |
| **Private groups** | Click "+ New Group", name it, tick members, create. |
| **Edit a message** | Hover your own message → ✏️ (not available for encrypted DM messages — see limitations). |
| **Delete a message** | Hover → 🗑️ (delete for everyone) or 🙈 (delete just for you). |
| **Read receipts** | ✓ = sent, ✓✓ (blue) = read. |
| **Load older messages** | "Load older messages" button at the top of a chat. |
| **Reactions** | Hover a message → 😀 → pick an emoji. |
| **Files/images** | 📎 button → pick a file → Send. |
| **Search** | 🔍 icon in the chat header (rooms/groups only — see limitations). |
| **Status** | "⭕ Status" tab → "+ Add Status". |
| **Feed** | "📰 Feed" tab → write a post → Post. |
| **Theme** | 🌙/☀️ icon in the top bar. |
| **Push notifications** | Click 🔔 once, allow the permission prompt. |
| **1-to-1 call** | 📞 or 🎥 next to an online user's name. |
| **Group call** | "🎥 Start Group Call" in the sidebar. |
| **Screen share (in a call)** | 🖥️ button in the call controls. |
| **Background blur (in a call)** | 🌫️ button — experimental. |

## Environment Variables

| Variable      | Default | Description                              |
|---------------|---------|-------------------------------------------|
| `PORT`        | `3000`  | Port the server listens on                |
| `CORS_ORIGIN` | `*`     | Allowed origin for Socket.io CORS         |

## Available Scripts

| Command       | Description                          |
|---------------|----------------------------------------|
| `npm start`   | Runs the server with Node.js           |
| `npm run dev` | Runs the server with nodemon (auto-restart on file changes) |

## REST API Overview

| Endpoint | Method | Auth? | Description |
|---|---|---|---|
| `/api/register` | POST | No | `{ username, password }` |
| `/api/login` | POST | No | `{ username, password }` → returns a token |
| `/api/logout` | POST | Yes | Invalidates the current token |
| `/api/me` | GET | Yes | Returns the logged-in user |
| `/api/users` | GET | Yes | All registered users (for DMs/groups) |
| `/api/search` | GET | Yes | `?room=&q=` — search a room's messages |
| `/api/upload` | POST | Yes | `multipart/form-data`, field `file` |
| `/api/groups` | POST | Yes | `{ name, memberUsernames: [] }` — create a private group |
| `/api/groups` | GET | Yes | List the groups you belong to |
| `/api/push/vapid-public-key` | GET | No | Public key for Web Push subscription |
| `/api/push/subscribe` | POST | Yes | `{ subscription }` — register this device for push |
| `/api/push/unsubscribe` | POST | No | `{ endpoint }` — stop push for a device |
| `/health` | GET | No | Health check |

Auth is via a bearer-style token in the `x-auth-token` header, returned from `/api/login`/`/api/register`, also used by the Socket.io client (`io({ auth: { token } })`).

## Socket.io Events (selected)

**Chat:** `room:join`, `message:loadMore`, `message:send`, `message:edit`, `message:delete`, `message:read`, `message:react`, `message:search`, `typing:start/stop`
**Status:** `status:create`, `status:list`, `status:view`
**Feed:** `feed:create`, `feed:load`, `feed:like`, `feed:comment`
**1-to-1 calls:** `call:invite/accept/reject/signal/end`
**Group calls:** `callroom:join/signal/leave`

## How Calling, Screen Share & Blur Work

**1-to-1 & group calls** use WebRTC — the server (via Socket.io) only relays the initial handshake (offer/answer/ICE candidates); audio/video then flows directly between browsers. Group calls use a **mesh**: every participant connects directly to every other participant, which works well for small groups but gets heavier (more bandwidth/CPU per person) as the group grows.

**Screen sharing** swaps your outgoing video track for a screen-capture track (via `getDisplayMedia` + `RTCRtpSender.replaceTrack`) without needing to renegotiate the call — click again (or use the browser's native "Stop sharing" control) to switch back to your camera.

**Background blur** is experimental: the first time you enable it, your browser downloads a small ML segmentation model from a CDN, then draws a blurred background + your sharp silhouette onto a hidden canvas every frame, and streams *that* canvas as your outgoing video. This needs a reasonable CPU/GPU and an internet connection to fetch the model; performance will vary by device, and this feature could not be verified with a live camera in the environment this app was built in — treat it as a beta feature.

## How Push Notifications Work (even with the browser closed)

1. Click 🔔 once — the browser asks for notification permission and registers a **Service Worker**.
2. The app subscribes that device to Web Push and sends the subscription to the server, which stores it.
3. When you get a new DM or group message **and you're not currently connected** (browser/tab fully closed), the server sends a push through the browser's own push service (Chrome/Firefox/Edge all have one built in — no extra infrastructure needed).
4. The Service Worker wakes briefly, shows a system notification, and clicking it opens the app.

This only applies to **DMs and private groups** (where the server knows exactly who should be notified) — open/public rooms don't push, since anyone could be a "member" at any time.

## How End-to-End Encryption & Fingerprint Login Actually Work

**Fingerprint/Face ID login (WebAuthn):** the biometric scan happens entirely inside your device's secure hardware (the same chip that powers Face ID, Windows Hello, or an Android fingerprint sensor). This server never receives, stores, or even sees your fingerprint — it only receives a cryptographic proof that your device's secure hardware verified you. That's also *why* a fake finger or photo can't fool it: liveness/anti-spoofing detection is built into that hardware, not something this app implements itself.

**End-to-end encryption for DMs:** each account generates an ECDH (P-256) key pair the first time you log in. The private key is generated and stays in your browser's local storage — it is never uploaded anywhere. Only the public key (which is safe to share, by design) goes to the server. When you open a DM, both browsers independently compute the *same* shared secret from "my private key + their public key" (a standard, well-established cryptographic technique). Messages are encrypted with that shared key before leaving your browser; the server only ever stores and relays the encrypted bytes.

**Important honesty note:** no realistic system — including this one, including WhatsApp, including Signal — can honestly claim to be "unhackable." What this implementation provides is the same class of encryption serious, professional apps use. It has **not** gone through a professional security audit, which any app handling real user trust at scale eventually needs.

## Known Limitations

- **E2EE covers DM text only** — file/image attachments in DMs, and all content in rooms/groups/Feed/Status, are **not** end-to-end encrypted. Encrypting attachments and group chats is meaningfully more complex (group E2EE needs per-member key-wrapping) and is a good next step.
- **No key backup/recovery** — the encryption private key lives only in that one browser's local storage. Clear your browser data, or log in from a new device, and you'll permanently lose the ability to decrypt old messages sent to your old key. Real E2EE apps solve this with dedicated backup systems — a substantial separate project.
- **Editing is disabled for encrypted messages** — deleting still works, but re-encrypting an edited message wasn't implemented in this pass.
- **Search doesn't work on encrypted DMs** — the server can't search ciphertext it can't read; search still works normally for rooms/groups.
- **No professional security audit** — this is a solid, real implementation of standard cryptography, not a substitute for a paid security review before handling sensitive data at scale.
- **WebAuthn needs HTTPS** to work anywhere except `localhost` — once you deploy to a real domain, you'll need a valid SSL certificate (e.g., via Let's Encrypt, which is free) and to set the `RP_ID`/`ORIGIN` environment variables to match your real domain.
- **Fingerprint-only accounts have no recovery path yet** — if someone loses access to that specific device, there's no "forgot my device" flow. Consider requiring a backup email/recovery code before a real public launch.
- **JSON-file storage** — fine for learning/small deployments, not built for heavy concurrent traffic. Swapping in a real database (Postgres/MongoDB) would require you to install and run that database server yourself — `lib/db.js` is the only file you'd need to change if you go that route later.
- **Single server instance only** — no built-in multi-server scaling (would need Redis + a Socket.io adapter).
- **No TURN server** — only public STUN servers are configured for WebRTC, so calls may fail to connect on some strict corporate/mobile networks.
- **Group calls are mesh, not an SFU** — great for ~3–6 people, not built for large group calls (10+).
- **Background blur is experimental/best-effort** and could not be tested with a live camera in the environment this was built in.
- **Feed and Status are global/public** — no friends/followers system yet.
- **Files live on local disk** — won't survive redeploys on most hosting platforms; not virus-scanned.

## Ideas for Further Improvement

- Friend/follow system so the Feed and Status aren't fully public
- Message forwarding, voice messages, polls in the Feed
- Group admin controls (add/remove members, leave group)
- A TURN server for fully reliable calling
- Move group calls to an SFU (mediasoup/LiveKit) for larger rooms
- A real database + pagination indexes for large-scale deployments
- Deploy behind Nginx with HTTPS, move uploads to cloud storage

## License

MIT
