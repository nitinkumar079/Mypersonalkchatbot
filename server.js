const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const app = express();
app.use(express.static('public'));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 50 * 1024 * 1024 });

const rooms = new Map();
const MAX_MSGS = 5000;
const USED_CODES_PATH = path.join(__dirname, 'used-codes.json');

function loadUsedCodes() {
  try {
    if (fs.existsSync(USED_CODES_PATH)) {
      return JSON.parse(fs.readFileSync(USED_CODES_PATH, 'utf8'));
    }
  } catch {}
  return [];
}

function saveUsedCodes(codes) {
  fs.writeFile(USED_CODES_PATH, JSON.stringify(codes), 'utf8', () => {});
}

function roomPath(code) {
  return path.join(__dirname, `messages-${code}.json`);
}

function loadRoomData(code) {
  try {
    const p = roomPath(code);
    if (fs.existsSync(p)) {
      const data = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (data && Array.isArray(data.messages)) return data;
      if (Array.isArray(data)) return { messages: data, pinned: [], password: '', passwordUsed: false };
    }
  } catch {}
  return { messages: [], pinned: [], password: '', passwordUsed: false };
}

function saveRoomData(code, data) {
  const toSave = {
    messages: data.messages.slice(-MAX_MSGS),
    pinned: data.pinned || [],
    password: data.password || '',
    passwordUsed: data.passwordUsed || false
  };
  fs.writeFile(roomPath(code), JSON.stringify(toSave), 'utf8', () => {});
}

let saveDebounce = {};
function scheduleSave(code, roomData) {
  if (saveDebounce[code]) clearTimeout(saveDebounce[code]);
  saveDebounce[code] = setTimeout(() => {
    saveRoomData(code, roomData);
    delete saveDebounce[code];
  }, 500);
}

function filterEphemeral(messages) {
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  return messages.filter(m => (m.ts || 0) > cutoff);
}

