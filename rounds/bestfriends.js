// Best friends round: one prompt (bestfriends.json), two minutes on the clock.
// Everyone types as many answers as they like. Every time two players have
// written the same thing, both get points and the bond between them grows.
// When the time is up, the pair with the strongest bond are the best friends,
// and everyone gets to see who they think most alike.
//
// Phases it drives. The host moves on from every screen marked *.
//   'friends-intro'*   the rules and the prompt
//   'friends-play'     the clock runs; the shared screen shows every player as a blob
//   'friends-result'*  the best friends, and everyone's strongest connection
// and then: 'scoreboard'

const fs = require('fs');
const path = require('path');
const { normalize, editDistance } = require('./text');

const PROMPTS_FILE = path.join(__dirname, '..', 'bestfriends.json');
const PLAY_TIME_MS = 60_000;
const { budget, nice } = require('./scoring');
// Points to both players, every time they share an answer. With more players
// there are more people to match with, so each match is worth less: a good
// player ends up with about the same share of the game's budget either way.
// (Tuned for about 10-12 answers a minute, many of them shared.)
const MATCH_SHARE = 0.06; // of the game's budget, divided by the number of other players
const BEST_FRIENDS_BONUS = nice(budget('friends') / 6); // to both of the best friends at the end
const MIN_ANSWER_LENGTH = 2; // letters/digits, after punctuation and "en"/"et" are stripped
const MAX_ANSWER_LENGTH = 40;
const MAX_ANSWERS = 100; // per player: plenty for two minutes
const EVENT_LOG = 40; // recent matches the shared screen can animate

// Danish endings, so "nisse", "nisser" and "nissen" count as the same answer.
const ENDINGS = ['erne', 'ene', 'er', 'en', 'et', 'ne', 'e', 'r', 'n'];

// "En flæskesteg" and "flaeske steg" both become "flaeskesteg".
function keyFor(text) {
  return normalize(text)
    .replace(/^(en|et|den|det|de|the|a|an) /, '')
    .replaceAll('æ', 'ae')
    .replaceAll('ø', 'oe')
    .replaceAll('å', 'aa')
    .replace(/ /g, '');
}

function stems(key) {
  const out = [key];
  for (const end of ENDINGS) {
    if (key.endsWith(end) && key.length - end.length >= 3) out.push(key.slice(0, -end.length));
  }
  return out;
}

// Same word, the same word in another form, or a small typo in a longer word.
function sameAnswer(a, b) {
  if (a === b) return true;
  const sa = stems(a);
  if (stems(b).some((s) => sa.includes(s))) return true;
  return Math.min(a.length, b.length) >= 5 && editDistance(a, b) <= 1;
}

function loadPrompts() {
  const raw = JSON.parse(fs.readFileSync(PROMPTS_FILE, 'utf8'));
  return (Array.isArray(raw) ? raw : []).filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim());
}

