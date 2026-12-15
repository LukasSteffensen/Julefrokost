// Quote round: "fill in the blank". Quotes are read from quotes.json, where the
// missing word is marked with [square brackets].
// Phases it drives: 'quote-intro' (the rules) -> 'quote' -> 'quote-reveal' -> (next quote ...) -> 'scoreboard'

const fs = require('fs');
const path = require('path');
const { normalize, editDistance } = require('./text');

const QUOTES_FILE = path.join(__dirname, '..', 'quotes.json');
const QUOTE_TIME_MS = 40_000; // typing takes longer than tapping
const { perRound, nice } = require('./scoring');
// Each quote is worth an equal share of the game's budget (see scoring.js):
// most of it for the right word, a little extra for speed.
const SPEED_SHARE = 0.2;
const MAX_ANSWER_LENGTH = 40;

// Exact match, or one typo away when the word has 5+ letters.
function isCorrect(guess, accepted) {
  const g = normalize(guess);
  return accepted.some((word) => {
    const w = normalize(word);
    return g === w || (w.length >= 5 && editDistance(g, w) <= 1);
  });
}

function loadQuotes() {
  const raw = JSON.parse(fs.readFileSync(QUOTES_FILE, 'utf8'));
  const quotes = [];
  for (const entry of raw) {
    const match = typeof entry?.quote === 'string' && entry.quote.match(/\[([^\]]+)\]/);
    if (!match) continue; // no [blank] marked: skip it
    quotes.push({
      before: entry.quote.slice(0, match.index),
      after: entry.quote.slice(match.index + match[0].length),
      answer: match[1].trim(),
      accepted: [match[1], ...(Array.isArray(entry.alsoAccept) ? entry.alsoAccept : [])],
      by: typeof entry.by === 'string' ? entry.by : '',
    });
  }
  return quotes;
}

function createQuotes(game, sendState) {
  let quotes = [];
  let index = -1;
  let answers = new Map(); // playerId -> { text, ms }
  let results = new Map(); // playerId -> { correct, points }
  let revealData = null;
  let startedAt = 0;
  let timer = null;
  let basePoints = 0;
  let speedPoints = 0;

  const active = () => game.phase === 'quote' || game.phase === 'quote-reveal';
  const current = () => quotes[index];

  // Re-reads the file on every start, so you can edit quotes without restarting.
  function start() {
    quotes = loadQuotes();
    if (quotes.length === 0) throw new Error('Ingen citater med et [hul] fundet i quotes.json');
    const perQuote = perRound('quotes', quotes.length);
    speedPoints = nice(perQuote * SPEED_SHARE);
    basePoints = perQuote - speedPoints;
    index = -1;
    game.phase = 'quote-intro'; // the rules first; the host starts the first quote
    sendState();
  }

  function nextQuote() {
    clearTimeout(timer);
    index += 1;
    answers = new Map();
    results = new Map();
    revealData = null;
    if (index >= quotes.length) {
      game.phase = 'scoreboard';
    } else {
      game.phase = 'quote';
      startedAt = Date.now();
      timer = setTimeout(reveal, QUOTE_TIME_MS);
    }
    sendState();
  }

  function answer(playerId, text) {
    if (game.phase !== 'quote' || answers.has(playerId)) return;
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_ANSWER_LENGTH);
    if (!clean) return;
    answers.set(playerId, { text: clean, ms: Date.now() - startedAt });

    const connected = [...game.players.values()].filter((p) => p.connected);
    if (connected.every((p) => answers.has(p.id))) reveal();
    else sendState();
  }

  function reveal() {
    if (game.phase !== 'quote') return;
    clearTimeout(timer);
    const correctNames = [];
    const wrong = [];
    for (const [playerId, a] of answers) {
      const player = game.players.get(playerId);
      if (!player) continue;
      const correct = isCorrect(a.text, current().accepted);
      const speed = 1 - Math.min(a.ms, QUOTE_TIME_MS) / QUOTE_TIME_MS;
      const points = correct ? Math.round(basePoints + speedPoints * speed) : 0;
      player.score += points;
      results.set(playerId, { correct, points });
      if (correct) correctNames.push(player.name);
      else wrong.push({ name: player.name, text: a.text });
    }
    revealData = {
      answer: current().answer,
      correctNames,
      wrong,
      // One wrong answer gets the spotlight on the shared screen.
      featured: wrong.length ? Math.floor(Math.random() * wrong.length) : -1,
    };
    game.phase = 'quote-reveal';
    sendState();
  }

  function next() {
    if (game.phase === 'quote-intro') nextQuote();
    else if (game.phase === 'quote') reveal();
    else if (game.phase === 'quote-reveal') nextQuote();
  }

  function stop() {
    clearTimeout(timer);
  }

  // What everyone may see. The missing word is only included after the reveal.
  function publicState() {
    if (game.phase === 'quote-intro') {
      return {
        total: quotes.length,
        rules: { seconds: QUOTE_TIME_MS / 1000, basePoints, speedPoints },
      };
    }
    if (!active()) return null;
    const q = current();
    return {
      index,
      total: quotes.length,
      before: q.before,
      after: q.after,
      by: q.by,
      durationMs: QUOTE_TIME_MS,
      remainingMs: Math.max(0, QUOTE_TIME_MS - (Date.now() - startedAt)),
      answeredIds: [...answers.keys()],
      reveal: game.phase === 'quote-reveal' ? revealData : null,
    };
  }

  // What only this player may see.
  function playerState(playerId) {
    return {
      text: answers.get(playerId)?.text ?? null,
      result: results.get(playerId) ?? null,
    };
  }

  return { start, next, answer, stop, publicState, playerState };
}

module.exports = { createQuotes };
