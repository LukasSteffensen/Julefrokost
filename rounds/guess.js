// Guessing round ("gætteleg"): an open question whose answer is a number.
// Everyone types a guess; the closer you are, the more points.
// Questions are read from guesses.json. An answer can be a number or a sum,
// e.g. "491540784 + 144593500" (see public/numbers.js for what is understood).
// Phases it drives: 'guess-intro' (the rules) -> 'guess' -> 'guess-reveal' -> (next question ...) -> 'scoreboard'

const fs = require('fs');
const path = require('path');
const { parseNumber, evaluate, formatNumber, formatExpression } = require('../public/numbers');

const GUESSES_FILE = path.join(__dirname, '..', 'guesses.json');
const GUESS_TIME_MS = 45_000; // big numbers take a moment to think about
const { perRound, nice } = require('./scoring');
// Each question is worth an equal share of the game's budget (see scoring.js):
const CLOSEST_SHARE = 0.3; // extra for whoever is closest (shared on a tie)
// and the rest for being close: all of it for an exact guess, shrinking to 0 at 10x too high or too low.
const MAX_GUESS_LENGTH = 30;
const MIDWAY_MIN_QUESTIONS = 4; // with this many questions or more, there is a peek at the standings halfway

function loadQuestions() {
  const raw = JSON.parse(fs.readFileSync(GUESSES_FILE, 'utf8'));
  const questions = [];
  for (const entry of raw) {
    if (!entry || typeof entry.question !== 'string' || !entry.question.trim()) continue;
    const answer = evaluate(entry.answer);
    if (!Number.isFinite(answer)) {
      console.error(`guesses.json: kan ikke læse svaret ${JSON.stringify(entry.answer)} – springer "${entry.question}" over`);
      continue;
    }
    const isSum = typeof entry.answer === 'string' && /\d\s*[-+*/×]\s*\d|[()]/.test(entry.answer);
    questions.push({
      question: entry.question.trim(),
      answer,
      // Shown under the answer on the reveal, e.g. "491.540.784 + 144.593.500".
      working: isSum ? formatExpression(entry.answer) : '',
      unit: typeof entry.unit === 'string' ? entry.unit.trim() : '',
      note: typeof entry.note === 'string' ? entry.note.trim() : '',
    });
  }
  return questions;
}

// How far off, as a factor: 0 when spot on, 1 when 10x too high or too low.
// Using the ratio means "off by 1 million" counts the same as "off by 10" would
// on an answer that is 100.000 times smaller.
function closeness(guess, answer) {
  if (guess === answer) return 0;
  if (guess <= 0 || answer <= 0) return Infinity; // a ratio makes no sense here
  return Math.abs(Math.log10(guess / answer));
}

