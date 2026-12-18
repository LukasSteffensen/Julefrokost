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
const { createGuess } = require('./rounds/guess');
const Avatars = require('./public/avatars');
const { createTeaser } = require('./rounds/teaser');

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

// Counts wrong guesses (from anyone) and pauses guessing for a while after too
// many in a row, so a PIN or code can't be found by trying them all.
function createGuessLimiter(maxWrong, pauseMs) {
  let wrong = 0;
  let pausedUntil = 0;
  return {
    paused: () => Date.now() < pausedUntil,
    fail() {
      wrong += 1;
      if (wrong >= maxWrong) {
        wrong = 0;
        pausedUntil = Date.now() + pauseMs;
      }
    },
    succeed() { wrong = 0; },
  };
}
const pinGuesses = createGuessLimiter(MAX_FAILED_LOGINS, LOGIN_PAUSE_MS);

// New players need the guest code, which only the shared screen shows (also
// inside its QR code). It is new on every start; the admin can make a new one or
// close joining. Players who already joined get back in without it.
const MAX_WRONG_CODES = 20;
const GUEST_CODE_FILE = path.join(__dirname, 'join-info.json'); // read by start-party.ps1
function newGuestCode() {
  return String(crypto.randomInt(0, 10000)).padStart(4, '0');
}
const guest = { code: newGuestCode(), open: true };
const codeGuesses = createGuessLimiter(MAX_WRONG_CODES, LOGIN_PAUSE_MS);

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 5e6, // room for photo uploads later
  // A phone that switches network keeps a dead connection that nobody closes.
  // Pinging every 10 s and giving up after 5 s more notices that in at most
  // ~15 s (the default is 45 s). public/reconnect.js is usually faster still.
  pingInterval: 10_000,
  pingTimeout: 5_000,
});

const PUBLIC_DIR = path.join(__dirname, 'public');

// Cache busting. Cloudflare (julebaad.dk) tells browsers to keep .js, .css and
// .mp3 files for 4 hours, so a phone or TV that loaded the game earlier keeps
// running the old code after an update. Every page therefore links its own files
// with ?v=<time the file last changed>, and tracks.json gets the same for each
// mp3: a changed file gets a new address, which no browser has cached.
function fileVersion(file) {
  try { return Math.round(fs.statSync(path.join(PUBLIC_DIR, file)).mtimeMs).toString(36); } catch { return '0'; }
}
function sendPage(res, file) {
  const html = fs.readFileSync(path.join(PUBLIC_DIR, file), 'utf8').replace(
    /(src|href)="\/([\w./-]+\.(?:js|css))"/g,
    (all, attr, f) => (f.startsWith('socket.io/') ? all : `${attr}="/${f}?v=${fileVersion(f)}"`),
  );
  res.set('Cache-Control', 'no-store').type('html').send(html);
}
app.get(['/', '/index.html'], (req, res) => sendPage(res, 'index.html'));
app.get(['/host', '/host.html'], (req, res) => sendPage(res, 'host.html'));
app.get(['/admin', '/admin.html'], (req, res) => sendPage(res, 'admin.html'));
app.get('/music/tracks.json', (req, res) => {
  const config = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'music', 'tracks.json'), 'utf8'));
  for (const track of Object.values(config.moods || {})) track.v = fileVersion(path.join('music', track.file));
  res.set('Cache-Control', 'no-store').json(config);
});
app.use(express.static(PUBLIC_DIR));

// ---------------------------------------------------------------------------
// Game state
// ---------------------------------------------------------------------------

const game = {
  // 'lobby' | 'scoreboard' | quiz: 'question', 'reveal' | quotes: 'quote', 'quote-reveal'
  // | challenge: 'challenge-write', 'challenge-vote', 'challenge-result'
  // | toplist: 'toplist-intro', 'toplist-teams', 'toplist-speed', 'toplist-turn', 'toplist-result', 'toplist-reveal'
  // | best friends: 'friends-intro', 'friends-play', 'friends-result'
  // | guessing: 'guess-intro', 'guess', 'guess-reveal'
  // | quiz/quotes/challenge also start with 'quiz-intro' / 'quote-intro' / 'challenge-intro'
  // | finale: 'finale' (the podium at the end of the night)
  phase: 'lobby',
  players: new Map(), // playerId -> { id, name, score, connected, socketId, icon, color }
  // Set by the game master on /admin.
  settings: {
    showStandings: false, // show the scores between rounds? Off: nobody sees who leads until the finale
    music: true, // music on the shared screen
    musicVolume: 60, // 0-100
  },
};

// Each round type lives in its own file under rounds/. To add one, register it here.
// A showcase: a peek at the standings in the middle of a long game (see showcase() below).
let showcaseInfo = null; // { label, resume } while the phase is 'showcase'
let segmentScores = new Map(); // playerId -> score when the current part of the game began

