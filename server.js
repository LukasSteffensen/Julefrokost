// Party game server.
// - Shared screen (TV/laptop):  http://localhost:3000/host
// - Phones:                     the address shown as a QR code on the shared screen
//
// The server owns all game state. Phones and the shared screen only send
// inputs and render whatever state the server broadcasts.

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

const PORT = process.env.PORT || 3000;
// Set this when using a tunnel or cloud host, e.g. PUBLIC_URL=https://xyz.trycloudflare.com
const PUBLIC_URL = process.env.PUBLIC_URL || '';
const MAX_NAME_LENGTH = 16;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 5e6, // room for photo uploads later
});

const PUBLIC_DIR = path.join(__dirname, 'public');
app.use(express.static(PUBLIC_DIR));
app.get('/host', (req, res) => res.sendFile('host.html', { root: PUBLIC_DIR }));

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------

const game = {
  // 'lobby' | 'scoreboard' | quiz: 'question', 'reveal' | quotes: 'quote', 'quote-reveal'
  // | challenge: 'challenge-write', 'challenge-vote', 'challenge-result'
  // | toplist: 'toplist-intro', 'toplist-teams', 'toplist-speed', 'toplist-turn', 'toplist-result', 'toplist-reveal'
  // | best friends: 'friends-intro', 'friends-play', 'friends-result'
  phase: 'lobby',
  players: new Map(), // playerId -> { id, name, score, connected, socketId }
};

// Each round type lives in its own file under rounds/. To add one, register it here.
const quiz = createQuiz(game, sendState);
const quotes = createQuotes(game, sendState);
const challenge = createChallenge(game, sendState);
const toplist = createToplist(game, sendState);
const friends = createBestFriends(game, sendState);
const rounds = { quiz, quotes, challenge, toplist, friends };
// Rounds that can't be started yet. Remove a name to switch it back on (and unhide its lobby button).
const DISABLED_ROUNDS = new Set(['quotes']); // quotes.json only has placeholder examples so far

function publicState() {
  return {
    phase: game.phase,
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
  socket.on('host:join', () => {
    socket.join('hosts');
    socket.emit('state', publicState());
  });

  socket.on('host:kick', (playerId) => {
    const player = game.players.get(playerId);
    if (!player) return;
    game.players.delete(playerId);
    if (player.socketId) io.to(player.socketId).emit('kicked');
    sendState();
  });

  socket.on('host:start-round', (name, reply) => {
    if (game.phase !== 'lobby' || !Object.hasOwn(rounds, name) || DISABLED_ROUNDS.has(name)) return;
    try {
      rounds[name].start();
    } catch (err) {
      console.error(err.message);
      if (typeof reply === 'function') reply({ ok: false, reason: err.message });
    }
  });

  // Each round only reacts while one of its own phases is active.
  socket.on('host:next', () => {
    for (const round of Object.values(rounds)) round.next();
  });

  socket.on('host:to-lobby', () => {
    for (const round of Object.values(rounds)) round.stop();
    game.phase = 'lobby';
    sendState();
  });

  socket.on('host:reset-scores', () => {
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
  if (PUBLIC_URL) {
    console.log(`Telefoner:     ${PUBLIC_URL}`);
  } else {
    for (const ip of lanAddresses()) console.log(`Telefoner:     http://${ip}:${PORT}`);
  }
  console.log('');
});
