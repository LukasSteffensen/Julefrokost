// Point balance shared by every game.
//
// Every game is worth about the same over a whole play-through, however many
// questions, lists or duels it has: GAME_POINTS is roughly what a top
// performance earns in one game, and an average player gets about half.
// Each game shares that budget out over its own rounds, so a quiz with 7
// questions makes each question worth 1/7 of it, and one with 14 questions 1/14.
//
// To make every game bigger or smaller, change GAME_POINTS. The games keep
// their balance against each other.

const GAME_POINTS = 3000;

// Round to a number that is nice to read on the screen: 430, not 428.57.
function nice(n) {
  const step = n >= 200 ? 10 : 5;
  return Math.max(step, Math.round(n / step) * step);
}

// The budget for one of `count` equal rounds (questions, lists, ...).
function perRound(count) {
  return nice(GAME_POINTS / Math.max(1, count));
}

module.exports = { GAME_POINTS, nice, perRound };
