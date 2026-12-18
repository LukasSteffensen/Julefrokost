// Challenge round ("Dyst"): category duels, played over a few rounds (challenge.json).
// In each round everyone types an answer in a category (e.g. "Drinks"). The answers
// are then paired up into duels, and for each duel every player votes for their favourite.
// Each vote is worth a share of the round's budget (scoring.js) to whoever wrote the
// answer: an answer that gets every vote in its duel earns the round's whole budget.
// With an odd number of answers, the one left over duels a random "house" answer
// from challenge.json, which nobody gets points for. If the category has no house
// answers left, it meets an answer that has already dueled instead, which then plays
// for no points, so every answer still has exactly one chance to score.
// Phases per round: 'challenge-intro' (the rules) -> 'challenge-write'
//   -> ('challenge-vote' -> 'challenge-result') per duel -> 'showcase' between rounds, 'scoreboard' after the last

const fs = require('fs');
const path = require('path');

const CATEGORIES_FILE = path.join(__dirname, '..', 'challenge.json');
const WRITE_TIME_MS = 60_000;
const VOTE_TIME_MS = 20_000;
const MAX_ANSWER_LENGTH = 40;
const MIN_PLAYERS = 3; // two answers to duel, plus at least one person left to vote
const RANDOM_ROUND = 'tilfældig'; // in challenge.json's "rounds": pick a random category
const { budget, nice } = require('./scoring');

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// challenge.json: { rounds: [...], categories: [{ category, house: [...] }] }.
// A plain list of category names (the old format) still works: one random round, no house answers.
function loadConfig() {
  const raw = JSON.parse(fs.readFileSync(CATEGORIES_FILE, 'utf8'));
  const list = Array.isArray(raw) ? raw : raw.categories ?? [];
  const categories = list
    .map((c) => (typeof c === 'string' ? { category: c } : c))
    .filter((c) => c && typeof c.category === 'string' && c.category.trim())
    .map((c) => ({
      name: c.category.trim(),
      house: (Array.isArray(c.house) ? c.house : []).filter((h) => typeof h === 'string' && h.trim()).map((h) => h.trim()),
    }));
  const rounds = Array.isArray(raw.rounds) && raw.rounds.length ? raw.rounds.map((r) => String(r).trim()) : [RANDOM_ROUND];
  return { categories, rounds };
}

