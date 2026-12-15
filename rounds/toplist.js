// Top list round: ranked lists (toplists.json) are hidden on the shared screen
// and played one after another. Each list has a "mode":
//
//   "speed"  Everyone types as many guesses as they can before the time runs
//            out. The first player to find an entry claims it.
//   "teams"  Random teams of three take turns. Every team gets three tries at
//            naming the TOP of the list: the closer to #1, the more points. A
//            guess that isn't on the list at all gives nothing. Close spellings
//            and partial titles count, so nobody loses points to a typo.
//   "turns"  Like "teams", but every player is on their own. The player with the
//            lowest score goes first, so whoever is behind gets the first pick.
//
// Team lists are switched off for now: a list marked "teams" is played as "turns".
//
// Phases it drives, per list. The host moves on from every screen marked *.
//   'toplist-intro'*   the rules of this list
//   'toplist-teams'*   who is on which team (only right after the teams are made)
//   speed:        'toplist-speed'
//   teams/turns:  'toplist-turn' <-> 'toplist-result' (one pair per guess)
//   'toplist-reveal'*  the whole list
// and after the last list: 'scoreboard'

const fs = require('fs');
const path = require('path');
const { normalize, editDistance, typoDistance } = require('./text');

const LISTS_FILE = path.join(__dirname, '..', 'toplists.json');
const MODES = ['speed', 'teams', 'turns'];
const TEAMS_ENABLED = false; // set to true to bring the team lists back
const MAX_GUESS_LENGTH = 60;
const { budget, nice } = require('./scoring');
// Points: every list has its own budget (scoring.js), by its mode: a turn list
// takes much longer to play than a speed list, so it is worth more.

// Speed lists
const SPEED_TIME_MS = 120_000;
// An entry is worth on average (list budget x players / entries), so if half the
// list is found, the average player gets half the list's budget, whatever the
// number of players or entries. #1 is worth 1.5x the average, the last 0.5x.
const SPEED_TOP_FACTOR = 1.5;
const SPEED_BOTTOM_FACTOR = 0.5;

// Turn-based lists
const TEAM_SIZE = 3;
const GUESSES_PER_SIDE = 2; // each player (or team) gets this many tries at the top, unless the list sets "guesses"
const TURN_TIME_MS = 45_000;
const RESULT_TIME_MS = 7_000; // the result stays up this long, unless the host skips ahead
// Exactly #1 gives the list's budget split over a player's guesses; the very bottom 10 % of that.
const MIN_SHARE = 0.1;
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
        artist: typeof e.artist === 'string' && e.artist.trim() ? e.artist.trim() : null,
        keys: keysFor([e.name, ...(Array.isArray(e.alsoAccept) ? e.alsoAccept : [])]),
      }));
    if (entries.length < 2) continue;
    lists.push({
      title: list.title,
      prompt: typeof list.prompt === 'string' ? list.prompt : '',
      mode: !MODES.includes(list.mode) ? 'speed' : list.mode === 'teams' && !TEAMS_ENABLED ? 'turns' : list.mode,
      strict: list.strict === true, // true: no typos forgiven (Sofia is not Sofie)
      guesses: Number.isInteger(list.guesses) && list.guesses > 0 ? list.guesses : GUESSES_PER_SIDE,
      entries,
    });
  }
  return lists;
}

// Every entry the guess could mean, best ranked first. Several entries can share
// a name (two songs with the same title). An exact match always wins.
//   strict lists:  exact spelling only (Sofia is not Sofie).
//   speed lists:   a typo is forgiven (one for 5+ letters, two for 10+) when it
//                  points at a single entry.
//   turn lists:    forgiving, because a misspelling shouldn't cost a turn. See closeness().
function findEntries(list, guess) {
  const g = normalize(guess);
  if (!g) return [];
  const exact = list.entries.filter((e) => e.keys.includes(g));
  if (exact.length || list.strict) return exact;
  if (list.mode !== 'speed') {
    let best = Infinity;
    let found = [];
    for (const e of list.entries) {
      const score = Math.min(...e.keys.map((k) => closeness(g, k)));
      if (score < best) [best, found] = [score, [e]];
      else if (score === best && score < Infinity) found.push(e);
    }
    return found;
  }
  if (g.length < 5) return [];
  const allowed = g.length >= 10 ? 2 : 1;
  const close = list.entries.filter((e) => e.keys.some((k) => k.length >= 5 && editDistance(g, k) <= allowed));
  return close.length === 1 ? close : [];
}