wss.on('connection', (ws) => {
  let clientId = null;
  let roomCode = null;
  let username = '';

  ws.on('message', (data) => {
    const msg = JSON.parse(data);

    if (msg.type === 'join') {
      const code = (msg.roomCode || '').trim().toUpperCase();
      const uname = (msg.username || '').trim().slice(0, 30);

      if (!code || code.length < 3) {
        ws.send(JSON.stringify({ type: 'error', message: 'Room code must be at least 3 characters' }));
        return;
      }
      if (!uname) {
        ws.send(JSON.stringify({ type: 'error', message: 'Please enter your name' }));
        return;
      }

      const password = (msg.password || '').trim().slice(0, 20);

      const usedCodes = loadUsedCodes();

      if (msg.isCreating && (usedCodes.includes(code) || fs.existsSync(roomPath(code)))) {
        ws.send(JSON.stringify({ type: 'error', message: 'Room code "' + code + '" is already taken. Please choose a different code.' }));
        return;
      }

      if (!rooms.has(code)) {
        const roomData = loadRoomData(code);
        rooms.set(code, {
          clients: new Map(),
          messages: roomData.messages,
          pinned: roomData.pinned || [],
          ephemeral: roomData.ephemeral || false,
          e2eKeys: {},
          password: roomData.password || '',
          passwordUsed: roomData.passwordUsed || false
        });
      }
      const room = rooms.get(code);

      if (room.clients.size >= 2) {
        ws.send(JSON.stringify({ type: 'error', message: 'Room is full (max 2 people)' }));
        return;
      }

      // First client in room sets the password and marks code as used
      if (room.clients.size === 0) {
        if (password) {
          room.password = password;
          room.passwordUsed = false;
        }
        if (!usedCodes.includes(code)) {
          usedCodes.push(code);
          saveUsedCodes(usedCodes);
        }
        scheduleSave(code, room);
      }

      // Subsequent joiners must provide the one-time password
      if (room.clients.size > 0 && room.password && !room.passwordUsed) {
        if (!password || password !== room.password) {
          ws.send(JSON.stringify({ type: 'error', message: 'This room requires a one-time password. Enter the correct password to join.' }));
          return;
        }
        room.password = '';
        room.passwordUsed = true;
        scheduleSave(code, room);
      }

      // Check if this username is already taken in the room
      const nameTaken = Array.from(room.clients.values()).some(c => c.username === uname);
      const finalName = nameTaken ? uname + ' 2' : uname;

      roomCode = code;
      username = finalName;
      clientId = Date.now() + '-' + crypto.randomBytes(4).toString('hex');

      room.clients.set(clientId, { ws, username, joinedAt: Date.now() });

      // Apply ephemeral filter on load
      if (room.ephemeral) {
        room.messages = filterEphemeral(room.messages);
      }

      ws.send(JSON.stringify({
        type: 'init',
        id: clientId,
        username: finalName,
        roomCode: code,
        messageHistory: room.messages.slice(-200),
        pinned: room.pinned,
        ephemeral: room.ephemeral,
        partner: room.clients.size > 1
          ? Array.from(room.clients.values()).find(c => c.ws !== ws)?.username || null
          : null
      }));

      room.clients.forEach((c, cid) => {
        if (cid !== clientId && c.ws.readyState === 1) {
          c.ws.send(JSON.stringify({ type: 'partner-joined', username: finalName }));
        }
      });
      return;
    }

    if (msg.type === 'set-ephemeral') {
      if (!roomCode || !rooms.has(roomCode)) return;
      const room = rooms.get(roomCode);
      room.ephemeral = !!msg.enabled;
      const payload = JSON.stringify({ type: 'ephemeral-changed', enabled: room.ephemeral });
      room.clients.forEach(c => { if (c.ws.readyState === 1) c.ws.send(payload); });
      scheduleSave(roomCode, room);
      return;
    }

    if (msg.type === 'pin') {
      if (!roomCode || !rooms.has(roomCode)) return;
      const room = rooms.get(roomCode);
      if (msg.action === 'add' && msg.message) {
        if (!room.pinned) room.pinned = [];
        if (!room.pinned.find(p => p.msgId === msg.message.msgId)) {
          room.pinned.unshift(msg.message);
          room.pinned = room.pinned.slice(0, 20);
        }
      } else if (msg.action === 'remove' && msg.msgId) {
        if (room.pinned) room.pinned = room.pinned.filter(p => p.msgId !== msg.msgId);
      }
      const payload = JSON.stringify({ type: 'pin', action: msg.action, msgId: msg.msgId, message: msg.message, pinned: room.pinned });
      room.clients.forEach(c => { if (c.ws.readyState === 1) c.ws.send(payload); });
      scheduleSave(roomCode, room);
      return;
    }

    if (msg.type === 'reaction') {
      if (!roomCode || !rooms.has(roomCode)) return;
      const room = rooms.get(roomCode);
      const msgObj = room.messages.find(m => m.msgId === msg.msgId);
      if (!msgObj) return;
      if (!msgObj.reactions) msgObj.reactions = {};
      if (msg.action === 'add') {
        if (!msgObj.reactions[msg.emoji]) msgObj.reactions[msg.emoji] = [];
        if (!msgObj.reactions[msg.emoji].includes(clientId)) msgObj.reactions[msg.emoji].push(clientId);
      } else if (msg.action === 'remove') {
        if (msgObj.reactions[msg.emoji]) {
          msgObj.reactions[msg.emoji] = msgObj.reactions[msg.emoji].filter(id => id !== clientId);
          if (!msgObj.reactions[msg.emoji].length) delete msgObj.reactions[msg.emoji];
        }
      }
      scheduleSave(roomCode, room);
      const pl = JSON.stringify({ type: 'reaction', msgId: msg.msgId, emoji: msg.emoji, action: msg.action, reactions: msgObj.reactions, senderId: clientId });
      room.clients.forEach(c => { if (c.ws.readyState === 1) c.ws.send(pl); });
      return;
    }

    if (msg.type === 'edit') {
      if (!roomCode || !rooms.has(roomCode)) return;
      const room = rooms.get(roomCode);
      const sender = room.clients.get(clientId);
      if (!sender) return;
      const msgObj = room.messages.find(m => m.msgId === msg.msgId);
      if (!msgObj || msgObj.senderId !== clientId) return;
      msgObj.text = msg.text;
      msgObj.edited = true;
      scheduleSave(roomCode, room);
      const pl = JSON.stringify({ type: 'edit', msgId: msg.msgId, text: msg.text });
      room.clients.forEach(c => { if (c.ws.readyState === 1) c.ws.send(pl); });
      return;
    }

    if (msg.type === 'delete') {
      if (!roomCode || !rooms.has(roomCode)) return;
      const room = rooms.get(roomCode);
      const sender = room.clients.get(clientId);
      if (!sender) return;
      const msgObj = room.messages.find(m => m.msgId === msg.msgId);
      if (!msgObj || msgObj.senderId !== clientId) return;
      msgObj.deleted = true;
      msgObj.text = '';
      scheduleSave(roomCode, room);
      const pl = JSON.stringify({ type: 'delete', msgId: msg.msgId });
      room.clients.forEach(c => { if (c.ws.readyState === 1) c.ws.send(pl); });
      return;
    }

    if (msg.type === 'read-receipt') {
      if (!roomCode || !rooms.has(roomCode)) return;
      const room = rooms.get(roomCode);
      const pl = JSON.stringify({ type: 'read-receipt', msgId: msg.msgId, senderId: clientId });
      room.clients.forEach(c => { if (c.ws.readyState === 1 && c.ws !== ws) c.ws.send(pl); });
      return;
    }

    if (msg.type === 'webrtc') {
      if (!roomCode || !rooms.has(roomCode)) return;
      const room = rooms.get(roomCode);
      const pl = JSON.stringify({ type: 'webrtc', signal: msg.signal, fromId: clientId });
      room.clients.forEach(c => { if (c.ws.readyState === 1 && c.ws !== ws) c.ws.send(pl); });
      return;
    }

    if (msg.type === 'e2e-key') {
      if (!roomCode || !rooms.has(roomCode)) return;
      const room = rooms.get(roomCode);
      if (msg.publicKey) {
        if (!room.e2eKeys) room.e2eKeys = {};
        room.e2eKeys[clientId] = msg.publicKey;
      }
      const pl = JSON.stringify({ type: 'e2e-key', fromId: clientId, publicKey: msg.publicKey, encryptedKey: msg.encryptedKey });
      room.clients.forEach(c => { if (c.ws.readyState === 1 && c.ws !== ws) c.ws.send(pl); });
      return;
    }

    if (!roomCode || !rooms.has(roomCode)) {
      ws.send(JSON.stringify({ type: 'error', message: 'Not in a room' }));
      return;
    }

    const room = rooms.get(roomCode);
    const sender = room.clients.get(clientId);
    if (!sender) return;

    const enriched = {
      ...msg,
      senderId: clientId,
      senderName: sender.username,
      ts: Date.now(),
      time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    };

    if (msg.type === 'message' || msg.type === 'media' || msg.type === 'voice') {
      room.messages.push(enriched);
      scheduleSave(roomCode, room);
    }

    const payload = JSON.stringify(enriched);
    room.clients.forEach((c, cid) => {
      if (c.ws.readyState === 1) {
        if (msg.type === 'typing') {
          if (cid !== clientId) c.ws.send(payload);
        } else {
          c.ws.send(payload);
        }
      }
    });
  });

  ws.on('close', () => {
    if (roomCode && rooms.has(roomCode)) {
      const room = rooms.get(roomCode);
      const sender = room.clients.get(clientId);
      const uname = sender?.username;
      room.clients.delete(clientId);

      room.clients.forEach(c => {
        if (c.ws.readyState === 1) {
          c.ws.send(JSON.stringify({ type: 'partner-left', username: uname }));
        }
      });

      if (room.clients.size === 0) {
        setTimeout(() => {
          if (rooms.has(roomCode) && rooms.get(roomCode).clients.size === 0) {
            if (!rooms.get(roomCode).ephemeral) saveRoomData(roomCode, rooms.get(roomCode));
            rooms.delete(roomCode);
          }
        }, 300000);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
});