const quiz = createQuiz(game, sendState, showcase);
const quotes = createQuotes(game, sendState);
const challenge = createChallenge(game, sendState, showcase);
const toplist = createToplist(game, sendState, showcase);
const friends = createBestFriends(game, sendState);
const guessing = createGuess(game, sendState, showcase);
const finale = createFinale(game, sendState);
const rounds = { quiz, quotes, challenge, toplist, friends, guess: guessing, finale };
// Rounds that can't be started yet. Remove a name to switch it back on (and unhide its lobby button).
const DISABLED_ROUNDS = new Set(['quotes']); // quotes.json only has placeholder examples so far

// A small peek at the secret standings after each game (rounds/teaser.js).
const teaser = createTeaser();
let currentRound = null; // the game being played, so we know which one just ended
let lastPhase = 'lobby';
let startScores = new Map(); // playerId -> score when the current game began
const playableGames = () => Object.keys(rounds).filter((n) => n !== 'finale' && !DISABLED_ROUNDS.has(n));

// Long games pause for a showcase: the shared screen shows one teaser (or the
// full standings, if the game master shows them), and the next press of the
// host's button calls `resume` to carry on with the game. `label` says where we
// are, e.g. "Efter kategori 1 af 4".
function showcase(resume, label = '') {
  const players = [...game.players.values()];
  teaser.midGame(players, segmentScores);
  segmentScores = new Map(players.map((p) => [p.id, p.score]));
  showcaseInfo = { label, resume };
  game.phase = 'showcase';
  sendState();
}

function publicState() {
  return {
    phase: game.phase,
    settings: game.settings,
    availableRounds: Object.keys(rounds).filter((name) => !DISABLED_ROUNDS.has(name)),
    players: [...game.players.values()].map(({ id, name, score, connected, icon, color }) => ({
      id,
      name,
      score,
      connected,
      icon,
      color,
    })),
    quiz: quiz.publicState(),
    quote: quotes.publicState(),
    challenge: challenge.publicState(),
    toplist: toplist.publicState(),
    friends: friends.publicState(),
    guess: guessing.publicState(),
    finale: finale.publicState(),
    // Only while the standings are secret; the full list needs no teaser.
    teaser: (game.phase === 'scoreboard' || game.phase === 'showcase') && !game.settings.showStandings ? teaser.current() : null,
    showcase: game.phase === 'showcase' ? { round: currentRound, label: showcaseInfo?.label ?? '' } : null,
  };
}

// The shared screen gets the public state; each phone also gets its own private part.
function sendState() {
  if (game.phase === 'scoreboard' && lastPhase !== 'scoreboard') {
    teaser.gameEnded(currentRound, [...game.players.values()], (played) => playableGames().filter((n) => !played.has(n)), startScores);
  }
  lastPhase = game.phase;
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
      guess: guessing.playerState(p.id),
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

function lanUrl() {
  const ip = lanAddresses()[0];
  return ip ? `http://${ip}:${PORT}` : `http://localhost:${PORT}`;
}

// The address phones should use, based on how the shared screen was opened.
function joinUrl(socket) {
  if (PUBLIC_URL) return PUBLIC_URL.replace(/\/+$/, '');
  const { host = '', 'x-forwarded-proto': fwdProto } = socket.handshake.headers;
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host);
  if (!isLocal && host) {
    // Shared screen was opened through a tunnel or the LAN address: reuse it.
    const proto = fwdProto || (socket.handshake.secure ? 'https' : 'http');
    return `${proto}://${host}`;
  }
  return lanUrl();
}

// Only for logged-in screens: the join address, the guest code and a QR code
// that has the guest code in it, so scanning it is all a guest needs to do.
async function joinInfo(socket) {
  const url = joinUrl(socket);
  const qr = await QRCode.toDataURL(`${url}/?code=${guest.code}`, { margin: 1, width: 480 });
  return { url, qr, code: guest.code, open: guest.open };
}

async function sendJoinInfo() {
  for (const s of await io.in('hosts').fetchSockets()) {
    io.to(s.id).emit('join-info', await joinInfo(s));
  }
  saveJoinInfo();
}

// For start-party.ps1, which shows the links and the guest code in its window.
function saveJoinInfo() {
  const url = PUBLIC_URL ? PUBLIC_URL.replace(/\/+$/, '') : lanUrl();
  try {
    fs.writeFileSync(GUEST_CODE_FILE, JSON.stringify({ url, code: guest.code, open: guest.open }));
  } catch (err) {
    console.error(`Could not write ${GUEST_CODE_FILE}: ${err.message}`);
  }
}

app.get('/api/health', (req, res) => res.json({ ok: true }));

// ---------------------------------------------------------------------------
// Sockets
// ---------------------------------------------------------------------------

