// Secret standings, but teasing: after each game the shared screen shows one
// small peek at the standings instead of the whole list.
//
// Each peek is picked at random from those not shown yet, so every kind is used
// once before any repeats. After the last game of the night (every game type
// has been played) nothing is shown: the finale reveals it all.
// Long games also stop for a peek in the middle (a "showcase", see server.js):
// after each toplist category and halfway through the guessing game. Those use
// the same rotation.
// When the game master shows the full standings, no peek is needed.

const KINDS = [
  'one-place', // 1. one of the top 3 places, with name and score
  'top-names', // 2. the names in the top 3, but no scores and no order
  'scores-only', // 3. every score, but no names
  'two-outsiders', // 4. two players outside the top 3, with place and score
  'gap-to-top', // 5. everyone, with how far behind first place they are; first place is ???
  'rocket', // 6. who got the most points in the game (or the part of it) that just ended
  'versus', // 7. two random players: only who of them leads
  'bottom', // 8. only the last place, by name
];

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pickOne = (list) => list[Math.floor(Math.random() * list.length)];

function createTeaser() {
  let played = new Set(); // game types finished tonight
  let used = new Set(); // teaser kinds shown tonight
  let current = null;

  // Places like the finale: equal scores share a place.
  function ranked(players) {
    const sorted = [...players].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'da'));
    return sorted.map((p) => ({
      id: p.id,
      name: p.name,
      icon: p.icon,
      color: p.color,
      score: p.score,
      gained: p.gained ?? 0,
      place: sorted.findIndex((q) => q.score === p.score) + 1,
    }));
  }

  // Which kinds make sense with this many players.
  function possible(kind, list) {
    if (kind === 'two-outsiders') return list.filter((p) => p.place > 3).length >= 2;
    if (kind === 'top-names') return list.length >= 4; // with 3 or fewer it shows everyone
    if (kind === 'rocket') return list.some((p) => p.gained > 0);
    if (kind === 'bottom') return list.length >= 3 && list.some((p) => p.place > 1);
    return list.length >= 2;
  }

  function build(kind, list) {
    if (kind === 'one-place') {
      const spots = [1, 2, 3].filter((n) => list.some((p) => p.place === n));
      const place = pickOne(spots);
      return { kind, place, players: list.filter((p) => p.place === place) };
    }
    if (kind === 'top-names') {
      return { kind, players: shuffle(list.filter((p) => p.place <= 3)).map(({ score, place, gained, ...p }) => p) };
    }
    if (kind === 'scores-only') {
      return { kind, scores: list.map((p) => p.score) };
    }
    if (kind === 'two-outsiders') {
      return { kind, players: shuffle(list.filter((p) => p.place > 3)).slice(0, 2).sort((a, b) => a.place - b.place) };
    }
    if (kind === 'gap-to-top') {
      const top = list[0].score;
      return {
        kind,
        leaders: list.filter((p) => p.place === 1).length,
        players: list.filter((p) => p.place > 1).map(({ score, place, gained, ...p }) => ({ ...p, behind: top - score })),
      };
    }
    if (kind === 'rocket') {
      const best = Math.max(...list.map((p) => p.gained));
      return { kind, gained: best, players: list.filter((p) => p.gained === best).map(({ score, place, gained, ...p }) => p) };
    }
    if (kind === 'versus') {
      const [a, b] = shuffle(list).slice(0, 2);
      const strip = ({ score, place, gained, ...p }) => p;
      return { kind, a: strip(a), b: strip(b), leader: a.score === b.score ? null : a.score > b.score ? 'a' : 'b' };
    }
    // bottom: whoever is last (all of them, if they share it)
    const last = list.at(-1).place;
    return { kind, players: list.filter((p) => p.place === last).map(({ score, place, gained, ...p }) => p) };
  }

  // Called once when a game has just ended and the scoreboard comes up.
  // `remaining` = the game types that have not been played yet (finale excluded).
  // `startScores` = everyone's score when the game began (for the rocket).
  function gameEnded(roundName, players, remainingAfter, startScores = new Map()) {
    if (roundName) played.add(roundName);
    current = null;
    if (remainingAfter(played).length === 0) return; // the last game: keep it all for the finale
    pick(players, startScores, 'game');
  }

  // A showcase in the middle of a game. `startScores` = scores when this part began.
  function midGame(players, startScores = new Map()) {
    current = null;
    pick(players, startScores, 'part');
  }

  // scope: 'game' after a whole game, 'part' after part of one (for the rocket's text).
  function pick(players, startScores, scope) {
    const list = ranked(players.map((p) => ({ ...p, gained: p.score - (startScores.get(p.id) ?? 0) })));
    let options = KINDS.filter((k) => !used.has(k) && possible(k, list));
    if (options.length === 0) {
      used = new Set();
      options = KINDS.filter((k) => possible(k, list));
    }
    if (options.length === 0) return;
    const kind = pickOne(options);
    used.add(kind);
    current = { ...build(kind, list), scope };
  }

  function reset() {
    played = new Set();
    used = new Set();
    current = null;
  }

  return { gameEnded, midGame, reset, current: () => current, played: () => [...played] };
}

module.exports = { createTeaser };
