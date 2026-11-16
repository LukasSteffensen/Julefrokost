// Top list round: a ranked list (toplists.json) is hidden on the shared screen.
// Players (or teams of three) take turns. First everyone names something they
// think is near the TOP of the list, then everyone names something they think
// is near the BOTTOM. The closer to that end, the more points; a guess that
// isn't on the list at all gives nothing.
// Phases it drives, per list:
//   'toplist-turn' <-> 'toplist-result' (one pair per turn) -> 'toplist-reveal'
// and after the last list: 'scoreboard'

const fs = require('fs');
const path = require('path');
const { normalize, editDistance } = require('./text');

const LISTS_FILE = path.join(__dirname, '..', 'toplists.json');
const TURN_TIME_MS = 45_000;
const RESULT_TIME_MS = 7_000; // the result stays up this long, unless the host skips ahead
const MIN_POINTS = 100; // on the list, but at the wrong end
const MAX_POINTS = 1000; // exactly #1 (top) or exactly last (bottom)
const TEAM_SIZE = 3;
const MIN_TURNS_PER_LIST = 8; // with few players or teams, everyone goes more than once
const MAX_GUESS_LENGTH = 60;
const TEAM_NAMES = [
  'Nisserne', 'Rensdyrene', 'Julebukkene', 'Snemændene', 'Pebernødderne', 'Risengrødene',
  'Gløggerne', 'Flæskestegene', 'Brunkagerne', 'Julestjernerne', 'Mandelgaverne', 'Æbleskiverne',
];

// Every spelling that counts for an entry. "Laerke" and "Bjoern" work on keyboards
// without æ and ø, and "The Holiday" can be typed as just "Holiday".
function keysFor(names) {
  const keys = new Set();
  for (const name of names) {
    const k = normalize(name);
    for (const v of [k, k.replace(/^(the|a|an|en|et|den|det|de) /, '')]) {
      if (!v) continue;
      keys.add(v);
      keys.add(v.replaceAll('æ', 'ae').replaceAll('ø', 'oe'));
    }
  }
  return [...keys];
}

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
        keys: keysFor([e.name, ...(Array.isArray(e.alsoAccept) ? e.alsoAccept : [])]),
      }));
    if (entries.length < 2) continue;
    lists.push({
      title: list.title,
      prompt: typeof list.prompt === 'string' ? list.prompt : '',
      strict: list.strict === true, // true: no typos forgiven (Sofia is not Sofie)
      entries,
    });
  }
  return lists;
}

// Every entry the guess could mean, best ranked first. Several entries can share
// a name (two films called "Julefrokosten"). An exact match always wins. Unless
// the list is strict, typos are forgiven (one for 5+ letters, two for 10+) when
// they point at a single entry.
function findEntries(list, guess) {
  const g = normalize(guess);
  if (!g) return [];
  const exact = list.entries.filter((e) => e.keys.includes(g));
  if (exact.length || list.strict || g.length < 5) return exact;
  const allowed = g.length >= 10 ? 2 : 1;
  const close = list.entries.filter((e) => e.keys.some((k) => k.length >= 5 && editDistance(g, k) <= allowed));
  return close.length === 1 ? close : [];
}