io.on('connection', (socket) => {
  // --- Shared screen ---
  // Watching (the TV) and controlling both need the admin PIN, because the
  // screen shows the guest code. Watching alone doesn't give control.
  function checkPin(pin, reply) {
    if (typeof reply !== 'function') return false;
    if (pinGuesses.paused()) {
      reply({ ok: false, reason: 'paused' });
      return false;
    }
    if (String(pin ?? '').trim() !== ADMIN_PIN) {
      pinGuesses.fail();
      reply({ ok: false, reason: 'wrong' });
      return false;
    }
    pinGuesses.succeed();
    return true;
  }

  async function joinHosts() {
    socket.join('hosts');
    socket.emit('state', publicState());
    socket.emit('join-info', await joinInfo(socket));
  }

  socket.on('host:join', (pin, reply) => {
    if (!checkPin(pin, reply)) return;
    reply({ ok: true });
    joinHosts();
  });

  socket.on('admin:login', (pin, reply) => {
    if (!checkPin(pin, reply)) return;
    socket.data.admin = true;
    reply({ ok: true });
    joinHosts();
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
      currentRound = name;
      startScores = new Map([...game.players.values()].map((p) => [p.id, p.score]));
      segmentScores = startScores;
      rounds[name].start();
    } catch (err) {
      console.error(err.message);
      if (typeof reply === 'function') reply({ ok: false, reason: err.message });
    }
  });

  // Each round only reacts while one of its own phases is active.
  onAdmin('host:next', () => {
    if (game.phase === 'showcase') {
      const { resume } = showcaseInfo ?? {};
      showcaseInfo = null;
      if (resume) resume();
      return;
    }
    for (const round of Object.values(rounds)) round.next();
  });

  onAdmin('host:to-lobby', () => {
    for (const round of Object.values(rounds)) round.stop();
    showcaseInfo = null;
    game.phase = 'lobby';
    sendState();
  });

  onAdmin('host:reset-scores', () => {
    for (const p of game.players.values()) p.score = 0;
    teaser.reset(); // a new game night: every teaser and every game again
    sendState();
  });

  // Show the standings between rounds, and the music on the shared screen.
  onAdmin('host:settings', (patch) => {
    if (!patch || typeof patch !== 'object') return;
    const s = game.settings;
    if (typeof patch.showStandings === 'boolean') s.showStandings = patch.showStandings;
    if (typeof patch.music === 'boolean') s.music = patch.music;
    if (Number.isFinite(patch.musicVolume)) s.musicVolume = Math.max(0, Math.min(100, Math.round(patch.musicVolume)));
    sendState();
  });

  // A new guest code, e.g. if it got out. Players who are already in stay in.
  onAdmin('host:new-code', () => {
    guest.code = newGuestCode();
    sendJoinInfo();
  });

  // Closed: nobody new can join, not even with the code. Rejoining still works.
  onAdmin('host:set-join-open', (open) => {
    guest.open = Boolean(open);
    sendJoinInfo();
  });

  // --- Phones ---
  // A phone sends its saved playerId (if any) so a refresh or a locked screen
  // puts the player back in the same seat with the same score.
  socket.on('player:join', (data, reply) => {
    if (typeof reply !== 'function') return;
    const { playerId, name, code, icon, color } = data || {};
    let player = playerId ? game.players.get(playerId) : null;

    if (!player) {
      const clean = cleanName(name);
      if (!clean) return reply({ ok: false, reason: 'name-needed' });
      if (!guest.open) return reply({ ok: false, reason: 'closed' });
      if (codeGuesses.paused()) return reply({ ok: false, reason: 'paused' });
      if (String(code ?? '').trim() !== guest.code) {
        codeGuesses.fail();
        return reply({ ok: false, reason: 'code-wrong' });
      }
      codeGuesses.succeed();
      const others = [...game.players.values()];
      player = { id: crypto.randomUUID(), name: clean, score: 0, connected: true, socketId: socket.id, ...Avatars.choose({ icon, color }, others) };
      game.players.set(player.id, player);
    } else {
      player.connected = true;
      player.socketId = socket.id;
    }

    socket.data.playerId = player.id;
    reply({ ok: true, playerId: player.id, name: player.name, icon: player.icon, color: player.color });
    sendState();
  });

  // A new icon and/or colour, picked in the lobby.
  socket.on('player:avatar', (choice) => {
    const player = game.players.get(socket.data.playerId);
    if (!player || !choice || typeof choice !== 'object') return;
    const others = [...game.players.values()].filter((p) => p !== player);
    Object.assign(player, Avatars.choose({ icon: choice.icon ?? player.icon, color: choice.color ?? player.color }, others));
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

  // The reply tells the phone whether the guess could be read as a number.
  socket.on('player:guess', (text, reply) => {
    const id = socket.data.playerId;
    const ok = Boolean(id && game.players.has(id) && guessing.guess(id, text));
    if (typeof reply === 'function') reply({ ok });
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
  console.log(`Gæstekode:     ${guest.code}   (vises også på skærmen)`);
  saveJoinInfo();
  if (PUBLIC_URL) {
    console.log(`Telefoner:     ${PUBLIC_URL}`);
  } else {
    for (const ip of lanAddresses()) console.log(`Telefoner:     http://${ip}:${PORT}`);
  }
  console.log('');
});
