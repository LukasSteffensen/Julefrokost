// Finale: crowning the winner at the end of the night. Started from the lobby
// like a round. The standings are frozen at the start, then revealed one step
// at a time by the host, for suspense:
//   'everyone from 4th place down' -> 3rd -> 2nd -> (drumroll) -> the winner
// Steps without anybody in them are skipped (with two players there is no 3rd).
// Phase: 'finale'. After the winner, "next" goes back to the lobby.

function createFinale(game, sendState) {
  let ranking = []; // [{ id, name, score, place }] best first, frozen at the start
  let stages = []; // e.g. ['rest', 3, 2, 1]
  let step = 0; // how many stages have been revealed

  function start() {
    const players = [...game.players.values()];
    if (players.length === 0) throw new Error('Der er ingen spillere at kåre');
    const sorted = players.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name, 'da'));
    // Equal scores share a place: 1, 2, 2, 4.
    ranking = sorted.map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score,
      place: sorted.findIndex((q) => q.score === p.score) + 1,
    }));
    const n = ranking.length;
    stages = [];
    if (n > 3) stages.push('rest');
    if (n >= 3) stages.push(3);
    if (n >= 2) stages.push(2);
    stages.push(1);
    step = 0;
    game.phase = 'finale';
    sendState();
  }

  // Positions in the ranking (0 = best) a stage shows.
  function positionsOf(stage) {
    if (stage === 'rest') return ranking.slice(3).map((_, i) => i + 3);
    return [stage - 1];
  }

  function revealedPositions() {
    return stages.slice(0, step).flatMap(positionsOf);
  }

  function next() {
    if (game.phase !== 'finale') return;
    if (step < stages.length) step += 1;
    else game.phase = 'lobby';
    sendState();
  }

  function stop() {}

  // Only what has been revealed, so nobody can peek at the winner.
  function publicState() {
    if (game.phase !== 'finale') return null;
    const shown = new Set(revealedPositions());
    return {
      playerCount: ranking.length,
      lastStage: stages[step - 1] ?? null, // what was just revealed
      nextStage: stages[step] ?? null, // what the next press reveals (null: all done)
      done: step >= stages.length,
      entries: ranking
        .map((r, pos) => ({ pos, name: r.name, score: r.score, place: r.place }))
        .filter((r) => shown.has(r.pos)),
    };
  }

  function playerState(playerId) {
    if (game.phase !== 'finale') return null;
    const pos = ranking.findIndex((r) => r.id === playerId);
    const revealed = pos >= 0 && revealedPositions().includes(pos);
    return {
      revealed,
      place: revealed ? ranking[pos].place : null,
      score: revealed ? ranking[pos].score : null,
      total: ranking.length,
    };
  }

  return { start, next, stop, publicState, playerState };
}

module.exports = { createFinale };
