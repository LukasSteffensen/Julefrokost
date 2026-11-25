// Party game server.
// - Shared screen (TV/laptop):  http://localhost:3000/host
// - Game master's phone:        http://localhost:3000/admin (needs the admin PIN)
// - Phones:                     the address shown as a QR code on the shared screen
//
// The server owns all game state. Phones and the shared screen only send
// inputs and render whatever state the server broadcasts.

const fs = require('fs');
const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const { createQuiz } = require('./rounds/quiz');
const { createQuotes } = require('./rounds/quotes');
const { createChallenge } = require('./rounds/challenge');
const { createToplist } = require('./rounds/toplist');
const { createBestFriends } = require('./rounds/bestfriends');
const { createFinale } = require('./rounds/finale');

const PORT = process.env.PORT || 3000;
// Set this when using a tunnel or cloud host, e.g. PUBLIC_URL=https://xyz.trycloudflare.com
const PUBLIC_URL = process.env.PUBLIC_URL || '';
const MAX_NAME_LENGTH = 16;
const PIN_FILE = path.join(__dirname, 'admin-pin.txt');
const MAX_FAILED_LOGINS = 10; // wrong PINs in a row (from anyone) before logins pause
const LOGIN_PAUSE_MS = 60_000;

// Controlling the game needs a PIN, because the game can be reached from the
// internet. It comes from ADMIN_PIN, or admin-pin.txt, which is created with a
// random PIN on the first start and then kept, so it survives restarts.
function loadAdminPin() {
  if (process.env.ADMIN_PIN) return String(process.env.ADMIN_PIN).trim();
  try {
    const saved = fs.readFileSync(PIN_FILE, 'utf8').trim();
    if (saved) return saved;
  } catch {}
  const pin = String(crypto.randomInt(100000, 1000000));
  fs.writeFileSync(PIN_FILE, `${pin}\n`);
  return pin;
}
const ADMIN_PIN = loadAdminPin();
let failedLogins = 0;
let loginsPausedUntil = 0;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 5e6, // room for photo uploads later
});

const PUBLIC_DIR = path.join(__dirname, 'public');
app.use(express.static(PUBLIC_DIR));
app.get('/host', (req, res) => res.sendFile('host.html', { root: PUBLIC_DIR }));
app.get('/admin', (req, res) => res.sendFile('admin.html', { root: PUBLIC_DIR }));

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------

const game = {
  // 'lobby' | 'scoreboard' | quiz: 'question', 'reveal' | quotes: 'quote', 'quote-reveal'
  // | challenge: 'challenge-write', 'challenge-vote', 'challenge-result'
  // | toplist: 'toplist-intro', 'toplist-teams', 'toplist-speed', 'toplist-turn', 'toplist-result', 'toplist-reveal'
  // | best friends: 'friends-intro', 'friends-play', 'friends-result'
  // | quiz/quotes/challenge also start with 'quiz-intro' / 'quote-intro' / 'challenge-intro'
  // | finale: 'finale' (the podium at the end of the night)
  phase: 'lobby',
  players: new Map(), // playerId -> { id, name, score, connected, socketId }
};

// Each round type lives in its own file under rounds/. To add one, register it here.
const quiz = createQuiz(game, sendState);
const quotes = createQuotes(game, sendState);
const challenge = createChallenge(game, sendState);
const toplist = createToplist(game, sendState);
const friends = createBestFriends(game, sendState);
const finale = createFinale(game, sendState);
const rounds = { quiz, quotes, challenge, toplist, friends, finale };
// Rounds that can't be started yet. Remove a name to switch it back on (and unhide its lobby button).
const DISABLED_ROUNDS = new Set(['quotes']); // quotes.json only has placeholder examples so far

function publicState() {
  return {
    phase: game.phase,
    availableRounds: Object.keys(rounds).filter((name) => !DISABLED_ROUNDS.has(name)),
    players: [...game.players.values()].map(({ id, name, score, connected }) => ({
      id,
      name,
      score,
      connected,
    })),
    quiz: quiz.publicState(),
    quote: quotes.publicState(),
    challenge: challenge.publicState(),
    toplist: toplist.publicState(),
    friends: friends.publicState(),
    finale: finale.publicState(),
  };
}

// The shared screen gets the public state; each phone also gets its own private part.
function sendState() {
  const state = publicState();
  io.to('hosts').emit('state', state);
  for (const p of game.players.values()) {
    if (!p.socketId) continue;
    const you = {
      ...quiz.playerState(p.id),
      quote: quotes.playerState(p.id),
      challenge: challenge.playerState(p.id),
      toplist: toplist.playerState(p.id),
      friends: friends.playerState(p.id),
      finale: finale.playerState(p.id),
    };
    io.to(p.socketId).emit('state', { ...state, you });
  }
}

function cleanName(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH);
}

// ---------------------------------------------------------------------------
// Join address + QR code
// ---------------------------------------------------------------------------

function lanAddresses() {
  const found = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) found.push(a.address);
    }
  }
  // Home networks first; virtual adapters (WSL, Hyper-V) usually sit in 172.x.
  const rank = (ip) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : 2);
  return found.sort((a, b) => rank(a) - rank(b));
}

function joinUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL.replace(/\/+$/, '');
  const host = req.get('host') || '';
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host);
  if (!isLocal) {
    // Shared screen was opened through a tunnel or the LAN address: reuse it.
    const proto = req.get('x-forwarded-proto') || req.protocol;
    return `${proto}://${host}`;
  }
  const ip = lanAddresses()[0];
  return ip ? `http://${ip}:${PORT}` : `http://localhost:${PORT}`;
}