function createGuess(game, sendState, showcase = (resume) => resume()) {
  let questions = [];
  let index = -1;
  let guesses = new Map(); // playerId -> { text, value }
  let results = new Map(); // playerId -> { points, rank, closest }
  let revealData = null;
  let startedAt = 0;
  let timer = null;
  let closePoints = 0;
  let closestPoints = 0;

  const active = () => game.phase === 'guess' || game.phase === 'guess-reveal';
  const current = () => questions[index];

  // Re-reads the file on every start, so you can edit questions without restarting.
  function start() {
    questions = loadQuestions();
    if (questions.length === 0) throw new Error('Ingen gyldige spørgsmål fundet i guesses.json');
    const perQuestion = perRound('guess', questions.length);
    closestPoints = nice(perQuestion * CLOSEST_SHARE);
    closePoints = perQuestion - closestPoints;
    index = -1;
    game.phase = 'guess-intro';
    sendState();
  }

  function nextQuestion() {
    clearTimeout(timer);
    index += 1;
    guesses = new Map();
    results = new Map();
    revealData = null;
    if (index >= questions.length) {
      game.phase = 'scoreboard';
    } else {
      game.phase = 'guess';
      startedAt = Date.now();
      timer = setTimeout(reveal, GUESS_TIME_MS);
    }
    sendState();
  }

  // Returns false if the guess can't be read as a number, so the phone can say so.
  function guess(playerId, text) {
    if (game.phase !== 'guess' || guesses.has(playerId)) return false;
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_GUESS_LENGTH);
    const value = parseNumber(clean);
    if (!Number.isFinite(value)) return false;
    guesses.set(playerId, { text: clean, value });

    const connected = [...game.players.values()].filter((p) => p.connected);
    if (connected.every((p) => guesses.has(p.id))) reveal();
    else sendState();
    return true;
  }

  function reveal() {
    if (game.phase !== 'guess') return;
    clearTimeout(timer);
    const { answer } = current();

    const rows = [];
    for (const [playerId, g] of guesses) {
      const player = game.players.get(playerId);
      if (!player) continue;
      rows.push({ player, value: g.value, off: Math.abs(g.value - answer), factor: closeness(g.value, answer) });
    }
    // Closest by ratio, like the points and the chart; the plain distance only
    // decides when the ratio can't (an answer of 0 or less).
    const compare = (a, b) => (a.factor === b.factor ? a.off - b.off : a.factor - b.factor);
    rows.sort(compare);

    const best = rows[0];
    const winners = rows.filter((r) => compare(r, best) === 0).length;
    let rank = 0;
    rows.forEach((row, i) => {
      if (i === 0 || compare(row, rows[i - 1]) !== 0) rank = i + 1; // ties share a place
      const closest = compare(row, best) === 0;
      const points =
        Math.round(closePoints * Math.max(0, 1 - row.factor)) + (closest ? Math.round(closestPoints / winners) : 0);
      row.player.score += points;
      row.rank = rank;
      row.points = points;
      row.closest = closest;
      results.set(row.player.id, { points, rank, closest, of: rows.length });
    });

    revealData = {
      answer,
      answerText: formatNumber(answer),
      working: current().working,
      note: current().note,
      guesses: rows.map((r) => ({
        name: r.player.name,
        value: r.value,
        valueText: formatNumber(r.value),
        // How far off in percent, signed: +12 means 12 % too high.
        percent: answer !== 0 ? Math.round(((r.value - answer) / Math.abs(answer)) * 100) : null,
        rank: r.rank,
        points: r.points,
        closest: r.closest,
      })),
    };
    game.phase = 'guess-reveal';
    sendState();
  }

  function next() {
    if (game.phase === 'guess-intro') nextQuestion();
    else if (game.phase === 'guess') reveal();
    else if (game.phase === 'guess-reveal') {
      if (isMidway()) showcase(nextQuestion, `Halvvejs · ${index + 1} af ${questions.length} spørgsmål`);
      else nextQuestion();
    }
  }

  // Right after the question that ends the first half (4 of 7, 5 of 10).
  function isMidway() {
    return questions.length >= MIDWAY_MIN_QUESTIONS && index === Math.ceil(questions.length / 2) - 1;
  }

  function stop() {
    clearTimeout(timer);
  }

  // What everyone may see. The answer and the guesses only after the reveal.
  function publicState() {
    if (game.phase === 'guess-intro') {
      return {
        total: questions.length,
        rules: { seconds: GUESS_TIME_MS / 1000, closePoints, closestPoints },
      };
    }
    if (!active()) return null;
    const q = current();
    return {
      index,
      total: questions.length,
      question: q.question,
      unit: q.unit,
      durationMs: GUESS_TIME_MS,
      remainingMs: Math.max(0, GUESS_TIME_MS - (Date.now() - startedAt)),
      answeredIds: [...guesses.keys()],
      showcaseNext: isMidway(), // the next press (after the reveal) shows a peek at the standings
      reveal: game.phase === 'guess-reveal' ? revealData : null,
    };
  }

  // What only this player may see.
  function playerState(playerId) {
    const g = guesses.get(playerId);
    return {
      guess: g ? { text: g.text, valueText: formatNumber(g.value) } : null,
      result: results.get(playerId) ?? null,
    };
  }

  return { start, next, guess, stop, publicState, playerState };
}

module.exports = { createGuess, closeness };
