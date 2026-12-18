// Challenge round: category duels.
// Everyone types an answer in a category (e.g. "Drinks"). The answers are then
// paired up into duels, and for each duel every player votes for their favourite.
// Each vote is worth a share of the game's budget (scoring.js) to whoever wrote the
// answer: an answer that gets every vote in its duel earns the whole budget.
// With an odd number of answers, the one left over meets an answer that has already
// had its duel. That answer is back only as a sparring partner: it can still get
// votes, but no points, so every answer has exactly one chance to score.
// Phases: 'challenge-intro' (the rules) -> 'challenge-write' -> ('challenge-vote' -> 'challenge-result') per duel -> 'scoreboard'

const fs = require('fs');
const path = require('path');

const CATEGORIES_FILE = path.join(__dirname, '..', 'challenge.json');
const WRITE_TIME_MS = 60_000;
const VOTE_TIME_MS = 20_000;
const MAX_ANSWER_LENGTH = 40;
const MIN_PLAYERS = 3; // two answers to duel, plus at least one person left to vote
const { budget, nice } = require('./scoring');

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function loadCategories() {
  const raw = JSON.parse(fs.readFileSync(CATEGORIES_FILE, 'utf8'));
  return raw.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim());
}

function createChallenge(game, sendState) {
  const usedCategories = new Set(); // so pressing "Start challenge" again gives a new one
  let category = '';
  let pointsPerVote = 0;
  let answers = new Map(); // playerId -> text
  let duels = []; // [{ a, b, repeat }, ...] where a/b = { text, authorIds }; repeat = the side that already dueled, or null
  let duelIndex = -1;
  let votes = new Map(); // playerId -> 'a' | 'b'
  let result = null;
  let gained = new Map(); // playerId -> points won in this duel
  let startedAt = 0;
  let durationMs = 0;
  let timer = null;

  const nameOf = (id) => game.players.get(id)?.name ?? null;
  const connectedPlayers = () => [...game.players.values()].filter((p) => p.connected);

  function startTimer(ms, onTimeout) {
    clearTimeout(timer);
    startedAt = Date.now();
    durationMs = ms;
    timer = setTimeout(onTimeout, ms);
  }

  function start() {
    const categories = loadCategories();
    if (categories.length === 0) throw new Error('Ingen kategorier fundet i challenge.json');
    const players = connectedPlayers();
    if (players.length < MIN_PLAYERS) throw new Error(`Dysten kræver mindst ${MIN_PLAYERS} spillere`);

    let unused = categories.filter((c) => !usedCategories.has(c));
    if (unused.length === 0) {
      usedCategories.clear();
      unused = categories;
    }
    category = unused[Math.floor(Math.random() * unused.length)];
    usedCategories.add(category);

    // Everyone but the two authors votes in a duel.
    pointsPerVote = nice(budget('challenge') / Math.max(1, players.length - 2));
    answers = new Map();
    duels = [];
    duelIndex = -1;
    votes = new Map();
    result = null;
    gained = new Map();
    game.phase = 'challenge-intro'; // the rules first; the host opens for answers
    sendState();
  }

  function openWriting() {
    game.phase = 'challenge-write';
    startTimer(WRITE_TIME_MS, closeWriting);
    sendState();
  }

  function submitAnswer(playerId, text) {
    if (game.phase !== 'challenge-write' || answers.has(playerId)) return;
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ANSWER_LENGTH);
    if (!clean) return;
    answers.set(playerId, clean);

    if (connectedPlayers().every((p) => answers.has(p.id))) closeWriting();
    else sendState();
  }

  // Pair every answer up into duels.
  function closeWriting() {
    if (game.phase !== 'challenge-write') return;
    clearTimeout(timer);

    // Players who wrote the same thing share one entry (and each get its points).
    const byText = new Map();
    for (const [playerId, text] of answers) {
      const key = text.toLowerCase();
      if (!byText.has(key)) byText.set(key, { text, authorIds: [] });
      byText.get(key).authorIds.push(playerId);
    }
    const entries = shuffle([...byText.values()]);

    duels = [];
    for (let i = 0; i + 1 < entries.length; i += 2) duels.push({ a: entries[i], b: entries[i + 1], repeat: null });
    if (entries.length >= 3 && entries.length % 2 === 1) {
      // Odd one out: it meets a random answer that has already had a duel. That
      // answer plays for no points this time (see finishVote), so it can't score twice.
      const last = entries[entries.length - 1];
      const opponent = entries[Math.floor(Math.random() * (entries.length - 1))];
      // Random sides, so the screen doesn't give away which one is the returning answer by position.
      duels.push(Math.random() < 0.5 ? { a: last, b: opponent, repeat: 'b' } : { a: opponent, b: last, repeat: 'a' });
    }
    nextDuel();
  }

  function nextDuel() {
    clearTimeout(timer);
    duelIndex += 1;
    votes = new Map();
    result = null;
    gained = new Map();
    if (duelIndex >= duels.length) {
      game.phase = 'scoreboard'; // also where we end up if fewer than two answers came in
    } else {
      game.phase = 'challenge-vote';
      startTimer(VOTE_TIME_MS, finishVote);
    }
    sendState();
  }

  // The players who wrote the two answers sit that duel out.
  function canVote(playerId) {
    const duel = duels[duelIndex];
    return Boolean(duel) && ![duel.a, duel.b].some((entry) => entry.authorIds.includes(playerId));
  }

  const eligibleVoters = () => connectedPlayers().filter((p) => canVote(p.id));

  function vote(playerId, side) {
    if (game.phase !== 'challenge-vote' || votes.has(playerId)) return;
    if ((side !== 'a' && side !== 'b') || !canVote(playerId)) return;
    votes.set(playerId, side);

    if (eligibleVoters().every((p) => votes.has(p.id))) finishVote();
    else sendState();
  }

  function finishVote() {
    if (game.phase !== 'challenge-vote') return;
    clearTimeout(timer);
    const { a, b, repeat } = duels[duelIndex];

    const tally = (entry, side) => {
      const voterIds = [...votes].filter(([, s]) => s === side).map(([id]) => id);
      // An answer that is back for a second duel gets its votes counted, but no points.
      const points = side === repeat ? 0 : voterIds.length * pointsPerVote;
      for (const authorId of entry.authorIds) {
        const author = game.players.get(authorId);
        if (!author || !points) continue;
        author.score += points;
        gained.set(authorId, (gained.get(authorId) || 0) + points);
      }
      return {
        authors: entry.authorIds.map(nameOf).filter(Boolean),
        voters: voterIds.map(nameOf).filter(Boolean),
        votes: voterIds.length,
        points,
      };
    };

    result = { a: tally(a, 'a'), b: tally(b, 'b') };
    game.phase = 'challenge-result';
    sendState();
  }

  // The host's "next" button.
  function next() {
    if (game.phase === 'challenge-intro') openWriting();
    else if (game.phase === 'challenge-write') closeWriting();
    else if (game.phase === 'challenge-vote') finishVote();
    else if (game.phase === 'challenge-result') nextDuel();
  }

  function stop() {
    clearTimeout(timer);
  }

  // Who wrote what stays hidden until the duel's result.
  function publicState() {
    if (!game.phase.startsWith('challenge-')) return null;
    const writing = game.phase === 'challenge-write';
    const duel = duels[duelIndex];
    return {
      category,
      pointsPerVote,
      rules: { writeSeconds: WRITE_TIME_MS / 1000, voteSeconds: VOTE_TIME_MS / 1000 },
      answeredIds: [...answers.keys()],
      duelIndex,
      totalDuels: duels.length,
      a: duel ? duel.a.text : null,
      b: duel ? duel.b.text : null,
      repeat: duel ? duel.repeat : null, // the side that already had its duel and plays for no points
      votedIds: [...votes.keys()],
      voterCount: eligibleVoters().length, // a count only, so it doesn't reveal the authors
      result, // null until the result phase
      durationMs,
      remainingMs: writing || game.phase === 'challenge-vote' ? Math.max(0, durationMs - (Date.now() - startedAt)) : 0,
    };
  }

  function playerState(playerId) {
    return {
      answer: answers.get(playerId) ?? null,
      vote: votes.get(playerId) ?? null,
      canVote: canVote(playerId),
      gained: gained.get(playerId) || 0,
    };
  }

  return { start, next, submitAnswer, vote, stop, publicState, playerState };
}

module.exports = { createChallenge };