function shuffle(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Solo: one side per player. Teams: random groups of three; a single leftover
// player joins the last team, two leftover players form their own.
function makeSides(players, teams) {
  const ids = shuffle(players.map((p) => p.id));
  if (!teams) return ids.map((id) => ({ name: null, memberIds: [id] }));
  const groups = [];
  for (let i = 0; i < ids.length; i += TEAM_SIZE) groups.push(ids.slice(i, i + TEAM_SIZE));
  if (groups.length > 1 && groups.at(-1).length === 1) groups.at(-2).push(...groups.pop());
  const names = shuffle(TEAM_NAMES);
  return groups.map((memberIds, i) => ({ name: names[i] ?? `Team ${i + 1}`, memberIds }));
}

function createToplist(game, sendState) {
  let lists = [];
  let index = -1;
  let teamMode = false;
  let sides = [];
  let turns = []; // [{ side, stage: 'top' | 'bottom' }]
  let turnIndex = -1;
  let claims = new Map(); // rank -> { side, stage }
  let gained = new Map(); // playerId -> points on this list
  let notes = new Map(); // playerId -> { text, by }: "that one is already taken"
  let result = null;
  let startedAt = 0;
  let timer = null;

  const active = () => game.phase.startsWith('toplist');
  const current = () => lists[index];
  const turn = () => turns[turnIndex];
  const memberNames = (side) => side.memberIds.map((id) => game.players.get(id)?.name).filter(Boolean);
  const sideLabel = (side) => side.name ?? memberNames(side)[0] ?? 'Someone who left';
  const canPlay = (side) => side.memberIds.some((id) => game.players.get(id)?.connected);

  // Re-reads the file on every start, so you can edit lists without restarting.
  function start({ teams = false } = {}) {
    const loaded = loadLists();
    if (loaded.length === 0) throw new Error('No lists with entries found in toplists.json');
    const players = [...game.players.values()].filter((p) => p.connected);
    if (players.length === 0) throw new Error('Nobody has joined yet');
    lists = loaded;
    teamMode = teams;
    sides = makeSides(players, teams);
    index = -1;
    nextList();
  }

  function nextList() {
    clearTimeout(timer);
    index += 1;
    claims = new Map();
    gained = new Map();
    notes = new Map();
    result = null;
    if (index >= lists.length) {
      game.phase = 'scoreboard';
      sendState();
      return;
    }
    // Everyone aims for the top first; the bottom pass runs in reverse order,
    // so whoever had to go last gets to go first.
    const order = shuffle(sides);
    turns = [];
    do {
      turns.push(...order.map((side) => ({ side, stage: 'top' })));
      turns.push(...[...order].reverse().map((side) => ({ side, stage: 'bottom' })));
    } while (turns.length < MIN_TURNS_PER_LIST);
    turnIndex = -1;
    nextTurn();
  }

  function nextTurn() {
    clearTimeout(timer);
    result = null;
    notes = new Map();
    do turnIndex += 1;
    while (turnIndex < turns.length && !canPlay(turn().side)); // skip sides where everyone has left
    if (turnIndex >= turns.length) {
      game.phase = 'toplist-reveal';
    } else {
      game.phase = 'toplist-turn';
      startedAt = Date.now();
      timer = setTimeout(() => finishTurn(null, null), TURN_TIME_MS);
    }
    sendState();
  }

  function pointsFor(rank, stage) {
    const last = current().entries.length;
    const closeness = stage === 'top' ? (last - rank) / (last - 1) : (rank - 1) / (last - 1);
    return Math.round(MIN_POINTS + (MAX_POINTS - MIN_POINTS) * closeness);
  }

  function guess(playerId, text) {
    if (game.phase !== 'toplist-turn' || !turn().side.memberIds.includes(playerId)) return;
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_GUESS_LENGTH);
    if (!clean) return;
    const matches = findEntries(current(), clean);
    const free = matches.filter((e) => !claims.has(e.rank));
    if (matches.length && !free.length) {
      // Already on the board: no penalty, just try something else.
      notes.set(playerId, { text: matches[0].name, by: sideLabel(claims.get(matches[0].rank).side) });
      sendState();
      return;
    }
    // Aiming for the bottom, the lowest entry with that name is the kindest reading.
    finishTurn(clean, (turn().stage === 'top' ? free[0] : free.at(-1)) ?? null);
  }

  // text === null means the timer ran out.
  function finishTurn(text, entry) {
    if (game.phase !== 'toplist-turn') return;
    clearTimeout(timer);
    const { side, stage } = turn();
    const points = entry ? pointsFor(entry.rank, stage) : 0;
    if (entry) {
      claims.set(entry.rank, { side, stage });
      for (const id of side.memberIds) {
        const player = game.players.get(id);
        if (!player) continue;
        player.score += points;
        gained.set(id, (gained.get(id) ?? 0) + points);
      }
    }
    result = {
      by: sideLabel(side),
      stage,
      timedOut: text === null,
      text: entry ? entry.name : text,
      rank: entry ? entry.rank : null,
      count: entry ? entry.count : null,
      points,
    };
    game.phase = 'toplist-result';
    timer = setTimeout(nextTurn, RESULT_TIME_MS);
    sendState();
  }

  function next() {
    if (game.phase === 'toplist-turn') finishTurn(null, null);
    else if (game.phase === 'toplist-result') nextTurn();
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
    const waiting = game.phase === 'toplist-turn';
    const t = revealed ? null : turn();
    return {
      index,
      total: lists.length,
      title: list.title,
      prompt: list.prompt,
      teamMode,
      revealed,
      turnNumber: turnIndex + 1,
      turnCount: turns.length,
      stage: t?.stage ?? null,
      turnBy: t ? sideLabel(t.side) : null,
      turnIds: t ? t.side.memberIds : [],
      sides: sides.map((side) => ({ label: sideLabel(side), members: memberNames(side), active: t?.side === side })),
      result,
      durationMs: TURN_TIME_MS,
      remainingMs: waiting ? Math.max(0, TURN_TIME_MS - (Date.now() - startedAt)) : 0,
      slots: list.entries.map((e) => {
        const claim = claims.get(e.rank);
        const open = revealed || claim !== undefined;
        return {
          rank: e.rank,
          name: open ? e.name : null,
          count: open ? e.count : null,
          by: claim ? sideLabel(claim.side) : null,
        };
      }),
    };
  }

  // What only this player may see.
  function playerState(playerId) {
    const side = sides.find((s) => s.memberIds.includes(playerId));
    return {
      team: side?.name ?? null,
      teammates: side ? memberNames({ memberIds: side.memberIds.filter((id) => id !== playerId) }) : [],
      note: notes.get(playerId) ?? null,
      gained: gained.get(playerId) ?? 0,
    };
  }

  return { start, next, guess, stop, publicState, playerState };
}

module.exports = { createToplist };
