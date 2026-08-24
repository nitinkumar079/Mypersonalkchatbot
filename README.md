# Personal Chatbot (MyKChat)

A private, end-to-end encrypted chat app built for exactly two people. No accounts, no database servers - just a room code and you are talking.

![Node.js](https://img.shields.io/badge/Node.js-339933?style=flat-square&logo=node.js&logoColor=white)
![Express](https://img.shields.io/badge/Express-000000?style=flat-square&logo=express&logoColor=white)
![WebSocket](https://img.shields.io/badge/WebSockets-realtime-010101?style=flat-square&logo=socketdotio)
![PWA](https://img.shields.io/badge/PWA-offline_ready-5A0FC8?style=flat-square&logo=pwa&logoColor=white)

## Features

- **Private rooms** - create/join with a room code; maximum 2 clients per room
- **One-time room password** - first joiner can set a password required by the second person
- **End-to-end encryption** - RSA-OAEP key exchange + AES-GCM message encryption via WebCrypto; the server never sees plaintext
- **Audio & video calls** - WebRTC peer-to-peer calling with STUN traversal
- **Rich messaging**
  - Persistent history (last 5,000 messages per room)
  - Ephemeral mode (messages expire after 24h)
  - Pinned messages, emoji reactions, edit/delete own messages
  - Read receipts, typing indicators, presence status
- **PWA** - installable, offline-capable with cache-first service worker
- **Customization** - dark mode, notification sounds, custom chat backgrounds

## Getting Started

```bash
git clone https://github.com/nitinkumar079/personal-chatbot.git
cd personal-chatbot
npm install
npm start          # serves on http://localhost:3000
```

Set `PORT` to change the port. Open two browser tabs - create a room in one, join with the code in the other.

## Architecture

| Layer | Technology |
|-------|------------|
| Backend | Node.js + Express + `ws` (WebSocket) |
| Frontend | Vanilla HTML/CSS/JS single page - no build step |
| Storage | Flat JSON files on disk (no external DB) |
| Calls | WebRTC with Google STUN |
| Crypto | WebCrypto (RSA-OAEP + AES-GCM) |
| Deploy | Railway-ready (`railway.json`, NIXPACKS) |

## License

[MIT](LICENSE)