function createBestFriends(game, sendState) {
  let prompt = '';
  let lastPrompt = '';
  let answers = new Map(); // playerId -> [{ text, key, with: [playerId] }]
  let links = new Map(); // "idA|idB" -> { a, b, strength, reachedAt, words: [text] }
  let events = []; // [{ seq, a, b }] the latest matches, without the words
  let seq = 0;
  let feedback = new Map(); // playerId -> what happened to their latest answer (private)
  let lastMatch = new Map(); // playerId -> { seq, withId, text } their latest match (private)
  let gained = new Map(); // playerId -> points this round
  let result = null;
  let startedAt = 0;
  let timer = null;
  let matchPoints = 0;

  const active = () => game.phase.startsWith('friends-');
  const nameOf = (id) => game.players.get(id)?.name ?? 'En, der er gået';
  const linkKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  // Re-reads the file on every start, so you can edit the prompts without restarting.
  function start() {
    const prompts = loadPrompts();
    if (prompts.length === 0) throw new Error('Ingen kategorier fundet i bestfriends.json');
    const connected = [...game.players.values()].filter((p) => p.connected);
    if (connected.length < 2) throw new Error('Der skal være mindst to spillere med');
    matchPoints = nice((budget('friends') * MATCH_SHARE) / (connected.length - 1));
    const fresh = prompts.filter((p) => p !== lastPrompt);
    prompt = (fresh.length ? fresh : prompts)[Math.floor(Math.random() * (fresh.length || prompts.length))];
    lastPrompt = prompt;
    answers = new Map();
    links = new Map();
    events = [];
    feedback = new Map();
    lastMatch = new Map();
    gained = new Map();
    result = null;
    game.phase = 'friends-intro';
    sendState();
  }

  function begin() {
    game.phase = 'friends-play';
    startedAt = Date.now();
    timer = setTimeout(finish, PLAY_TIME_MS);
    sendState();
  }

  function award(playerId, points) {
    const player = game.players.get(playerId);
    if (!player) return;
    player.score += points;
    gained.set(playerId, (gained.get(playerId) ?? 0) + points);
  }

  function answer(playerId, raw) {
    if (game.phase !== 'friends-play' || !game.players.has(playerId)) return;
    const text = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ANSWER_LENGTH);
    const key = keyFor(text);
    if (!key) return;
    // A single letter or digit would match far too easily ("a", "1"): not allowed.
    if (key.length < MIN_ANSWER_LENGTH) {
      feedback.set(playerId, { status: 'short', text });
      sendState();
      return;
    }

    const mine = answers.get(playerId) ?? [];
    answers.set(playerId, mine);
    if (mine.length >= MAX_ANSWERS) {
      feedback.set(playerId, { status: 'full', text });
      sendState();
      return;
    }
    const repeat = mine.find((x) => sameAnswer(x.key, key));
    if (repeat) {
      feedback.set(playerId, { status: 'repeat', text: repeat.text });
      sendState();
      return;
    }

    const entry = { text, key, with: [] };
    mine.push(entry);

    // Everyone who already wrote this becomes a little closer to this player.
    const matchedIds = [];
    for (const [otherId, theirs] of answers) {
      if (otherId === playerId || !game.players.has(otherId)) continue;
      const hit = theirs.find((x) => !x.with.includes(playerId) && sameAnswer(x.key, key));
      if (!hit) continue;
      hit.with.push(playerId);
      entry.with.push(otherId);
      const k = linkKey(playerId, otherId);
      const link = links.get(k) ?? { a: otherId, b: playerId, strength: 0, reachedAt: 0, words: [] };
      link.strength += 1;
      link.reachedAt = Date.now();
      link.words.push(hit.text); // whoever wrote it first decides the spelling
      links.set(k, link);
      award(playerId, matchPoints);
      award(otherId, matchPoints);
      seq += 1;
      events.push({ seq, a: otherId, b: playerId });
      lastMatch.set(playerId, { seq, withId: otherId, text: hit.text });
      lastMatch.set(otherId, { seq, withId: playerId, text: hit.text });
      matchedIds.push(otherId);
    }
    if (events.length > EVENT_LOG) events = events.slice(-EVENT_LOG);

    feedback.set(playerId, matchedIds.length
      ? { status: 'match', text, with: matchedIds.map(nameOf), points: matchPoints * matchedIds.length }
      : { status: 'saved', text });
    sendState();
  }

  // Strongest first; on a tie, the pair that got there first.
  function ranked() {
    return [...links.values()]
      .filter((l) => game.players.has(l.a) && game.players.has(l.b))
      .sort((x, y) => y.strength - x.strength || x.reachedAt - y.reachedAt);
  }

  function describe(link, forId) {
    if (!link) return null;
    const friendId = link.a === forId ? link.b : link.a;
    return { friendId, friendName: nameOf(friendId), strength: link.strength, words: link.words };
  }

  function finish() {
    if (game.phase !== 'friends-play') return;
    clearTimeout(timer);
    const order = ranked();
    const best = order[0] ?? null;
    if (best) {
      award(best.a, BEST_FRIENDS_BONUS);
      award(best.b, BEST_FRIENDS_BONUS);
    }
    // Everyone who played (or is still here) gets their own strongest connection.
    const ids = new Set([...answers.keys(), ...[...game.players.values()].filter((p) => p.connected).map((p) => p.id)]);
    const strongest = [...ids]
      .filter((id) => game.players.has(id))
      .map((id) => ({ id, name: nameOf(id), ...(describe(order.find((l) => l.a === id || l.b === id), id) ?? { friendId: null }) }))
      .sort((x, y) => (y.strength ?? 0) - (x.strength ?? 0) || x.name.localeCompare(y.name, 'da'));
    result = {
      best: best && { a: best.a, b: best.b, aName: nameOf(best.a), bName: nameOf(best.b), strength: best.strength, words: best.words },
      strongest,
    };
    game.phase = 'friends-result';
    sendState();
  }

  function next() {
    if (game.phase === 'friends-intro') begin();
    else if (game.phase === 'friends-play') finish();
    else if (game.phase === 'friends-result') {
      game.phase = 'scoreboard';
      sendState();
    }
  }

  function stop() {
    clearTimeout(timer);
  }

  // What everyone may see. The shared answers stay secret until the end, so
  // nobody can just copy what the others are writing.
  function publicState() {
    if (!active()) return null;
    const playing = game.phase === 'friends-play';
    return {
      prompt,
      rules: { seconds: PLAY_TIME_MS / 1000, matchPoints, bonus: BEST_FRIENDS_BONUS },
      durationMs: PLAY_TIME_MS,
      remainingMs: playing ? Math.max(0, PLAY_TIME_MS - (Date.now() - startedAt)) : 0,
      links: [...links.values()].map(({ a, b, strength }) => ({ a, b, strength })),
      events,
      answerCounts: Object.fromEntries([...answers].map(([id, list]) => [id, list.length])),
      result,
    };
  }

  // What only this player may see.
  function playerState(playerId) {
    if (!active()) return null;
    const mine = answers.get(playerId) ?? [];
    const latest = lastMatch.get(playerId);
    return {
      answers: mine.map((x) => ({ text: x.text, with: x.with.map(nameOf) })).reverse(),
      feedback: feedback.get(playerId) ?? null,
      lastMatch: latest ? { seq: latest.seq, name: nameOf(latest.withId), text: latest.text } : null,
      matches: mine.reduce((n, x) => n + x.with.length, 0),
      gained: gained.get(playerId) ?? 0,
      best: result ? result.strongest.find((s) => s.id === playerId) ?? null : null,
      isBest: !!result?.best && (result.best.a === playerId || result.best.b === playerId),
    };
  }

  return { start, next, answer, stop, publicState, playerState };
}

module.exports = { createBestFriends };
