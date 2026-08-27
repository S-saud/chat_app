# 💬 Real-Time Chat App

A full-featured, social-media-style real-time chat application built with **Node.js**, **Express.js**, and **Socket.io** — accounts, DMs, private groups, file sharing, reactions, edit/delete, read receipts, search, WhatsApp-style Status, a Facebook-style Feed, dark/light themes, push notifications (even with the browser closed), and audio/video calling with screen sharing and experimental background blur.

## Features

### Chat
- 🔐 User accounts (register/login, hashed passwords)
- 🔴 Real-time messaging with Socket.io
- 🏠 Public rooms + 💌 1-to-1 direct messages + 👥 **private invite-only groups**
- 💾 Message history with **infinite-scroll pagination** ("Load older messages")
- ✏️ **Edit messages**, 🗑️ **delete for everyone** or **delete for me**
- ✅✅ **Read receipts** — single check = sent, double blue check = read
- 😀 Emoji reactions (toggle on/off)
- ✍️ Rich text — `**bold**`, `*italic*`, auto-linked URLs
- 📎 File & image sharing (up to 10MB)
- 🔍 Message search within a room
- 👀 Live online user list, ⌨️ typing indicators

### Social
- ⭕ **Status/Stories** (WhatsApp-style) — post text or image updates that disappear after 24 hours, with a "seen by" list for your own status
- 📰 **Feed** (Facebook-style) — post updates with text/photos, like, comment, and scroll through an **infinite-scrolling** feed

### Calling
- 📞🎥 1-to-1 audio & video calling (WebRTC)
- 👥🎥 Group calling (WebRTC mesh — great for small groups)
- 🖥️ **Screen sharing** in both 1-to-1 and group calls
- 🌫️ **Experimental background blur** (loads a segmentation model on demand)

### Platform
- 🌗 Dark/light theme toggle
- 🔔 **Real push notifications** — get notified even when the browser is fully closed (via a Service Worker + Web Push)
- 📲 **Installable as an app (PWA)** — "Add to Home Screen" / "Install" from the browser
- 🚦 Rate limiting, 🛡️ input sanitization, blocked dangerous file types
- ♻️ Graceful server shutdown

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
| **Rooms** | Type a room name in the sidebar → "Go". Anyone who joins the same name sees the same chat. |
| **Direct messages** | Click a username under "Direct Messages". |
| **Private groups** | Click "+ New Group", name it, tick members, create. Only members can see or join it. |
| **Edit a message** | Hover your own message → ✏️. |
| **Delete a message** | Hover → 🗑️ (delete for everyone, your messages only) or 🙈 (delete just for you, any message). |
| **Read receipts** | ✓ = sent, ✓✓ (blue) = the other person opened the room and saw it. |
| **Load older messages** | Click "Load older messages" at the top of a chat. |
| **Reactions** | Hover a message → 😀 → pick an emoji. |
| **Rich text** | Type `**bold**`, `*italic*`, or paste a URL. |
| **Files/images** | 📎 button → pick a file → Send. |
| **Search** | 🔍 icon in the chat header. |
| **Status** | "⭕ Status" tab → "+ Add Status" → text or image → visible to everyone for 24 hours. Tap a status circle to view; tap left/right to move between someone's updates. |
| **Feed** | "📰 Feed" tab → write a post (with an optional photo) → Post. Scroll down and older posts load automatically. Like ❤️ or comment 💬 on any post. |
| **Theme** | 🌙/☀️ icon in the top bar. |
| **Push notifications** | Click the 🔔 icon once, allow the browser permission prompt — after that, new DM/group messages notify you even if the browser is closed. |
| **1-to-1 call** | 📞 or 🎥 next to an online user's name. |
| **Group call** | "🎥 Start Group Call" in the sidebar (rooms/groups only, not DMs). |
| **Screen share (in a call)** | 🖥️ button in the call controls. Click again, or use the browser's own "Stop sharing" bar, to go back to your camera. |
| **Background blur (in a call)** | 🌫️ button — experimental, needs a moment to load the first time and works best on a reasonably fast device. |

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

## Known Limitations

- **JSON-file storage** — fine for learning/small deployments, not built for heavy concurrent traffic. Swapping in a real database (Postgres/MongoDB) would require you to install and run that database server yourself, which is a lot of extra setup — `lib/db.js` is the only file you'd need to change if you go that route later.
- **In-memory login sessions & push subscriptions state tracking** — restarting the server logs everyone out (though push subscriptions themselves are saved to disk).
- **Single server instance only** — no built-in multi-server scaling (would need Redis + a Socket.io adapter).
- **No TURN server** — only public STUN servers are configured for WebRTC, so calls may fail to connect on some strict corporate/mobile networks. Add a TURN server (`coturn`, Twilio, Cloudflare, etc.) for full reliability.
- **Group calls are mesh, not an SFU** — great for ~3–6 people, not built for large group calls (10+); that needs a real media server (mediasoup/LiveKit/Janus).
- **Background blur is experimental/best-effort** and could not be tested with a live camera in the environment this was built in.
- **Feed and Status are global/public** — there's no friends/followers system yet, so everyone sees everyone's posts and statuses. See "Next Steps" below.
- **Files live on local disk** — fine for one server, but won't survive redeploys on most hosting platforms (use S3/Cloud Storage for that) and isn't virus-scanned.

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