app.get('/api/join-info', async (req, res) => {
  const url = joinUrl(req);
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 480 });
  res.json({ url, qr });
});

// ---------------------------------------------------------------------------
// Sockets
// ---------------------------------------------------------------------------

io.on('connection', (socket) => {
  // --- Shared screen ---
  // Anyone may watch (the TV); only a socket that gave the admin PIN may control.
  socket.on('host:join', () => {
    socket.join('hosts');
    socket.emit('state', publicState());
  });

  socket.on('admin:login', (pin, reply) => {
    if (typeof reply !== 'function') return;
    if (Date.now() < loginsPausedUntil) return reply({ ok: false, reason: 'paused' });
    if (String(pin ?? '').trim() !== ADMIN_PIN) {
      failedLogins += 1;
      if (failedLogins >= MAX_FAILED_LOGINS) {
        failedLogins = 0;
        loginsPausedUntil = Date.now() + LOGIN_PAUSE_MS;
      }
      return reply({ ok: false, reason: 'wrong' });
    }
    failedLogins = 0;
    socket.data.admin = true;
    socket.join('hosts');
    reply({ ok: true });
    socket.emit('state', publicState());
  });

  // Every control command goes through this: ignored unless the PIN was given.
  const onAdmin = (event, handler) =>
    socket.on(event, (...args) => {
      if (socket.data.admin) handler(...args);
    });

  onAdmin('host:kick', (playerId) => {
    const player = game.players.get(playerId);
    if (!player) return;
    game.players.delete(playerId);
    if (player.socketId) io.to(player.socketId).emit('kicked');
    sendState();
  });

  onAdmin('host:start-round', (name, reply) => {
    if (game.phase !== 'lobby' || !Object.hasOwn(rounds, name) || DISABLED_ROUNDS.has(name)) return;
    try {
      rounds[name].start();
    } catch (err) {
      console.error(err.message);
      if (typeof reply === 'function') reply({ ok: false, reason: err.message });
    }
  });

  // Each round only reacts while one of its own phases is active.
  onAdmin('host:next', () => {
    for (const round of Object.values(rounds)) round.next();
  });

  onAdmin('host:to-lobby', () => {
    for (const round of Object.values(rounds)) round.stop();
    game.phase = 'lobby';
    sendState();
  });

  onAdmin('host:reset-scores', () => {
    for (const p of game.players.values()) p.score = 0;
    sendState();
  });

  // --- Phones ---
  // A phone sends its saved playerId (if any) so a refresh or a locked screen
  // puts the player back in the same seat with the same score.
  socket.on('player:join', (data, reply) => {
    if (typeof reply !== 'function') return;
    const { playerId, name } = data || {};
    let player = playerId ? game.players.get(playerId) : null;

    if (!player) {
      const clean = cleanName(name);
      if (!clean) return reply({ ok: false, reason: 'name-needed' });
      player = { id: crypto.randomUUID(), name: clean, score: 0, connected: true, socketId: socket.id };
      game.players.set(player.id, player);
    } else {
      player.connected = true;
      player.socketId = socket.id;
    }

    socket.data.playerId = player.id;
    reply({ ok: true, playerId: player.id, name: player.name });
    sendState();
  });

  socket.on('player:answer', (choice) => {
    const id = socket.data.playerId;
    if (id && game.players.has(id)) quiz.answer(id, choice);
  });

  socket.on('player:quote-answer', (text) => {
    const id = socket.data.playerId;
    if (id && game.players.has(id)) quotes.answer(id, text);
  });

  socket.on('player:challenge-answer', (text) => {
    const id = socket.data.playerId;
    if (id && game.players.has(id)) challenge.submitAnswer(id, text);
  });

  socket.on('player:challenge-vote', (side) => {
    const id = socket.data.playerId;
    if (id && game.players.has(id)) challenge.vote(id, side);
  });

  socket.on('player:toplist-guess', (text) => {
    const id = socket.data.playerId;
    if (id && game.players.has(id)) toplist.guess(id, text);
  });

  socket.on('player:friends-answer', (text) => {
    const id = socket.data.playerId;
    if (id && game.players.has(id)) friends.answer(id, text);
  });

  // Test button: proves the phone -> server -> shared screen round trip.
  socket.on('player:buzz', () => {
    const id = socket.data.playerId;
    if (id && game.players.has(id)) io.to('hosts').emit('buzz', id);
  });

  socket.on('player:leave', () => {
    const id = socket.data.playerId;
    if (!id) return;
    game.players.delete(id);
    socket.data.playerId = null;
    sendState();
  });

  socket.on('disconnect', () => {
    const player = game.players.get(socket.data.playerId);
    // Ignore if the player already reconnected on a newer socket.
    if (!player || player.socketId !== socket.id) return;
    player.connected = false;
    player.socketId = null;
    sendState();
  });
});

// ---------------------------------------------------------------------------

server.listen(PORT, '0.0.0.0', () => {
  console.log('');
  console.log(`Fælles skærm:  http://localhost:${PORT}/host`);
  console.log(`Styring:       http://localhost:${PORT}/admin   (admin-PIN: ${ADMIN_PIN})`);
  if (PUBLIC_URL) {
    console.log(`Telefoner:     ${PUBLIC_URL}`);
  } else {
    for (const ip of lanAddresses()) console.log(`Telefoner:     http://${ip}:${PORT}`);
  }
  console.log('');
});
