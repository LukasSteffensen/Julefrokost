// Secret standings, but teasing: after each game the shared screen shows one
// small peek at the standings instead of the whole list.
//
// Each peek is picked at random from those not shown yet, so every kind is used
// once before any repeats. After the last game of the night (every game type
// has been played) nothing is shown: the finale reveals it all.
// When the game master shows the full standings, no peek is needed.

const KINDS = [
  'one-place', // 1. one of the top 3 places, with name and score
  'top-names', // 2. the names in the top 3, but no scores and no order
  'scores-only', // 3. every score, but no names
  'two-outsiders', // 4. two players outside the top 3, with place and score
  'first-digit', // 5. everyone, but only the first digit of their score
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
      place: sorted.findIndex((q) => q.score === p.score) + 1,
    }));
  }

  // Which kinds make sense with this many players.
  function possible(kind, list) {
    if (kind === 'two-outsiders') return list.filter((p) => p.place > 3).length >= 2;
    if (kind === 'top-names') return list.length >= 4; // with 3 or fewer it shows everyone
    return list.length >= 2;
  }

  function build(kind, list) {
    if (kind === 'one-place') {
      const spots = [1, 2, 3].filter((n) => list.some((p) => p.place === n));
      const place = pickOne(spots);
      return { kind, place, players: list.filter((p) => p.place === place) };
    }
    if (kind === 'top-names') {
      return { kind, players: shuffle(list.filter((p) => p.place <= 3)).map(({ score, place, ...p }) => p) };
    }
    if (kind === 'scores-only') {
      return { kind, scores: list.map((p) => p.score) };
    }
    if (kind === 'two-outsiders') {
      return { kind, players: shuffle(list.filter((p) => p.place > 3)).slice(0, 2).sort((a, b) => a.place - b.place) };
    }
    // first-digit: in name order, so the order gives nothing away
    return {
      kind,
      players: list
        .map(({ score, place, ...p }) => ({ ...p, digit: String(Math.abs(score))[0], digits: String(Math.abs(score)).length }))
        .sort((a, b) => a.name.localeCompare(b.name, 'da')),
    };
  }

  // Called once when a game has just ended and the scoreboard comes up.
  // `remaining` = the game types that have not been played yet (finale excluded).
  function gameEnded(roundName, players, remainingAfter) {
    if (roundName) played.add(roundName);
    current = null;
    if (remainingAfter(played).length === 0) return; // the last game: keep it all for the finale
    const list = ranked(players);
    let options = KINDS.filter((k) => !used.has(k) && possible(k, list));
    if (options.length === 0) {
      used = new Set();
      options = KINDS.filter((k) => possible(k, list));
    }
    if (options.length === 0) return;
    const kind = pickOne(options);
    used.add(kind);
    current = build(kind, list);
  }

  function reset() {
    played = new Set();
    used = new Set();
    current = null;
  }

  return { gameEnded, reset, current: () => current, played: () => [...played] };
}

module.exports = { createTeaser };
