// Top list round: everyone types guesses for the entries on a ranked list
// (toplists.json). The first player to guess an entry claims it.
// Phases it drives: 'toplist' -> 'toplist-reveal' -> (next list ...) -> 'scoreboard'

const fs = require('fs');
const path = require('path');
const { normalize, editDistance } = require('./text');

const LISTS_FILE = path.join(__dirname, '..', 'toplists.json');
const LIST_TIME_MS = 180_000;
const BASE_POINTS = 50;
const POINTS_PER_RANK = 1; // further down the list = harder to think of = worth more
const MAX_GUESS_LENGTH = 40;

function loadLists() {
  const raw = JSON.parse(fs.readFileSync(LISTS_FILE, 'utf8'));
  const lists = [];
  for (const list of raw) {
    if (typeof list?.title !== 'string' || !Array.isArray(list.entries)) continue;
    const entries = list.entries
      .filter((e) => typeof e?.name === 'string' && e.name.trim())
      .map((e, i) => ({
        rank: i + 1,
        name: e.name.trim(),
        count: Number.isFinite(e.count) ? e.count : null,
        // "Laerke" and "Bjoern" count too, for keyboards without æ and ø.
        keys: [e.name, ...(Array.isArray(e.alsoAccept) ? e.alsoAccept : [])]
          .map(normalize)
          .flatMap((k) => [k, k.replaceAll('æ', 'ae').replaceAll('ø', 'oe')]),
      }));
    if (entries.length) lists.push({ title: list.title, unit: typeof list.unit === 'string' ? list.unit : '', entries });
  }
  return lists;
}

// Exact match first ("Luca" must never be read as a typo of "Lucas"). Otherwise
// one typo is forgiven for 5+ letter guesses, if it points at a single entry.
function findEntry(entries, guess) {
  const g = normalize(guess);
  if (!g) return null;
  const exact = entries.find((e) => e.keys.includes(g));
  if (exact) return exact;
  if (g.length < 5) return null;
  const close = entries.filter((e) => e.keys.some((k) => k.length >= 5 && editDistance(g, k) <= 1));
  return close.length === 1 ? close[0] : null;
}

function createToplist(game, sendState) {
  let lists = [];
  let index = -1;
  let claims = new Map(); // rank -> playerId
  let stats = new Map(); // playerId -> { hits, points, last }
  let startedAt = 0;
  let timer = null;

  const active = () => game.phase === 'toplist' || game.phase === 'toplist-reveal';
  const current = () => lists[index];

  // Re-reads the file on every start, so you can edit lists without restarting.
  function start() {
    lists = loadLists();
    if (lists.length === 0) throw new Error('No lists with entries found in toplists.json');
    index = -1;
    nextList();
  }

  function nextList() {
    clearTimeout(timer);
    index += 1;
    claims = new Map();
    stats = new Map();
    if (index >= lists.length) {
      game.phase = 'scoreboard';
    } else {
      game.phase = 'toplist';
      startedAt = Date.now();
      timer = setTimeout(reveal, LIST_TIME_MS);
    }
    sendState();
  }

  function guess(playerId, text) {
    if (game.phase !== 'toplist') return;
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_GUESS_LENGTH);
    if (!clean) return;
    const player = game.players.get(playerId);
    const mine = stats.get(playerId) ?? { hits: 0, points: 0, last: null };
    stats.set(playerId, mine);

    const entry = findEntry(current().entries, clean);
    if (!entry) {
      mine.last = { text: clean, status: 'miss' };
    } else if (claims.has(entry.rank)) {
      const owner = claims.get(entry.rank);
      mine.last = {
        text: entry.name,
        status: owner === playerId ? 'yours' : 'taken',
        by: game.players.get(owner)?.name ?? 'someone',
      };
    } else {
      const points = BASE_POINTS + POINTS_PER_RANK * entry.rank;
      claims.set(entry.rank, playerId);
      player.score += points;
      mine.hits += 1;
      mine.points += points;
      mine.last = { text: entry.name, status: 'hit', rank: entry.rank, points };
    }

    if (claims.size === current().entries.length) reveal();
    else sendState();
  }

  function reveal() {
    if (game.phase !== 'toplist') return;
    clearTimeout(timer);
    game.phase = 'toplist-reveal';
    sendState();
  }

  function next() {
    if (game.phase === 'toplist') reveal();
    else if (game.phase === 'toplist-reveal') nextList();
  }

  function stop() {
    clearTimeout(timer);
  }

  // What everyone may see. Unclaimed entries stay blank until the reveal.
  function publicState() {
    if (!active()) return null;
    const list = current();
    const revealed = game.phase === 'toplist-reveal';
    return {
      index,
      total: lists.length,
      title: list.title,
      unit: list.unit,
      revealed,
      found: claims.size,
      durationMs: LIST_TIME_MS,
      remainingMs: revealed ? 0 : Math.max(0, LIST_TIME_MS - (Date.now() - startedAt)),
      slots: list.entries.map((e) => {
        const owner = claims.get(e.rank);
        const open = revealed || owner !== undefined;
        return {
          rank: e.rank,
          name: open ? e.name : null,
          count: open ? e.count : null,
          by: owner === undefined ? null : game.players.get(owner)?.name ?? '?',
        };
      }),
    };
  }

  // What only this player may see.
  function playerState(playerId) {
    const mine = stats.get(playerId);
    return { hits: mine?.hits ?? 0, points: mine?.points ?? 0, last: mine?.last ?? null };
  }

  return { start, next, guess, stop, publicState, playerState };
}

module.exports = { createToplist };
