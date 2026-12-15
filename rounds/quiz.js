// Quiz round: multiple-choice questions read from questions.json.
// Phases it drives: 'quiz-intro' (the rules) -> 'question' -> 'reveal' -> (next question ...) -> 'scoreboard'

const fs = require('fs');
const path = require('path');

const QUESTIONS_FILE = path.join(__dirname, '..', 'questions.json');
const QUESTION_TIME_MS = 20_000;
const { perRound, nice } = require('./scoring');
// Each question is worth an equal share of the game's budget (see scoring.js):
// half for a correct answer, half extra for speed, shrinking to 0 as the timer runs out.
const SPEED_SHARE = 0.5;

function loadQuestions() {
  const raw = JSON.parse(fs.readFileSync(QUESTIONS_FILE, 'utf8'));
  return raw.filter(
    (q) =>
      q &&
      typeof q.question === 'string' &&
      Array.isArray(q.options) &&
      q.options.length >= 2 &&
      q.options.length <= 4 &&
      Number.isInteger(q.answer) &&
      q.answer >= 0 &&
      q.answer < q.options.length
  );
}

function createQuiz(game, sendState) {
  let questions = [];
  let index = -1;
  let answers = new Map(); // playerId -> { choice, ms }
  let results = new Map(); // playerId -> { correct, points } for the revealed question
  let startedAt = 0;
  let timer = null;
  let basePoints = 0;
  let speedPoints = 0;

  const current = () => questions[index];

  // Re-reads the file on every start, so you can edit questions without restarting.
  function start() {
    questions = loadQuestions();
    if (questions.length === 0) throw new Error('Ingen gyldige spørgsmål fundet i questions.json');
    const perQuestion = perRound(questions.length);
    speedPoints = nice(perQuestion * SPEED_SHARE);
    basePoints = perQuestion - speedPoints;
    index = -1;
    game.phase = 'quiz-intro'; // the rules first; the host starts the first question
    sendState();
  }

  function nextQuestion() {
    clearTimeout(timer);
    index += 1;
    answers = new Map();
    results = new Map();
    if (index >= questions.length) {
      game.phase = 'scoreboard';
    } else {
      game.phase = 'question';
      startedAt = Date.now();
      timer = setTimeout(reveal, QUESTION_TIME_MS);
    }
    sendState();
  }

  function answer(playerId, choice) {
    if (game.phase !== 'question' || answers.has(playerId)) return;
    if (!Number.isInteger(choice) || choice < 0 || choice >= current().options.length) return;
    answers.set(playerId, { choice, ms: Date.now() - startedAt });

    const connected = [...game.players.values()].filter((p) => p.connected);
    if (connected.every((p) => answers.has(p.id))) reveal();
    else sendState();
  }

  function reveal() {
    if (game.phase !== 'question') return;
    clearTimeout(timer);
    for (const [playerId, a] of answers) {
      const player = game.players.get(playerId);
      if (!player) continue;
      const correct = a.choice === current().answer;
      const speed = 1 - Math.min(a.ms, QUESTION_TIME_MS) / QUESTION_TIME_MS;
      const points = correct ? Math.round(basePoints + speedPoints * speed) : 0;
      player.score += points;
      results.set(playerId, { correct, points });
    }
    game.phase = 'reveal';
    sendState();
  }

  // The host's "next" button: cut the timer short, or move on.
  function next() {
    if (game.phase === 'quiz-intro') nextQuestion();
    else if (game.phase === 'question') reveal();
    else if (game.phase === 'reveal') nextQuestion();
  }

  function stop() {
    clearTimeout(timer);
  }

  // What everyone may see. The correct answer is only included after the reveal.
  function publicState() {
    if (game.phase === 'quiz-intro') {
      return {
        total: questions.length,
        rules: { seconds: QUESTION_TIME_MS / 1000, basePoints, speedPoints },
      };
    }
    if (game.phase !== 'question' && game.phase !== 'reveal') return null;
    const q = current();
    const state = {
      index,
      total: questions.length,
      category: q.category || '',
      text: q.question,
      options: q.options,
      durationMs: QUESTION_TIME_MS,
      remainingMs: Math.max(0, QUESTION_TIME_MS - (Date.now() - startedAt)),
      answeredIds: [...answers.keys()],
    };
    if (game.phase === 'reveal') {
      state.answer = q.answer;
      state.counts = q.options.map((_, i) => [...answers.values()].filter((a) => a.choice === i).length);
    }
    return state;
  }

  // What only this player may see.
  function playerState(playerId) {
    return {
      choice: answers.get(playerId)?.choice ?? null,
      result: results.get(playerId) ?? null,
    };
  }

  return { start, next, answer, stop, publicState, playerState };
}

module.exports = { createQuiz };