// How far a guess is from a title (lower is closer), or Infinity if it is too far.
//   typos:          about one per four letters, a swap counts as one ("Jingel bels", "Fairytail of New York")
//   spaces:         "Jul det cool" = "Juldetcool", "Søren Banjo Mus" = "Søren Banjomus"
//   start of title: "All I want for Christmas" or "Fairytale" for longer titles,
//                   as long as the guess is at least 5 letters and 40% of the title.
const squash = (s) => s.replaceAll(' ', '');
function closeness(guess, key) {
  const g = squash(guess);
  const k = squash(key);
  const allowed = Math.min(Math.floor(k.length / 4), 3);
  const full = typoDistance(g, k);
  if (full <= allowed) return full / Math.max(k.length, 1);
  if (g.length < 5 || g.length < k.length * 0.4) return Infinity;
  const start = typoDistance(g, k.slice(0, g.length));
  if (start <= Math.min(Math.floor(g.length / 4), 3)) return 1 + start / g.length;
  return Infinity;
}

function shuffle(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Random groups of three. A single leftover player joins the last team, two
// leftover players form their own. With very few players the teams shrink so
// there are always at least two of them: 4 players play 2 v 2, fewer play alone.
function makeTeams(players) {
  const ids = shuffle(players.map((p) => p.id));
  const size = ids.length <= 3 ? 1 : ids.length === 4 ? 2 : TEAM_SIZE;
  const groups = [];
  for (let i = 0; i < ids.length; i += size) groups.push(ids.slice(i, i + size));
  if (groups.length > 1 && groups.at(-1).length === 1) groups.at(-2).push(...groups.pop());
  const names = shuffle(TEAM_NAMES);
  return groups.map((memberIds, i) => ({ name: names[i] ?? `Hold ${i + 1}`, memberIds }));
}

function createToplist(game, sendState, showcase = (resume) => resume()) {
  let lists = [];
  let index = -1;
  let teams = null; // made when the first "teams" list starts, then kept for the later ones
  let sides = []; // who takes the turns on the current list: the teams, or every player alone
  let turns = []; // [{ side }], one per guess
  let turnIndex = -1;
  let claims = new Map(); // rank -> the side that found it
  let gained = new Map(); // playerId -> points on this list
  let feedback = new Map(); // playerId -> what happened to their latest guess (private)
  let hits = new Map(); // playerId -> entries found on this list (speed)
  let sidePoints = new Map(); // side -> points on this list (turn-based)
  let latestRank = null; // the entry found most recently: the shared screen scrolls to it
  let result = null;
  let startedAt = 0;
  let timer = null;
  let listPoints = 0; // the budget for the current list
  let maxPoints = 0; // turn lists: for exactly #1
  let minPoints = 0; // turn lists: for the very bottom
  let speedAverage = 0; // speed lists: what an entry is worth on average

  const active = () => game.phase.startsWith('toplist');
  const current = () => lists[index];
  const turn = () => turns[turnIndex];
  const connected = () => [...game.players.values()].filter((p) => p.connected);
  const memberNames = (side) => side.memberIds.map((id) => game.players.get(id)?.name).filter(Boolean);
  const sideLabel = (side) => side.name ?? memberNames(side)[0] ?? 'En, der er gået';
  const canPlay = (side) => side.memberIds.some((id) => game.players.get(id)?.connected);

  // Re-reads the file on every start, so you can edit lists without restarting.
  function start() {
    const loaded = loadLists();
    if (loaded.length === 0) throw new Error('Ingen lister med svar fundet i toplists.json');
    if (connected().length === 0) throw new Error('Ingen spillere er med endnu');
    lists = loaded;
    teams = null;
    index = -1;
    nextList();
  }

  function nextList() {
    clearTimeout(timer);
    index += 1;
    claims = new Map();
    gained = new Map();
    feedback = new Map();
    hits = new Map();
    sidePoints = new Map();
    latestRank = null;
    result = null;
    turns = [];
    turnIndex = -1;
    sides = [];
    if (index < lists.length) {
      listPoints = nice(budget(current().mode === 'speed' ? 'toplistSpeed' : 'toplistTurns'));
      maxPoints = nice(listPoints / current().guesses);
      minPoints = nice(maxPoints * MIN_SHARE);
    }
    // Every list opens with its rules; the host presses continue to begin.
    game.phase = index >= lists.length ? 'scoreboard' : 'toplist-intro';
    sendState();
  }

  function beginList() {
    const { mode } = current();
    let freshTeams = false;
    if (mode === 'speed') {
      speedAverage = (listPoints * Math.max(1, connected().length)) / current().entries.length;
      game.phase = 'toplist-speed';
      startedAt = Date.now();
      timer = setTimeout(reveal, SPEED_TIME_MS);
      sendState();
      return;
    }

    if (mode === 'teams') {
      // Anyone who joined after the teams were made is put on the smallest team.
      freshTeams = !teams;
      teams ??= makeTeams(connected());
      for (const p of connected()) {
        if (teams.some((t) => t.memberIds.includes(p.id))) continue;
        teams.reduce((a, b) => (b.memberIds.length < a.memberIds.length ? b : a)).memberIds.push(p.id);
      }
      sides = teams;
    } else {
      // Lowest score first; a tie is settled at random.
      sides = shuffle(connected())
        .sort((a, b) => a.score - b.score)
        .map((p) => ({ name: null, memberIds: [p.id] }));
    }
    // Everyone aims for the top, round after round in the same order.
    const order = mode === 'turns' ? sides : shuffle(sides);
    for (let i = 0; i < current().guesses; i++) turns.push(...order.map((side) => ({ side })));
    if (freshTeams) {
      // Give everyone a moment to find their team before the first turn.
      game.phase = 'toplist-teams';
      sendState();
    } else {
      nextTurn();
    }
  }

  function award(side, points, rank) {
    latestRank = rank;
    sidePoints.set(side, (sidePoints.get(side) ?? 0) + points);
    for (const id of side.memberIds) {
      const player = game.players.get(id);
      if (!player) continue;
      player.score += points;
      gained.set(id, (gained.get(id) ?? 0) + points);
    }
  }

  function guess(playerId, text) {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_GUESS_LENGTH);
    if (!clean || !game.players.has(playerId)) return;
    if (game.phase === 'toplist-speed') speedGuess(playerId, clean);
    else if (game.phase === 'toplist-turn' && turn().side.memberIds.includes(playerId)) turnGuess(playerId, clean);
  }

  // ----- Speed -----

  function speedGuess(playerId, text) {
    const matches = findEntries(current(), text);
    const entry = matches.find((e) => !claims.has(e.rank));
    if (entry) {
      const points = speedPointsFor(entry.rank);
      const side = { name: null, memberIds: [playerId] };
      claims.set(entry.rank, side);
      award(side, points, entry.rank);
      hits.set(playerId, (hits.get(playerId) ?? 0) + 1);
      feedback.set(playerId, { status: 'hit', text: entry.name, rank: entry.rank, points });
    } else if (matches.length) {
      const owner = claims.get(matches[0].rank);
      feedback.set(playerId, {
        status: owner.memberIds.includes(playerId) ? 'yours' : 'taken',
        text: matches[0].name,
        by: sideLabel(owner),
      });
    } else {
      feedback.set(playerId, { status: 'miss', text });
    }
    if (claims.size === current().entries.length) reveal();
    else sendState();
  }

  function speedPointsFor(rank) {
    const last = current().entries.length;
    const factor = SPEED_BOTTOM_FACTOR + ((SPEED_TOP_FACTOR - SPEED_BOTTOM_FACTOR) * (last - rank)) / (last - 1);
    return Math.max(5, Math.round((speedAverage * factor) / 5) * 5);
  }

  function reveal() {
    if (!active()) return;
    clearTimeout(timer);
    result = null;
    game.phase = 'toplist-reveal';
    sendState();
  }

  // ----- Turns -----

  // During the intro and the team screen no turn has started yet.
  function nextTurn() {
    clearTimeout(timer);
    result = null;
    feedback = new Map();
    do turnIndex += 1;
    while (turnIndex < turns.length && !canPlay(turn().side)); // skip sides where everyone has left
    if (turnIndex >= turns.length) {
      reveal();
      return;
    }
    game.phase = 'toplist-turn';
    startedAt = Date.now();
    timer = setTimeout(() => finishTurn(null, null), TURN_TIME_MS);
    sendState();
  }

  function pointsFor(rank) {
    const last = current().entries.length;
    return Math.round(minPoints + ((maxPoints - minPoints) * (last - rank)) / (last - 1));
  }

  function turnGuess(playerId, text) {
    const matches = findEntries(current(), text);
    const free = matches.filter((e) => !claims.has(e.rank));
    if (matches.length && !free.length) {
      // Already on the board: no penalty, just try something else.
      feedback.set(playerId, { status: 'taken', text: matches[0].name, by: sideLabel(claims.get(matches[0].rank)) });
      sendState();
      return;
    }
    finishTurn(text, free[0] ?? null); // the best ranked reading of the guess
  }

  // text === null means the timer ran out.
  function finishTurn(text, entry) {
    if (game.phase !== 'toplist-turn') return;
    clearTimeout(timer);
    const { side } = turn();
    const points = entry ? pointsFor(entry.rank) : 0;
    if (entry) {
      claims.set(entry.rank, side);
      award(side, points, entry.rank);
    }
    result = {
      by: sideLabel(side),
      guess: text, // what was typed, in case the list spells it differently
      timedOut: text === null,
      text: entry ? entry.name : text,
      rank: entry ? entry.rank : null,
      points,
    };
    game.phase = 'toplist-result';
    timer = setTimeout(nextTurn, RESULT_TIME_MS);
    sendState();
  }

  function next() {
    if (game.phase === 'toplist-intro') beginList();
    else if (game.phase === 'toplist-teams') nextTurn();
    else if (game.phase === 'toplist-speed') reveal();
    else if (game.phase === 'toplist-turn') finishTurn(null, null);
    else if (game.phase === 'toplist-result') nextTurn();
    else if (game.phase === 'toplist-reveal') {
      // A peek at the standings between the categories (not after the last one:
      // the game's own end does that).
      if (index < lists.length - 1) showcase(nextList, `Efter kategori ${index + 1} af ${lists.length}`);
      else nextList();
    }
  }

  function stop() {
    clearTimeout(timer);
  }

  // What everyone may see. Unclaimed entries stay blank until the reveal.
  function publicState() {
    if (!active()) return null;
    const list = current();
    const revealed = game.phase === 'toplist-reveal';
    const speed = list.mode === 'speed';
    const t = !speed && !revealed ? turn() : null;
    const durationMs = speed ? SPEED_TIME_MS : TURN_TIME_MS;
    const running = game.phase === 'toplist-speed' || game.phase === 'toplist-turn';
    return {
      index,
      total: lists.length,
      title: list.title,
      prompt: list.prompt,
      mode: list.mode,
      revealed,
      found: claims.size,
      latestRank,
      entryCount: list.entries.length,
      showcaseNext: index < lists.length - 1, // after the reveal, the next press shows a peek at the standings
      rules: {
        speedSeconds: SPEED_TIME_MS / 1000,
        turnSeconds: TURN_TIME_MS / 1000,
        guessesPerSide: list.guesses,
        teamSize: TEAM_SIZE,
        maxPoints,
      },
      turnNumber: turnIndex + 1,
      turnCount: turns.length,
      turnBy: t ? sideLabel(t.side) : null,
      turnIds: t ? t.side.memberIds : [],
      sides: sides.map((side) => ({
        label: sideLabel(side),
        members: memberNames(side),
        memberIds: side.memberIds,
        points: sidePoints.get(side) ?? 0,
        active: t?.side === side,
      })),
      result,
      durationMs,
      remainingMs: running ? Math.max(0, durationMs - (Date.now() - startedAt)) : 0,
      slots: list.entries.map((e) => {
        const owner = claims.get(e.rank);
        const open = revealed || owner !== undefined;
        return {
          rank: e.rank,
          name: open ? e.name : null,
          artist: open ? e.artist : null,
          count: open ? e.count : null,
          by: owner ? sideLabel(owner) : null,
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
      feedback: feedback.get(playerId) ?? null,
      hits: hits.get(playerId) ?? 0,
      gained: gained.get(playerId) ?? 0,
    };
  }

  return { start, next, guess, stop, publicState, playerState };
}

module.exports = { createToplist };
