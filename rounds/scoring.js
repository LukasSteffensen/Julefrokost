// Point balance shared by every game.
//
// The quiz is the yardstick: a whole quiz is worth GAME_POINTS, which is roughly
// what the best player earns in it (an average player gets about half).
// Every other game is worth a multiple of that, by how long it takes to play
// (with ~10 players). A longer game gives more points in total, but less per
// minute than the quiz, so one long game can't decide the whole night alone.
//
//   game          budget        typical length
//   quiz          1.0  = 3000   ~5 min (7 questions)
//   guess         1.5  = 4500   ~9 min (7 questions with long reveals)
//   challenge     1.25 = 3750   ~12 min (three categories, a few duels each)
//   friends       0.75 = 2250   ~3 min (one minute of typing)
//   toplist       per list:     speed list 0.5 = 1500 (~4 min),
//                               turn list 0.75 = 2250 (~10 min)
//                               so the four lists now = 7500 (~25 min)
//
// The quiz, guessing and quote games split their budget over their questions,
// so adding questions makes each one worth less, not the game worth more.
// Toplists get a budget per list, because each list is a long game of its own.
//
// To make everything bigger or smaller, change GAME_POINTS. To make one game
// worth more or less, change its weight below.

const GAME_POINTS = 3000;

const WEIGHTS = {
  quiz: 1,
  quotes: 1,
  guess: 1.5,
  challenge: 1.25, // split over its rounds (challenge.json)
  friends: 0.75,
  toplistSpeed: 0.5, // per list
  toplistTurns: 0.75, // per list
};

// Round to a number that is nice to read on the screen: 430, not 428.57.
function nice(n) {
  const step = n >= 200 ? 10 : 5;
  return Math.max(step, Math.round(n / step) * step);
}

// The whole budget of a game (or of one toplist).
function budget(name) {
  return GAME_POINTS * (WEIGHTS[name] ?? 1);
}

// The budget for one of `count` equal rounds (questions, quotes, ...) of a game.
function perRound(name, count) {
  return nice(budget(name) / Math.max(1, count));
}

module.exports = { GAME_POINTS, WEIGHTS, nice, budget, perRound };