function createChallenge(game, sendState, showcase = (resume) => resume()) {
  const usedCategories = new Set(); // so pressing "Start challenge" again gives a new random one
  let plan = []; // the categories of this game's rounds: [{ name, house }]
  let roundIndex = 0;
  let category = '';
  let houseAnswers = [];
  let roundBudget = 0; // what an answer earns if it gets every vote in its duel
  let pointsPerVote = 0; // in an ordinary duel, where everyone but the two authors votes
  let answers = new Map(); // playerId -> text
  // [{ a, b, house, repeat }, ...] where a/b = { text, authorIds }; house = the side with the house's answer,
  // repeat = the side with an answer that already dueled (both score nothing), or null
  let duels = [];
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
    const { categories, rounds } = loadConfig();
    if (categories.length === 0) throw new Error('Ingen kategorier fundet i challenge.json');
    const players = connectedPlayers();
    if (players.length < MIN_PLAYERS) throw new Error(`Dysten kræver mindst ${MIN_PLAYERS} spillere`);

    // Named rounds use their category; random rounds pick one that no other round uses.
    const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c]));
    const named = new Set(rounds.filter((r) => r.toLowerCase() !== RANDOM_ROUND).map((r) => r.toLowerCase()));
    plan = [];
    for (const r of rounds) {
      if (r.toLowerCase() !== RANDOM_ROUND) {
        plan.push(byName.get(r.toLowerCase()) ?? { name: r, house: [] });
        continue;
      }
      const pool = categories.filter((c) => !named.has(c.name.toLowerCase()) && !plan.includes(c));
      if (pool.length === 0) continue;
      let unused = pool.filter((c) => !usedCategories.has(c.name));
      if (unused.length === 0) {
        for (const c of pool) usedCategories.delete(c.name);
        unused = pool;
      }
      const pick = unused[Math.floor(Math.random() * unused.length)];
      usedCategories.add(pick.name);
      plan.push(pick);
    }
    if (plan.length === 0) throw new Error('Ingen runder fundet i challenge.json');

    // Everyone but the two authors votes in a duel. The game's budget is split over its rounds.
    roundBudget = budget('challenge') / plan.length;
    pointsPerVote = nice(roundBudget / Math.max(1, players.length - 2));
    roundIndex = 0;
    beginRound();
  }

  function beginRound() {
    category = plan[roundIndex].name;
    houseAnswers = plan[roundIndex].house;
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
    for (let i = 0; i + 1 < entries.length; i += 2) duels.push({ a: entries[i], b: entries[i + 1], house: null, repeat: null });
    if (entries.length % 2 === 1) {
      const last = entries[entries.length - 1];
      // Random sides, so the screen doesn't give away by position which answer is the extra one.
      const pair = (other, kind) =>
        Math.random() < 0.5 ? { a: last, b: other, house: null, repeat: null, [kind]: 'b' } : { a: other, b: last, house: null, repeat: null, [kind]: 'a' };
      // Odd one out: it meets one of the house's answers (one nobody wrote this round).
      const taken = new Set(entries.map((e) => e.text.toLowerCase()));
      const free = houseAnswers.filter((h) => !taken.has(h.toLowerCase()));
      const someoneCanVote = connectedPlayers().some((p) => !last.authorIds.includes(p.id));
      if (free.length > 0 && someoneCanVote) {
        const text = free[Math.floor(Math.random() * free.length)];
        const duel = pair({ text, authorIds: [] }, 'house');
        // More people vote against the house (only one answer's authors sit out), so each
        // vote is worth a bit less: a clean sweep is still worth the round's budget.
        const voters = connectedPlayers().filter((p) => !last.authorIds.includes(p.id)).length;
        duel.perVote = nice(roundBudget / Math.max(1, voters));
        duels.push(duel);
      } else if (entries.length >= 3) {
        // No house answers: it meets an answer that has already dueled. That answer
        // plays for no points this time (see finishVote), so it can't score twice.
        duels.push(pair(entries[Math.floor(Math.random() * (entries.length - 1))], 'repeat'));
      }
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
      // The round is over (also if too few answers came in to duel).
      if (roundIndex < plan.length - 1) {
        showcase(() => {
          roundIndex += 1;
          beginRound();
        }, `Efter runde ${roundIndex + 1} af ${plan.length}`);
        return;
      }
      game.phase = 'scoreboard';
    } else {
      game.phase = 'challenge-vote';
      startTimer(VOTE_TIME_MS, finishVote);
    }
    sendState();
  }

  const currentPerVote = () => duels[duelIndex]?.perVote ?? pointsPerVote;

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
    const { a, b, house, repeat } = duels[duelIndex];
    const perVote = currentPerVote();

    const tally = (entry, side) => {
      const voterIds = [...votes].filter(([, s]) => s === side).map(([id]) => id);
      // An answer that is back for a second duel gets its votes counted, but no points.
      // The house's answer gets its votes counted, but no points either.
      const points = side === repeat || side === house ? 0 : voterIds.length * perVote;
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
      round: roundIndex + 1,
      totalRounds: plan.length,
      pointsPerVote: game.phase === 'challenge-vote' || game.phase === 'challenge-result' ? currentPerVote() : pointsPerVote,
      rules: { writeSeconds: WRITE_TIME_MS / 1000, voteSeconds: VOTE_TIME_MS / 1000 },
      answeredIds: [...answers.keys()],
      duelIndex,
      totalDuels: duels.length,
      a: duel ? duel.a.text : null,
      b: duel ? duel.b.text : null,
      repeat: duel ? duel.repeat : null, // the side that already had its duel and plays for no points
      // Which side is the house's answer stays hidden until the result, so it gets a fair vote.
      house: duel && game.phase === 'challenge-result' ? duel.house : null,
      extra: Boolean(duel && duel.house), // this duel is the leftover answer against the house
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
