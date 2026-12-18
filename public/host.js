// Shared screen (TV / laptop).
const socket = io();
keepConnected(socket); // reconnect right away after a network change (reconnect.js)
const $ = (id) => document.getElementById(id);
const LETTERS = ['A', 'B', 'C', 'D'];

let deadline = 0; // local clock time when the current question runs out
let durationMs = 1;

// Sent only once this screen has logged in, and again when the code changes.
socket.on('join-info', ({ url, qr, code, open }) => {
  $('qr').src = qr;
  $('join-url').textContent = url.replace(/^https?:\/\//, '');
  $('join-code').textContent = code;
  $('join-closed').hidden = open;
});

// localStorage can be unavailable (private mode), so never let it throw.
function storeFor(key) {
  return {
    get() { try { return localStorage.getItem(key); } catch { return null; } },
    set(v) { try { localStorage.setItem(key, v); } catch {} },
    clear() { try { localStorage.removeItem(key); } catch {} },
  };
}

// Showing the game on this screen needs the admin PIN, because it shows the
// guest code. It is remembered here, so the TV only asks once.
const screenStore = storeFor('julefrokost.screenPin');

function showGame(pin, quiet) {
  socket.emit('host:join', pin, (res) => {
    document.body.classList.toggle('locked', !res.ok);
    if (res.ok) {
      screenStore.set(pin);
      $('gate-error').hidden = true;
      return;
    }
    screenStore.clear();
    if (quiet) return;
    $('gate-error').textContent =
      res.reason === 'paused' ? 'For mange forkerte forsøg. Vent et minut.' : 'Forkert PIN. Prøv igen.';
    $('gate-error').hidden = false;
  });
}

$('gate').addEventListener('submit', (e) => {
  e.preventDefault();
  const pin = $('gate-pin').value.trim();
  if (pin) showGame(pin, false);
});

// The TV only shows the game; the game master runs it from /admin on their phone.
// Unlocking this screen with the admin PIN shows the controls here too.
const pinStore = storeFor('julefrokost.adminPin');
let isAdmin = false;

function unlock(pin, quiet) {
  socket.emit('admin:login', pin, (res) => {
    isAdmin = res.ok;
    document.body.classList.toggle('is-admin', isAdmin);
    if (res.ok) {
      pinStore.set(pin);
      document.body.classList.remove('locked');
    } else {
      pinStore.clear();
      if (!quiet) alert(res.reason === 'paused' ? 'For mange forkerte forsøg. Vent et minut.' : 'Forkert PIN');
    }
  });
}

socket.on('connect', () => {
  const adminPin = pinStore.get();
  const screenPin = screenStore.get();
  if (adminPin) unlock(adminPin, true); // controlling includes watching
  else if (screenPin) showGame(screenPin, true);
});

$('unlock').addEventListener('click', () => {
  const pin = prompt("Admin-PIN (står i vinduet på pc'en og i admin-pin.txt):");
  if (pin && pin.trim()) unlock(pin.trim(), false);
});

// Avatars: find a player's icon and colour by id, or by name where a round only sends names.
let currentPlayers = [];
function playerFor(idOrName) {
  return currentPlayers.find((p) => p.id === idOrName) ?? currentPlayers.find((p) => p.name === idOrName) ?? null;
}
function avatarOf(idOrName, className = 'avatar-sm') {
  return Avatars.badge(playerFor(idOrName), className);
}

// Each screen slides in when it appears.
let shownScreen = '';
function screenChanged(state) {
  const screen = [...document.querySelectorAll('body > main')].find((m) => !m.hidden);
  if (!screen || screen.id === shownScreen) return;
  shownScreen = screen.id;
  FX.replay(screen, 'screen-in');
}

socket.on('state', (state) => {
  currentPlayers = state.players;
  const inQuiz = state.phase === 'question' || state.phase === 'reveal';
  $('lobby-view').hidden = state.phase !== 'lobby';
  const inQuote = state.phase === 'quote' || state.phase === 'quote-reveal';
  $('quiz-view').hidden = !inQuiz;
  const inIntro = INTRO_PHASES.includes(state.phase);
  $('intro-view').hidden = !inIntro;
  const inFinale = state.phase === 'finale';
  $('finale-view').hidden = !inFinale;
  const inChallenge = state.phase.startsWith('challenge-') && !inIntro;
  $('quote-view').hidden = !inQuote;
  $('challenge-view').hidden = !inChallenge;
  const inToplist = state.phase.startsWith('toplist');
  $('toplist-view').hidden = !inToplist;
  const inGuess = state.phase === 'guess' || state.phase === 'guess-reveal';
  $('guess-view').hidden = !inGuess;
  const inFriends = state.phase.startsWith('friends-');
  $('friends-view').hidden = !inFriends;
  const inStandings = state.phase === 'scoreboard' || state.phase === 'showcase';
  $('scoreboard-view').hidden = !inStandings;

  if (state.phase === 'lobby') renderLobby(state);
  else if (inIntro) renderRoundIntro(state);
  else if (inFinale) renderFinale(state);
  else if (inQuiz) renderQuiz(state);
  else if (inQuote) renderQuote(state);
  else if (inGuess) renderGuess(state);
  else if (inChallenge) renderChallenge(state);
  else if (inToplist) renderToplist(state);
  else if (inFriends) renderFriends(state);
  else if (inStandings) renderScoreboard(state);
  if (!inFriends) stopArena();
  if (!inFinale) { finaleKey = ''; $('fi-rest').dataset.key = ''; stopConfetti(); }
  if (!inIntro) introKey = '';
  screenChanged(state);
  document.body.dataset.phase = state.phase;
  music.update(state); // music.js: picks the music that fits this screen
});

// The button that ends a round: the standings only show if the game master chose so.
function endLabel(state) {
  return state.settings?.showStandings ? 'Vis stillingen' : 'Afslut runden';
}

// The button before a showcase: a peek at the standings in the middle of a long game.
function showcaseLabel(state) {
  return state.settings?.showStandings ? 'Vis stillingen' : 'Kig på stillingen 👀';
}

// ---------- Lobby ----------

const seenInLobby = new Set(); // new players get a big entrance

function renderLobby(state) {
  const n = state.players.length;
  $('count').textContent = n === 0 ? 'Venter på spillere…' : `${n} ${n === 1 ? 'spiller' : 'spillere'} er med`;

  $('players').replaceChildren(
    ...state.players.map((p) => {
      const li = document.createElement('li');
      li.className = 'player' + (p.connected ? '' : ' offline');
      li.dataset.id = p.id;

      li.style.setProperty('--avatar', Avatars.hex(p.color));
      if (!seenInLobby.has(p.id)) {
        seenInLobby.add(p.id);
        li.classList.add('arrive');
      }

      const name = document.createElement('span');
      // textContent: never treated as HTML. Scores only if the standings aren't secret.
      name.textContent = p.score && state.settings?.showStandings ? `${p.name} · ${p.score}` : p.name;
      li.append(Avatars.badge(p, 'avatar-md'));

      const kick = document.createElement('button');
      kick.type = 'button';
      kick.className = 'admin-only';
      kick.textContent = '✕';
      kick.title = `Fjern ${p.name}`;
      kick.addEventListener('click', () => socket.emit('host:kick', p.id));

      li.append(name, kick);
      return li;
    })
  );
}

socket.on('buzz', (playerId) => {
  const li = $('players').querySelector(`[data-id="${CSS.escape(playerId)}"]`);
  if (!li) return;
  li.classList.remove('buzz');
  void li.offsetWidth; // restart the animation
  li.classList.add('buzz');
  FX.burst(li, { count: 16, spread: 0.5, colors: [Avatars.hex(playerFor(playerId)?.color), '#e9b94a', '#ffffff'] });
  setTimeout(() => li.classList.remove('buzz'), 600);
});

function startRound(name) {
  $('host-error').hidden = true;
  socket.emit('host:start-round', name, (res) => {
    if (res && !res.ok) {
      $('host-error').textContent = res.reason;
      $('host-error').hidden = false;
    }
  });
}

$('start-quiz').addEventListener('click', () => startRound('quiz'));
$('start-quotes').addEventListener('click', () => startRound('quotes'));
$('start-challenge').addEventListener('click', () => startRound('challenge'));
$('start-toplist').addEventListener('click', () => startRound('toplist'));
$('start-friends').addEventListener('click', () => startRound('friends'));
$('start-guess').addEventListener('click', () => startRound('guess'));
$('start-finale').addEventListener('click', () => startRound('finale'));

$('reset-scores').addEventListener('click', () => socket.emit('host:reset-scores'));

// ---------- Quiz ----------

function renderQuiz(state) {
  const q = state.quiz;
  const revealed = state.phase === 'reveal';
  const isLast = q.index === q.total - 1;

  $('q-meta').textContent = [q.category, `Spørgsmål ${q.index + 1} af ${q.total}`].filter(Boolean).join(' · ');
  $('q-text').textContent = q.text;

  const optionsKey = `${q.index}/${revealed}`;
  const fresh = $('q-options').dataset.key !== optionsKey;
  $('q-options').dataset.key = optionsKey;
  $('q-options').classList.toggle('dealt', fresh && !revealed);
  $('q-options').replaceChildren(
    ...q.options.map((text, i) => {
      const li = document.createElement('li');
      li.className = `option opt-${i}`;
      li.style.setProperty('--i', i);
      if (revealed) li.classList.add(i === q.answer ? 'correct' : 'wrong');

      const letter = document.createElement('span');
      letter.className = 'letter';
      letter.textContent = LETTERS[i];

      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = text;

      li.append(letter, label);
      if (revealed) {
        const count = document.createElement('span');
        count.className = 'count';
        count.textContent = q.counts[i];
        li.append(count);
      }
      return li;
    })
  );

  if (fresh && revealed) {
    setTimeout(() => FX.burst($('q-options').children[q.answer], { count: 60, spread: 1.4 }), 250);
  }
  if (fresh && !revealed) FX.replay($('q-text'), 'question-in');

  const connected = state.players.filter((p) => p.connected).length;
  $('q-status').textContent = revealed
    ? `${q.counts[q.answer]} svarede rigtigt`
    : `${q.answeredIds.length} af ${connected} har svaret`;
  $('next').textContent = !revealed ? 'Afslør nu' : isLast ? endLabel(state) : q.showcaseNext ? showcaseLabel(state) : 'Næste spørgsmål';

  durationMs = q.durationMs;
  deadline = revealed ? 0 : performance.now() + q.remainingMs;
}

const timerBars = document.querySelectorAll('.timer-bar');
function tickTimer() {
  const left = Math.max(0, deadline - performance.now());
  const urgent = deadline > 0 && left > 0 && left < 5000;
  for (const bar of timerBars) {
    bar.style.width = `${(left / durationMs) * 100}%`;
    bar.parentElement.classList.toggle('urgent', urgent);
  }
  requestAnimationFrame(tickTimer);
}
tickTimer();

$('next').addEventListener('click', () => socket.emit('host:next'));
$('qt-next').addEventListener('click', () => socket.emit('host:next'));

// ---------- Quote: fill in the blank ----------

function renderQuote(state) {
  const q = state.quote;
  const reveal = q.reveal;
  const isLast = q.index === q.total - 1;

  $('qt-meta').textContent = `Citat ${q.index + 1} af ${q.total}`;

  // The blank has a fixed width so it doesn't give away the word's length.
  const blank = document.createElement('span');
  blank.className = reveal ? 'blank filled' : 'blank';
  blank.textContent = reveal ? reveal.answer : '';
  $('qt-text').replaceChildren('“', q.before, blank, q.after, '”');
  $('qt-by').textContent = q.by ? `— ${q.by}` : '';

  $('qt-reveal').hidden = !reveal;
  if (reveal) {
    showFeatured(reveal.wrong[reveal.featured]);

    // Every wrong guess is listed; click one to put it in the spotlight instead.
    $('qt-wrong').replaceChildren(
      ...reveal.wrong.map((guess) => {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        const name = document.createElement('b');
        name.textContent = guess.name;
        btn.append(avatarOf(guess.name), name, ` ${guess.text}`);
        btn.addEventListener('click', () => showFeatured(guess));
        li.append(btn);
        return li;
      })
    );

    $('qt-wrong').hidden = reveal.wrong.length < 2; // a single guess is already in the spotlight

    $('qt-correct').textContent = reveal.correctNames.length
      ? `Svarede rigtigt: ${reveal.correctNames.join(', ')}`
      : 'Ingen svarede rigtigt!';
  }

  const connected = state.players.filter((p) => p.connected).length;
  $('qt-status').textContent = reveal ? '' : `${q.answeredIds.length} af ${connected} har svaret`;
  $('qt-next').textContent = !reveal ? 'Afslør nu' : isLast ? endLabel(state) : 'Næste citat';

  durationMs = q.durationMs;
  deadline = reveal ? 0 : performance.now() + q.remainingMs;
}

function showFeatured(guess) {
  $('qt-featured').hidden = !guess;
  if (!guess) return;
  $('qt-featured-name').textContent = guess.name;
  $('qt-featured-text').textContent = `“${guess.text}”`;
}

// ---------- Guessing: closest number wins ----------

let guessCountKey = ''; // the answer counts up once per question, not on every update

function renderGuess(state) {
  const g = state.guess;
  const r = g.reveal;
  const isLast = g.index === g.total - 1;
  const unit = g.unit ? ` ${g.unit}` : '';

  $('gu-meta').textContent = `Gætteleg · Spørgsmål ${g.index + 1} af ${g.total}`;
  $('gu-text').textContent = g.question;
  $('gu-reveal').hidden = !r;
  $('guess-view').classList.toggle('revealed', Boolean(r));

  if (r) {
    const key = `${g.index}/${r.answer}`;
    if (guessCountKey !== key) {
      guessCountKey = key;
      // The guesses come in one at a time; the answer (and the points) last.
      const answerAt = Numbers.revealAnswerDelayMs(r.guesses.length);
      $('guess-view').style.setProperty('--answer-delay', `${answerAt / 1000}s`);
      $('gu-answer').textContent = '\u00a0'; // keeps its height, so the chart doesn't jump
      setTimeout(() => {
        if (guessCountKey === key) countUp($('gu-answer'), r.answer, unit);
      }, answerAt);
      drawGuessChart(r);
    }
    $('gu-working').textContent = r.working ? `(${r.working})` : '';
    $('gu-chart').hidden = r.guesses.length === 0;
    $('gu-note').textContent = r.note;
    $('gu-list').replaceChildren(
      ...r.guesses.map((guess) => {
        const li = document.createElement('li');
        if (!guess.closest) li.classList.add('not-closest');
        li.append(avatarOf(guess.name), el('b', '', guess.name), el('span', 'score', `+${guess.points}`));
        return li;
      })
    );
    if (r.guesses.length === 0) $('gu-list').replaceChildren(el('li', 'not-closest', 'Ingen nåede at gætte!'));
  } else {
    guessCountKey = '';
  }

  const connected = state.players.filter((p) => p.connected).length;
  $('gu-status').textContent = r ? '' : `${g.answeredIds.length} af ${connected} har gættet`;
  $('gu-next').textContent = !r ? 'Afslør nu' : isLast ? endLabel(state) : g.showcaseNext ? showcaseLabel(state) : 'Næste spørgsmål';

  durationMs = g.durationMs;
  deadline = r ? 0 : performance.now() + g.remainingMs;
}

// ---- The chart: the right answer in the middle, every guess placed by how far off it is ----
// The scale is by ratio (log), like the points: twice too high is as far right
// as half is to the left. Guesses further off than MAX_FACTOR sit at the edge.
const MAX_FACTOR = 20;
const TICK_FACTORS = [1.05, 1.1, 1.25, 1.5, 2, 3, 5, 10, 20];

function shortNumber(n) {
  const abs = Math.abs(n);
  const short = (v, word) => `${Numbers.formatNumber(Number(v.toPrecision(3)))} ${word}`;
  if (abs >= 1e9) return short(n / 1e9, 'mia');
  if (abs >= 1e6) return short(n / 1e6, 'mio');
  return Numbers.formatNumber(abs >= 100 ? Math.round(n) : Number(n.toPrecision(3)));
}

function drawGuessChart(r) {
  const chart = $('gu-chart');
  chart.querySelectorAll('.chart-dynamic').forEach((n) => n.remove());
  const answer = r.answer;
  const useRatio = answer > 0;

  // Where on the line each guess goes, from -1 (far left) to 1 (far right).
  const offsets = r.guesses.map((g) => {
    if (!useRatio) return g.value - answer;
    return g.value > 0 ? Math.log10(g.value / answer) : -Infinity;
  });
  const finite = offsets.filter(Number.isFinite).map(Math.abs);
  const cap = useRatio ? Math.log10(MAX_FACTOR) : Infinity;
  const widest = Math.max(useRatio ? Math.log10(1.05) : 1, ...finite.map((o) => Math.min(o, cap)));
  const range = widest * 1.12; // a little room at the edges
  const toX = (o) => 50 + 50 * Math.max(-1, Math.min(1, o / range)) * 0.94;

  // Tick marks at round factors, so the scale can be read.
  if (useRatio) {
    const ticks = TICK_FACTORS.filter((f) => Math.log10(f) <= range * 0.98);
    for (const f of ticks.slice(-3)) {
      for (const dir of [-1, 1]) {
        const pct = dir > 0 ? (f - 1) * 100 : (1 - 1 / f) * 100;
        const tick = el('span', 'chart-tick chart-dynamic', `${dir > 0 ? '+' : '−'}${Math.round(pct)} %`);
        tick.style.left = `${toX(dir * Math.log10(f))}%`;
        chart.append(tick);
      }
    }
  }

  const line = el('div', 'chart-answer chart-dynamic');
  line.append(el('span', 'chart-answer-label', shortNumber(answer)));
  chart.append(line);

  // Names sit in lanes above the line, so labels close to each other don't overlap.
  const placed = r.guesses
    .map((g, i) => ({ g, x: toX(offsets[i]), edge: Math.abs(offsets[i]) / range > 1 }))
    .sort((a, b) => a.x - b.x);
  const laneEnds = [];
  const GAP = 11; // % of the width one label needs
  for (const p of placed) {
    let lane = laneEnds.findIndex((end) => p.x - end >= GAP);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = p.x;
    p.lane = lane;
  }
  chart.style.setProperty('--lanes', Math.max(1, laneEnds.length));

  // Furthest guess first, closest last, so the suspense builds.
  const order = [...placed].sort((a, b) => Math.abs(b.x - 50) - Math.abs(a.x - 50) || a.g.rank - b.g.rank);
  placed.forEach((p) => {
    const marker = el('div', `chart-guess chart-dynamic${p.g.closest ? ' closest' : ''}`);
    marker.style.setProperty('--lane', p.lane);
    marker.style.setProperty('--delay', `${Numbers.revealGuessDelayMs(order.indexOf(p)) / 1000}s`);
    const label = el('div', 'chart-label');
    const who = el('b', '');
    who.append(avatarOf(p.g.name, 'avatar-xs'), ` ${p.g.name}`);
    label.append(who, el('span', '', `${p.edge ? (p.x < 50 ? '◀ ' : '') : ''}${shortNumber(p.g.value)}${p.edge && p.x > 50 ? ' ▶' : ''}`));
    marker.append(label, el('span', 'chart-stem'), el('span', 'chart-dot'));
    marker.style.left = `${p.x}%`;
    chart.append(marker);
  });
}

// The answer rolls up to its value, for a bit of drama.
function countUp(node, target, unit) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ms = reduced ? 0 : 1600;
  const start = performance.now();
  const decimals = Number.isInteger(target);
  function frame(now) {
    const t = ms ? Math.min(1, (now - start) / ms) : 1;
    const eased = 1 - Math.pow(1 - t, 3);
    const value = t === 1 ? target : decimals ? Math.round(target * eased) : target * eased;
    node.textContent = Numbers.formatNumber(value) + unit;
    if (t < 1 && node.isConnected) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

$('gu-next').addEventListener('click', () => socket.emit('host:next'));

// ---------- Challenge: category duels ----------

function renderChallenge(state) {
  const c = state.challenge;
  const r = c.result;
  const writing = state.phase === 'challenge-write';
  const voting = state.phase === 'challenge-vote';
  const isLast = c.duelIndex === c.totalDuels - 1;
  const connected = state.players.filter((p) => p.connected).length;

  $('ch-hint').hidden = !writing;
  $('ch-duel').hidden = writing;

  if (writing) {
    $('ch-meta').textContent = c.totalRounds > 1 ? `Dyst · runde ${c.round} af ${c.totalRounds}` : 'Dyst';
    $('ch-headline').textContent = `Kategori: ${c.category}`;
    $('ch-hint').textContent = 'Skriv din favorit på telefonen. Svarene dyster mod hinanden!';
    $('ch-status').textContent = `${c.answeredIds.length} af ${connected} har svaret`;
    $('ch-next').textContent = 'Luk for svar';
  } else {
    $('ch-meta').textContent = `${c.category} · Duel ${c.duelIndex + 1} af ${c.totalDuels}` + (c.totalRounds > 1 ? ` · runde ${c.round} af ${c.totalRounds}` : '');
    $('ch-a-text').textContent = c.a;
    $('ch-b-text').textContent = c.b;

    if (voting) {
      $('ch-headline').textContent = 'Hvad er din favorit? Stem nu!';
    } else if (r.a.votes === r.b.votes) {
      $('ch-headline').textContent = 'Uafgjort!';
    } else {
      $('ch-headline').textContent = `${r.a.votes > r.b.votes ? c.a : c.b} vinder!`;
    }

    // After the vote: reveal who wrote each answer, who voted for it, and dim the loser.
    for (const side of ['a', 'b']) {
      const mine = r?.[side];
      const other = r?.[side === 'a' ? 'b' : 'a'];
      const by = !mine ? '' : c.house === side ? 'Husets bud 🏠' : `af ${mine.authors.join(' & ') || 'en, der er gået'}`;
      $(`ch-${side}-label`).textContent = mine && c.repeat === side ? `${by} · ekstra duel uden point` : by;
      $(`ch-${side}-votes`).textContent = mine ? voteLine(mine, c.repeat === side || c.house === side) : '';
      $(`ch-${side}`).className =
        'duel-card' + (!r || mine.votes === other.votes ? '' : mine.votes > other.votes ? ' winner' : ' loser');
    }

    // Each duel: the cards fly in from the sides; the winner gets confetti.
    const duelKey = `${c.category}/${c.duelIndex}/${r ? 'result' : 'vote'}`;
    if ($('ch-duel').dataset.key !== duelKey) {
      $('ch-duel').dataset.key = duelKey;
      if (!r) FX.replay($('ch-duel'), 'duel-in');
      const winner = r && r.a.votes !== r.b.votes ? $(r.a.votes > r.b.votes ? 'ch-a' : 'ch-b') : null;
      if (winner) setTimeout(() => FX.burst(winner, { count: 70, spread: 1.4 }), 200);
    }

    $('ch-status').textContent = voting
      ? `${c.votedIds.length} af ${c.voterCount} har stemt · hver stemme giver ${c.pointsPerVote} point` +
        (c.repeat ? ` · ekstra duel: “${c[c.repeat]}” er med igen og spiller ikke om point` : '') +
        (c.extra ? ' · ekstra duel: det ene svar er husets bud' : '')
      : '';
    const lastRound = c.round === c.totalRounds;
    $('ch-next').textContent = voting ? 'Luk afstemningen' : !isLast ? 'Næste duel' : lastRound ? endLabel(state) : showcaseLabel(state);
  }

  durationMs = c.durationMs || 1;
  deadline = r ? 0 : performance.now() + c.remainingMs;
}

function voteLine(side, noPoints = false) {
  if (side.voters.length === 0) return '0 stemmer';
  const count = noPoints ? `${side.votes} ${side.votes === 1 ? 'stemme' : 'stemmer'}` : `+${side.points}`;
  return `${count} · ${side.voters.join(', ')}`;
}

$('ch-next').addEventListener('click', () => socket.emit('host:next'));

// ---------- Top list: guess the entries ----------

let tlBoardKey = ''; // which list the rows on screen belong to
let tlScrollKey = ''; // when the list changes, it jumps back to the start
let tlLatest = null; // the entry the list last scrolled to
let tlHeadline = '';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderToplist(state) {
  const t = state.toplist;
  const intro = state.phase === 'toplist-intro';
  const teamScreen = state.phase === 'toplist-teams';
  const isLast = t.index === t.total - 1;

  $('tl-intro').hidden = !intro;
  $('tl-teams').hidden = !teamScreen;
  $('tl-play').hidden = intro || teamScreen;

  if (intro) renderToplistIntro(t);
  else if (teamScreen) renderToplistTeams(t);
  else renderToplistPlay(state);

  const r = t.result;
  $('tl-next').textContent = intro
    ? t.mode === 'speed' ? 'Start uret' : 'Fortsæt'
    : teamScreen ? 'Start spillet'
    : t.revealed ? (isLast ? endLabel(state) : t.showcaseNext ? showcaseLabel(state) : 'Næste kategori')
    : t.mode === 'speed' ? 'Afslør resten' : r ? 'Næste tur' : 'Spring turen over';
}

// The rules, one step at a time, so nobody has to read them off a busy screen later.
function renderToplistIntro(t) {
  const n = t.entryCount;
  const { rules } = t;
  const alone = t.mode === 'turns';
  let kicker = '';
  let steps = [];
  if (t.mode === 'speed') {
    kicker = 'Hurtigrunde · alle mod alle';
    steps = [
      ['⏱️', `${rules.speedSeconds / 60} minutter på uret`, `En liste med ${n} svar er skjult på skærmen. Find så mange af dem, som du kan.`],
      ['📱', 'Skriv dine gæt på telefonen', 'Så mange du vil. Et forkert gæt koster ingenting.'],
      ['⚡', 'Den første, der skriver det, får det', 'Hvert svar kan kun tages én gang, så vær hurtig.'],
      ['⭐', 'Toppen giver mest', 'Jo højere oppe på listen et svar ligger, jo flere point giver det. Nr. 1 giver flest.'],
    ];
  } else {
    kicker = alone ? 'Turrunde · alle mod alle' : `Holdrunde · hold på ${rules.teamSize}`;
    const who = alone ? 'Hver spiller' : 'Hvert hold';
    steps = [
      ['📜', `En liste med ${n} svar er skjult på skærmen`, alone ? 'I skiftes til at gætte, hvad der står på den. Den med færrest point starter.' : 'Holdene skiftes til at gætte, hvad der står på den. Snak sammen, og lad så én af jer skrive svaret.'],
      ['🔝', 'Gå efter TOPPEN', `${who} får ${rules.guessesPerSide} gæt. Jo tættere på nr. 1, jo flere point (op til ${rules.maxPoints}).`],
      ['✍️', 'Stavning er ligegyldig', 'Tæt på er godt nok. Stavefejl tæller, og ved lange titler er starten nok.'],
      ['❌', 'Ikke på listen? Ingen point', `I har ${rules.turnSeconds} sekunder pr. gæt. Svar, der allerede er på tavlen, kan ikke bruges igen.`],
    ];
  }
  $('tl-intro-kicker').textContent = `Kategori ${t.index + 1} af ${t.total} · ${kicker}`;
  $('tl-intro-title').textContent = t.title;
  $('tl-intro-sub').textContent = t.prompt;

  const key = `intro/${t.index}`;
  if (tlBoardKey === key) return; // already on screen: don't restart the animation
  tlBoardKey = key;
  $('tl-rules').replaceChildren(
    ...steps.map(([icon, head, body], i) => {
      const li = el('li', 'rule');
      li.style.setProperty('--i', i);
      const text = el('div');
      text.append(el('h2', '', head), el('p', 'muted', body));
      li.append(el('span', 'rule-icon', icon), text);
      return li;
    })
  );
}

function renderToplistTeams(t) {
  const key = `teams/${t.index}`;
  if (tlBoardKey === key) return;
  tlBoardKey = key;
  $('tl-team-cards').replaceChildren(
    ...t.sides.map((side, i) => {
      const li = el('li', `team-card team-${i % 6}`);
      li.style.setProperty('--i', i);
      const members = el('ul');
      members.append(...side.members.map((name) => {
        const m = el('li', 'member');
        m.append(avatarOf(name), el('span', '', name));
        return m;
      }));
      li.append(el('h2', '', side.label), members);
      return li;
    })
  );
}

function renderToplistPlay(state) {
  const t = state.toplist;
  const r = t.result;
  const speed = t.mode === 'speed';
  const running = !t.revealed && !r;

  $('tl-meta').textContent = `Kategori ${t.index + 1} af ${t.total} · ${t.title}`;

  let goal = '';
  let goalClass = 'goal';
  if (t.revealed) goal = 'Hele listen';
  else if (speed) goal = 'Hurtigrunde';
  else {
    goal = '🔝 Gå efter TOPPEN';
    goalClass += ' top';
  }
  $('tl-goal').textContent = goal;
  $('tl-goal').className = goalClass;

  let headline = '';
  let detail = '';
  if (t.revealed) {
    headline = 'Her er hele listen';
    detail = `${t.found} af ${t.slots.length} fundet`;
  } else if (speed) {
    headline = 'Skriv så mange du kan på telefonen!';
    detail = t.prompt;
  } else if (!r) {
    headline = `${t.turnBy}, det er ${t.mode === 'teams' ? 'jeres' : 'din'} tur`;
    detail = `Nævn noget, ${t.mode === 'teams' ? 'I' : 'du'} tror ligger tæt på nr. 1`;
  } else if (r.timedOut) {
    headline = `${r.by} løb tør for tid`;
  } else if (r.rank === null) {
    headline = `“${r.text}” er ikke på listen`;
    detail = `Ingen point til ${r.by}`;
  } else {
    headline = `${r.text} er nr. ${r.rank}`;
    detail = `+${r.points} til ${r.by}` + (spelledDifferently(r) ? ` · “${r.guess}” tæller` : '');
  }
  $('tl-title').textContent = headline;
  $('tl-result').textContent = detail;
  $('tl-result').className = 'tl-result' + (r ? (r.points ? ' hit' : ' miss') : '');
  if (headline !== tlHeadline) {
    tlHeadline = headline;
    restartAnimation($('tl-title'), r && !r.points ? 'shake' : 'swap');
  }

  // Who takes the turns, with whom, and how they are doing on this list.
  // A speed list has no turns: show who has found the most so far instead.
  const sides = speed ? speedLeaders(t) : t.sides;
  $('tl-sides').hidden = sides.length === 0;
  $('tl-sides').replaceChildren(
    ...sides.map((side, i) => {
      const li = el('li', `side team-${i % 6}` + (side.active ? ' active' : ''));
      const head = el('div', 'side-head');
      head.append(el('b', '', side.label), el('span', 'side-points', side.points));
      li.append(head);
      if (t.mode === 'teams') li.append(el('p', '', side.members.join(' · ')));
      if (speed) li.classList.add('leader');
      if (side.active) li.append(el('span', 'side-turn', r ? 'har lige gættet' : 'gætter nu'));
      return li;
    })
  );

  $('tl-status').textContent = t.revealed
    ? 'Rul i listen for at se, hvad der manglede'
    : speed
      ? `${t.found} af ${t.slots.length} fundet · den første, der skriver det, får det`
      : `Tur ${t.turnNumber} af ${t.turnCount}`;

  renderToplistBoard(t);

  durationMs = t.durationMs;
  deadline = running ? performance.now() + t.remainingMs : 0;
}

// A close guess counts; show what was typed when it isn't quite the title.
function spelledDifferently(r) {
  const plain = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  return !!r.guess && plain(r.guess) !== plain(r.text);
}

function speedLeaders(t) {
  const found = new Map();
  for (const slot of t.slots) if (slot.by) found.set(slot.by, (found.get(slot.by) ?? 0) + 1);
  return [...found]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, count]) => ({ label, points: `${count} fundet`, members: [], active: false }));
}

// One long scrollable list. Rows are made once per list and then updated in place,
// so the scroll position survives and a row can animate when it is found.
function renderToplistBoard(t) {
  const board = $('tl-board');
  const key = `board/${t.index}/${t.slots.length}`;
  if (tlBoardKey !== key) {
    tlBoardKey = key;
    tlScrollKey = '';
    tlLatest = null;
    board.replaceChildren(
      ...t.slots.map((slot) => {
        const li = el('li', 'slot');
        li.append(el('span', 'slot-rank', slot.rank), el('span', 'slot-name'), el('span', 'slot-side'));
        return li;
      })
    );
  }

  t.slots.forEach((slot, i) => {
    const li = board.children[i];
    const wasFound = li.classList.contains('found');
    li.className = 'slot' + (slot.by ? ' found' : slot.name ? ' missed' : '');
    if (slot.rank === t.latestRank && !t.revealed) li.classList.add('latest');
    if (slot.by && !wasFound) li.classList.add('pop');
    li.children[1].textContent = slot.name ? (slot.artist ? `${slot.name} – ${slot.artist}` : slot.name) : '';
    li.children[2].textContent = slot.by ?? (t.revealed && slot.count !== null ? slot.count : '');
  });

  // A new list (or the reveal) starts at the top.
  const scrollKey = `${t.index}/${t.revealed ? 'reveal' : 'play'}`;
  if (scrollKey !== tlScrollKey) {
    tlScrollKey = scrollKey;
    board.scrollTo({ top: 0, behavior: 'smooth' });
  }
  // Every new correct answer pulls the list to that row.
  if (t.latestRank !== tlLatest) {
    tlLatest = t.latestRank;
    if (t.latestRank !== null && !t.revealed) {
      const row = board.children[t.latestRank - 1];
      board.scrollTo({ top: row.offsetTop - board.clientHeight / 2 + row.offsetHeight / 2, behavior: 'smooth' });
    }
  }
}

function restartAnimation(node, name) {
  node.classList.remove('swap', 'shake');
  void node.offsetWidth;
  node.classList.add(name);
}

$('tl-next').addEventListener('click', () => socket.emit('host:next'));

// Space / Enter / right arrow also move the round forward.
document.addEventListener('keydown', (e) => {
  const playing = ['quiz-view', 'quote-view', 'guess-view', 'challenge-view', 'toplist-view', 'friends-view', 'intro-view', 'finale-view'].some((id) => !$(id).hidden);
  if (!isAdmin || !playing || e.target.closest('button')) return;
  if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') {
    e.preventDefault();
    socket.emit('host:next');
  }
});

// ---------- Best friends: blobs that move closer when they think alike ----------

const BLOB_COLORS = ['#d8433b', '#2f6fc8', '#2e8b57', '#b8860b', '#8e5bc0', '#c85a9a', '#1f9aa8', '#d9772b'];
const SVG_NS = 'http://www.w3.org/2000/svg';
const arena = {
  nodes: new Map(), // playerId -> { id, el, x, y, vx, vy, r }
  links: new Map(), // "a|b" -> { a, b, strength, line, badge }
  lastSeq: null, // matches up to here have already been celebrated
  running: false,
};
let bfKey = '';

function renderFriends(state) {
  const f = state.friends;
  const intro = state.phase === 'friends-intro';
  const playing = state.phase === 'friends-play';
  const done = state.phase === 'friends-result';

  $('bf-intro').hidden = !intro;
  $('bf-play').hidden = !playing;
  $('bf-result').hidden = !done;

  if (intro) renderFriendsIntro(f);
  if (playing) renderFriendsPlay(state);
  if (done) renderFriendsResult(state);

  const total = Object.values(f.answerCounts).reduce((a, b) => a + b, 0);
  const matches = f.links.reduce((a, l) => a + l.strength, 0);
  $('bf-status').textContent = playing ? `${total} svar · ${matches} ${matches === 1 ? 'match' : 'matches'}` : '';
  $('bf-next').textContent = intro ? 'Start uret' : playing ? 'Stop nu' : endLabel(state);

  durationMs = f.durationMs;
  deadline = playing ? performance.now() + f.remainingMs : 0;
}

function renderFriendsIntro(f) {
  const { rules } = f;
  $('bf-intro-kicker').textContent = `Bedste venner · ${rules.seconds / 60} minutter`;
  $('bf-intro-title').textContent = f.prompt;
  const key = `intro/${f.prompt}`;
  if (bfKey === key) return;
  bfKey = key;
  const steps = [
    ['⏱️', `${rules.seconds / 60} minutter på uret`, 'Skriv så mange svar til kategorien, som du kan nå. Der er ingen grænse.'],
    ['🤝', 'Skriv det samme som en anden', `Hver gang to af jer har skrevet det samme, får I begge ${rules.matchPoints} point.`],
    ['🙈', 'Svarene er hemmelige', 'Skærmen viser kun, hvem der tænker ens, ikke hvad I skriver.'],
    ['💞', 'Find din bedste ven', `Parret med flest fælles svar bliver aftenens bedste venner og får ${rules.bonus} point hver.`],
  ];
  $('bf-rules').replaceChildren(
    ...steps.map(([icon, head, body], i) => {
      const li = el('li', 'rule');
      li.style.setProperty('--i', i);
      const text = el('div');
      text.append(el('h2', '', head), el('p', 'muted', body));
      li.append(el('span', 'rule-icon', icon), text);
      return li;
    })
  );
}

function colorFor(state, id) {
  const p = state.players.find((pl) => pl.id === id);
  if (p?.color) return Avatars.hex(p.color);
  const i = state.players.findIndex((pl) => pl.id === id);
  return BLOB_COLORS[(i < 0 ? 0 : i) % BLOB_COLORS.length];
}

function renderFriendsPlay(state) {
  const f = state.friends;
  $('bf-prompt').textContent = f.prompt;
  bfKey = 'play';

  const box = $('bf-arena');
  const inGame = state.players.filter((p) => p.connected || f.answerCounts[p.id]);

  // A blob per player. New players drop in somewhere on a ring around the middle.
  for (const [id, node] of arena.nodes) {
    if (inGame.some((p) => p.id === id)) continue;
    node.el.remove();
    arena.nodes.delete(id);
  }
  inGame.forEach((p, i) => {
    let node = arena.nodes.get(p.id);
    if (!node) {
      const blob = el('div', 'blob');
      blob.append(el('b', 'blob-name'), el('span', 'blob-count'), el('span', 'blob-icon'));
      blob.style.setProperty('--wobble-delay', `${-Math.random() * 6}s`);
      box.append(blob);
      // Placed on the first frame where the arena has a size (it may still be hidden now).
      const angle = (i / Math.max(inGame.length, 1)) * Math.PI * 2 + Math.random() * 0.3;
      node = { id: p.id, el: blob, angle, x: null, y: null, vx: 0, vy: 0, r: 0, count: 0 };
      arena.nodes.set(p.id, node);
    }
    const count = f.answerCounts[p.id] ?? 0;
    node.count = count;
    node.el.style.setProperty('--c', colorFor(state, p.id));
    node.el.classList.toggle('offline', !p.connected);
    node.el.children[0].textContent = p.name;
    node.el.children[1].textContent = `${count} svar`;
    node.el.children[2].textContent = Avatars.emoji(p.icon);
  });

  // A line between every pair that has something in common: the more, the thicker.
  for (const l of f.links) {
    const key = `${l.a}|${l.b}`;
    let link = arena.links.get(key);
    if (!link) {
      const line = document.createElementNS(SVG_NS, 'line');
      line.classList.add('link');
      $('bf-lines').append(line);
      const badge = el('span', 'link-badge');
      box.append(badge);
      link = { a: l.a, b: l.b, strength: 0, line, badge };
      arena.links.set(key, link);
    }
    link.strength = l.strength;
    link.line.style.strokeWidth = `${Math.min(3 + l.strength * 3, 26)}px`;
    link.badge.textContent = `💞 ${l.strength}`;
  }
  for (const [key, link] of arena.links) {
    if (arena.nodes.has(link.a) && arena.nodes.has(link.b)) continue;
    link.line.remove();
    link.badge.remove();
    arena.links.delete(key);
  }

  // Who is closest right now: a hint of who might win.
  const top = [...f.links].sort((a, b) => b.strength - a.strength)[0];
  const name = (id) => state.players.find((p) => p.id === id)?.name ?? '?';
  $('bf-leader').textContent = top ? `Tættest lige nu: ${name(top.a)} & ${name(top.b)}` : 'Ingen har tænkt ens endnu…';
  for (const link of arena.links.values()) link.line.classList.toggle('leading', !!top && link.a === top.a && link.b === top.b);

  // Celebrate every match since the last update (but not old ones after a reload).
  const newest = f.events.at(-1)?.seq ?? 0;
  if (arena.lastSeq === null) arena.lastSeq = newest;
  for (const e of f.events) if (e.seq > arena.lastSeq) celebrate(e, name);
  arena.lastSeq = newest;

  startArena();
}

function celebrate(e, name) {
  const a = arena.nodes.get(e.a);
  const b = arena.nodes.get(e.b);
  if (!a || !b || a.x === null || b.x === null) return;
  for (const node of [a, b]) restartClass(node.el, 'matched');
  const link = arena.links.get(`${e.a}|${e.b}`) ?? arena.links.get(`${e.b}|${e.a}`);
  if (link) {
    restartClass(link.line, 'flash');
    restartClass(link.badge, 'bump');
  }
  // Give the pair a little tug towards each other right away.
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy) || 1;
  a.vx += (dx / d) * 8; a.vy += (dy / d) * 8;
  b.vx -= (dx / d) * 8; b.vy -= (dy / d) * 8;

  const box = $('bf-arena');
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const toast = el('span', 'match-toast', `${name(e.a)} + ${name(e.b)}`);
  toast.style.left = `${mx}px`;
  toast.style.top = `${my}px`;
  box.append(toast);
  setTimeout(() => toast.remove(), 1800);
  for (let i = 0; i < 8; i++) {
    const heart = el('span', 'heart', ['💞', '❤️', '💖', '✨'][i % 4]);
    heart.style.left = `${mx}px`;
    heart.style.top = `${my}px`;
    heart.style.setProperty('--dx', `${(Math.random() - 0.5) * 240}px`);
    heart.style.setProperty('--dy', `${-70 - Math.random() * 150}px`);
    heart.style.animationDelay = `${i * 0.05}s`;
    box.append(heart);
    setTimeout(() => heart.remove(), 1800);
  }
}

function restartClass(node, name) {
  node.classList.remove(name);
  void node.getBoundingClientRect();
  node.classList.add(name);
}

function startArena() {
  if (arena.running) return;
  arena.running = true;
  requestAnimationFrame(stepArena);
}

function stopArena() {
  if (!arena.running && arena.nodes.size === 0) return;
  arena.running = false;
  arena.lastSeq = null;
  for (const node of arena.nodes.values()) node.el.remove();
  for (const link of arena.links.values()) { link.line.remove(); link.badge.remove(); }
  arena.nodes.clear();
  arena.links.clear();
}

// A small force layout: everyone pushes everyone away, shared answers pull
// pairs together, and a soft pull keeps the whole group on screen.
function stepArena() {
  if (!arena.running) return;
  const box = $('bf-arena');
  const W = box.clientWidth;
  const H = box.clientHeight;
  const nodes = [...arena.nodes.values()];
  if (W && H && nodes.length) {
    const k = Math.sqrt((W * H) / Math.max(nodes.length, 2)) * 0.5;
    // More answers, bigger blob. Sized to the arena, so it works on any screen.
    const scale = Math.min(1, Math.min(W, H * 2) / 1300 + 0.3);
    for (const n of nodes) {
      const r = Math.round(Math.min(52 + n.count * 1.5, 90) * scale);
      if (r !== n.r) {
        n.r = r;
        n.el.style.width = n.el.style.height = `${r * 2}px`;
        n.el.style.setProperty('--size', `${r * 2}px`);
      }
      n.fx = 0;
      n.fy = 0;
      if (n.x !== null) continue;
      n.x = W / 2 + Math.cos(n.angle) * W * 0.3;
      n.y = H / 2 + Math.sin(n.angle) * H * 0.3;
    }
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d = Math.max(Math.hypot(dx, dy), 1);
        const push = (k * k) / d;
        a.fx += (dx / d) * push; a.fy += (dy / d) * push;
        b.fx -= (dx / d) * push; b.fy -= (dy / d) * push;
      }
    }
    // Shared answers are springs: the more a pair has in common, the shorter the spring.
    for (const link of arena.links.values()) {
      const a = arena.nodes.get(link.a);
      const b = arena.nodes.get(link.b);
      if (!a || !b) continue;
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      const d = Math.max(Math.hypot(dx, dy), 1);
      const rest = a.r + b.r + 24 + (k * 1.4) / (1 + link.strength);
      if (d <= rest) continue;
      const pull = (d - rest) * 0.9 * Math.sqrt(Math.min(link.strength, 9));
      a.fx -= (dx / d) * pull; a.fy -= (dy / d) * pull;
      b.fx += (dx / d) * pull; b.fy += (dy / d) * pull;
    }
    for (const n of nodes) {
      // Pull towards the middle, stronger vertically because the arena is wide.
      n.fx -= (n.x - W / 2) * (k / W) * 2.4;
      n.fy -= (n.y - H / 2) * (k / H) * 2.4 * (W / H);
      n.vx = (n.vx + n.fx * 0.002) * 0.86;
      n.vy = (n.vy + n.fy * 0.002) * 0.86;
      const speed = Math.hypot(n.vx, n.vy);
      if (speed > 10) { n.vx *= 10 / speed; n.vy *= 10 / speed; }
      n.x += n.vx;
      n.y += n.vy;
    }
    // Blobs never overlap: nudge apart any pair that ended up too close.
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d = Math.max(Math.hypot(dx, dy), 0.1);
        const overlap = a.r + b.r + 10 - d;
        if (overlap <= 0) continue;
        a.x += (dx / d) * overlap * 0.5; a.y += (dy / d) * overlap * 0.5;
        b.x -= (dx / d) * overlap * 0.5; b.y -= (dy / d) * overlap * 0.5;
      }
    }
    for (const n of nodes) {
      n.x = Math.min(Math.max(n.x, n.r), W - n.r);
      n.y = Math.min(Math.max(n.y, n.r), H - n.r);
      n.el.style.transform = `translate(${n.x - n.r}px, ${n.y - n.r}px)`;
    }
    $('bf-lines').setAttribute('viewBox', `0 0 ${W} ${H}`);
    for (const link of arena.links.values()) {
      const a = arena.nodes.get(link.a);
      const b = arena.nodes.get(link.b);
      if (!a || !b) continue;
      link.line.setAttribute('x1', a.x); link.line.setAttribute('y1', a.y);
      link.line.setAttribute('x2', b.x); link.line.setAttribute('y2', b.y);
      // The badge sits in the gap between the two blobs; hidden when there is no room.
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const t = (a.r + (d - a.r - b.r) / 2) / d;
      link.badge.style.left = `${a.x + (b.x - a.x) * t}px`;
      link.badge.style.top = `${a.y + (b.y - a.y) * t}px`;
      link.badge.hidden = d - a.r - b.r < 44;
    }
  }
  requestAnimationFrame(stepArena);
}

function renderFriendsResult(state) {
  const r = state.friends.result;
  const key = `result/${state.friends.prompt}/${r.strongest.length}`;
  if (bfKey === key) return; // don't restart the celebration on every update
  bfKey = key;
  stopArena();

  const best = r.best;
  const blob = (id, name) => {
    const b = el('div', 'blob big');
    b.style.setProperty('--c', colorFor(state, id));
    b.append(el('span', 'blob-icon', Avatars.emoji(playerFor(id)?.icon)), el('b', 'blob-name', name));
    return b;
  };
  if (best) {
    $('bf-winners').replaceChildren(blob(best.a, best.aName), el('span', 'bf-heart', '💞'), blob(best.b, best.bName));
    $('bf-best-line').textContent = `${best.strength} fælles svar · +${state.friends.rules.bonus} point hver`;
  } else {
    $('bf-winners').replaceChildren(el('span', 'bf-heart', '🥲'));
    $('bf-best-line').textContent = 'Ingen tænkte ens denne gang!';
  }
  $('bf-shared').replaceChildren(
    ...(best?.words ?? []).map((w, i) => {
      const li = el('li', 'chip', w);
      li.style.setProperty('--i', i);
      return li;
    })
  );

  $('bf-pairs').replaceChildren(
    ...r.strongest.map((s, i) => {
      const li = el('li', 'bf-pair' + (s.friendId ? '' : ' alone'));
      li.style.setProperty('--i', i);
      li.style.setProperty('--c', colorFor(state, s.id));
      const head = el('div', 'bf-pair-head');
      head.append(avatarOf(s.id), el('b', '', s.name));
      if (s.friendId) {
        head.append(el('span', 'bf-pair-heart', '💞'), avatarOf(s.friendId), el('b', '', s.friendName), el('span', 'bf-pair-n', s.strength));
        li.append(head, el('p', 'muted', s.words.join(' · ')));
      } else {
        li.append(head, el('p', 'muted', 'Ingen fælles svar denne gang'));
      }
      return li;
    })
  );
}

$('bf-next').addEventListener('click', () => socket.emit('host:next'));

// ---------- Rules before a quiz, quotes, guessing or duel round ----------

const INTRO_PHASES = ['quiz-intro', 'quote-intro', 'challenge-intro', 'guess-intro'];
let introKey = '';

function renderRoundIntro(state) {
  let kicker = '';
  let title = '';
  let sub = '';
  let steps = [];
  if (state.phase === 'quiz-intro') {
    const { total, rules } = state.quiz;
    kicker = `Quiz · ${total} spørgsmål`;
    title = 'Quiz';
    sub = 'Svar på telefonen. Spørgsmålene står her på skærmen.';
    steps = [
      ['❓', `${total} spørgsmål`, 'Spørgsmålet og svarmulighederne vises her. Du trykker dit svar på telefonen.'],
      ['⏱️', `${rules.seconds} sekunder pr. spørgsmål`, 'Du kan kun svare én gang, så tænk dig om, men ikke for længe.'],
      ['✅', `${rules.basePoints} point for et rigtigt svar`, 'Et forkert svar giver 0 point. Der er ingen minuspoint.'],
      ['⚡', `Op til ${rules.speedPoints} ekstra for hurtighed`, 'Jo hurtigere du svarer rigtigt, jo flere bonuspoint.'],
    ];
  } else if (state.phase === 'quote-intro') {
    const { total, rules } = state.quote;
    kicker = `Citater · ${total} citater`;
    title = 'Hvem sagde hvad?';
    sub = 'Et ord mangler i hvert citat.';
    steps = [
      ['💬', 'Find det manglende ord', 'Citatet vises her med et hul. Skriv ordet på telefonen.'],
      ['⏱️', `${rules.seconds} sekunder pr. citat`, 'Du har ét svar pr. citat.'],
      ['✍️', 'Små stavefejl er okay', 'Én stavefejl er tilladt i lange ord.'],
      ['⭐', `${rules.basePoints} point + op til ${rules.speedPoints} for hurtighed`, 'Og de sjoveste forkerte svar bliver vist frem bagefter.'],
    ];
  } else if (state.phase === 'guess-intro') {
    const { total, rules } = state.guess;
    kicker = `Gætteleg · ${total} spørgsmål`;
    title = 'Gæt et tal';
    sub = 'Ingen ved det præcist. Den, der kommer tættest på, vinder.';
    steps = [
      ['🔢', 'Svaret er altid et tal', 'Spørgsmålet vises her. Skriv dit bedste gæt på telefonen, f.eks. 1.200 eller 2,5 mio.'],
      ['⏱️', `${rules.seconds} sekunder pr. spørgsmål`, 'Du har ét gæt pr. spørgsmål, så tænk dig om.'],
      ['📏', `Op til ${rules.closePoints} point for at være tæt på`, 'Point efter hvor mange procent du rammer ved siden af. 10 gange for højt eller lavt giver 0.'],
      ['🎯', `${rules.closestPoints} ekstra til den, der er tættest på`, 'Står flere lige, deler de bonussen.'],
    ];
  } else {
    const c = state.challenge;
    kicker = c.totalRounds > 1 ? `Dyst · runde ${c.round} af ${c.totalRounds}` : 'Dyst · alle mod alle';
    title = `Kategori: ${c.category}`;
    sub = 'Hvem har den bedste smag?';
    steps = [
      ['✍️', 'Skriv din favorit', `Du har ${c.rules.writeSeconds} sekunder til at skrive dit bedste bud i kategorien på telefonen.`],
      ['⚔️', 'Svarene dyster to og to', 'Ingen kan se, hvem der har skrevet hvad, før dysten er afgjort. Går det ikke op, møder det sidste svar et af husets bud.'],
      ['🗳️', 'Stem på din favorit', `${c.rules.voteSeconds} sekunder pr. duel. Du stemmer ikke, når dit eget svar er med.`],
      ['⭐', `${c.pointsPerVote} point pr. stemme`, 'Hver stemme på dit svar giver point til dig.'],
    ];
  }
  $('in-kicker').textContent = kicker;
  $('in-title').textContent = title;
  $('in-sub').textContent = sub;
  $('in-next').textContent = state.phase === 'challenge-intro' ? 'Åbn for svar' : 'Start';

  const key = `${state.phase}/${title}`;
  if (introKey === key) return; // already on screen: don't restart the animation
  introKey = key;
  $('in-rules').replaceChildren(
    ...steps.map(([icon, head, body], i) => {
      const li = el('li', 'rule');
      li.style.setProperty('--i', i);
      const text = el('div');
      text.append(el('h2', '', head), el('p', 'muted', body));
      li.append(el('span', 'rule-icon', icon), text);
      return li;
    })
  );
}

$('in-next').addEventListener('click', () => socket.emit('host:next'));

// ---------- Finale: the podium ----------

const CONFETTI_COLORS = ['#e9b94a', '#d8433b', '#2e8b57', '#2f6fc8', '#ffffff', '#ff8fb8'];
let finaleKey = '';

function renderFinale(state) {
  const f = state.finale;
  const byPos = new Map(f.entries.map((e) => [e.pos, e]));
  const winners = f.entries.filter((e) => e.place === 1);

  let title = 'Hvem vinder årets julefrokost?';
  let drumroll = false;
  if (f.done) {
    title = winners.length > 1
      ? `${winners.map((w) => w.name).join(' & ')} deler sejren! 🏆`
      : `${winners[0].name} vinder julefrokosten! 🏆`;
  } else if (f.nextStage === 1 && f.lastStage !== null) {
    title = 'Og vinderen er… 🥁';
    drumroll = true;
  } else if (f.lastStage === 'rest') title = 'Resten af feltet';
  else if (f.lastStage === 3) title = `Tredjepladsen: ${byPos.get(2).name}`;
  else if (f.lastStage === 2) title = `Andenpladsen: ${byPos.get(1).name}`;
  $('fi-title').textContent = title;
  $('fi-title').classList.toggle('drumroll', drumroll);

  // The podium: a spot stays empty until its place is revealed.
  for (const spot of [1, 2, 3]) {
    const box = $(`fi-spot-${spot}`);
    const entry = byPos.get(spot - 1);
    box.hidden = spot > f.playerCount;
    box.classList.toggle('shown', !!entry);
    box.querySelector('.podium-name').textContent = entry?.name ?? '';
    box.querySelector('.podium-avatar').replaceChildren(...(entry ? [avatarOf(entry.name, 'avatar-podium')] : []));
    if (entry && box.dataset.shown !== entry.name) {
      box.dataset.shown = entry.name;
      setTimeout(() => FX.burst(box.querySelector('.podium-person'), { count: spot === 1 ? 120 : 50, spread: spot === 1 ? 2 : 1 }), 350);
    }
    if (!entry) box.dataset.shown = '';
    box.querySelector('.podium-score').textContent = entry ? `${entry.score} point` : '';
  }

  // Everyone from 4th place down, last place first.
  const rest = f.entries.filter((e) => e.pos >= 3).sort((a, b) => a.pos - b.pos);
  const restKey = rest.length ? 'rest' : '';
  if ($('fi-rest').dataset.key !== restKey) {
    $('fi-rest').dataset.key = restKey;
    $('fi-rest').replaceChildren(
      ...rest.map((e, i) => {
        const li = el('li', 'finale-rest-item');
        li.style.setProperty('--i', rest.length - 1 - i);
        li.append(el('span', 'finale-rest-place', `${e.place}.`), avatarOf(e.name), el('b', '', e.name), el('span', 'finale-rest-score', e.score));
        return li;
      })
    );
  }

  $('fi-next').textContent = f.done ? 'Tilbage til lobbyen'
    : f.nextStage === 'rest' ? 'Vis resten af stillingen'
    : f.nextStage === 1 ? 'Afslør vinderen! 🥁'
    : `Afslør ${f.nextStage}. pladsen`;

  const key = `${f.lastStage}/${f.done}`;
  if (finaleKey === key) return;
  finaleKey = key;
  if (f.done) startConfetti();
  else stopConfetti();
}

function startConfetti() {
  const box = $('fi-confetti');
  box.replaceChildren(
    ...Array.from({ length: 140 }, () => {
      const piece = el('span', 'confetti-piece');
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.background = CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)];
      piece.style.setProperty('--drift', `${(Math.random() - 0.5) * 30}vw`);
      piece.style.setProperty('--spin', `${360 + Math.random() * 720}deg`);
      piece.style.animationDuration = `${3 + Math.random() * 3}s`;
      piece.style.animationDelay = `${-Math.random() * 6}s`;
      if (Math.random() < 0.4) piece.style.borderRadius = '50%';
      return piece;
    })
  );
}

function stopConfetti() {
  $('fi-confetti').replaceChildren();
}

$('fi-next').addEventListener('click', () => socket.emit('host:next'));

// ---------- Scoreboard ----------

// One small peek at the secret standings. The server picks which.
const TEASERS = {
  'one-place': (t) => [`Et lille kig`, t.players.length > 1 ? `De deler ${t.place}. pladsen lige nu` : `Lige nu på ${t.place}. pladsen…`],
  'top-names': (t) => ['Toppen', `${t.players.length <= 3 ? 'De tre' : `De ${t.players.length}`} i toppen… men i hvilken rækkefølge?`],
  'scores-only': () => ['Alle point', 'Her er pointene. Men hvis er hvilke?'],
  'two-outsiders': () => ['Glem ikke dem her', 'To spillere uden for top 3'],
  'gap-to-top': () => ['Afstanden til toppen', 'Hvor langt er der op til førstepladsen?'],
  'rocket': (t) => ['Dagens raket 🚀', t.scope === 'part' ? 'Flest point siden sidste kig på stillingen' : 'Flest point i det spil, vi lige har spillet'],
  'versus': () => ['Hvem er foran hvem?', 'To spillere. Kun én af dem fører…'],
  'bottom': (t) => ['Bundproppen', t.players.length > 1 ? 'De deler sidstepladsen lige nu 🙈' : 'Lige nu på sidstepladsen 🙈'],
};
let teaserKey = '';

function teaserItem(player, place, scoreText, extra = '') {
  const li = el('li', `teaser-item ${extra}`.trim());
  if (player) li.style.setProperty('--avatar', Avatars.hex(player.color));
  if (place) li.append(el('span', 'teaser-place', `${place}.`));
  li.append(player ? Avatars.badge(player, 'avatar-md') : el('span', 'avatar avatar-md avatar-mystery', '?'));
  if (player) li.append(el('b', 'teaser-name', player.name));
  li.append(el('span', 'teaser-score', scoreText));
  return li;
}

function renderTeaser(t) {
  $('sb-teaser').hidden = !t;
  if (!t) { teaserKey = ''; return; }
  const key = JSON.stringify(t);
  if (teaserKey === key) return; // don't restart the animation on every update
  teaserKey = key;
  const [kicker, title] = TEASERS[t.kind](t);
  $('sb-teaser-kicker').textContent = kicker;
  $('sb-teaser-title').textContent = title;
  $('sb-teaser').className = `teaser teaser-${t.kind}`;
  let items = [];
  if (t.kind === 'one-place' || t.kind === 'two-outsiders') {
    items = t.players.map((p) => teaserItem(p, p.place, `${p.score} point`, 'big'));
  } else if (t.kind === 'top-names') {
    items = t.players.map((p) => teaserItem(p, '', '??? point', 'big'));
  } else if (t.kind === 'scores-only') {
    items = t.scores.map((score) => teaserItem(null, '', `${score}`));
  } else if (t.kind === 'gap-to-top') {
    const top = el('li', 'teaser-item big teaser-leader');
    top.append(el('span', 'avatar avatar-md avatar-mystery', '?'), el('b', 'teaser-name', t.leaders > 1 ? 'Førstepladserne' : 'Førstepladsen'), el('span', 'teaser-score', '???'));
    items = [top, ...t.players.map((p) => teaserItem(p, '', `−${p.behind}`))];
  } else if (t.kind === 'rocket') {
    items = t.players.map((p) => teaserItem(p, '', `+${t.gained} point`, 'big'));
  } else if (t.kind === 'versus') {
    const side = (p, s) => teaserItem(p, '', t.leader === null ? 'står lige' : t.leader === s ? 'fører 👑' : '', `big versus-${t.leader === null ? 'tie' : t.leader === s ? 'ahead' : 'behind'}`);
    items = [side(t.a, 'a'), el('li', 'teaser-vs vs', 'MOD'), side(t.b, 'b')];
  } else {
    items = t.players.map((p) => teaserItem(p, '', '', 'big bottom'));
  }
  items.forEach((li, i) => li.style.setProperty('--i', i));
  $('sb-teaser-list').replaceChildren(...items);
  FX.replay($('sb-teaser'), 'screen-in');
}

function renderScoreboard(state) {
  const show = Boolean(state.settings?.showStandings);
  const mid = state.phase === 'showcase'; // a peek in the middle of a game, which then carries on
  $('sb-title').textContent = mid ? (show ? 'Stillingen lige nu' : 'Et kig på stillingen 👀') : show ? 'Stillingen' : 'Runden er slut!';
  $('sb-where').hidden = !mid;
  $('sb-where').textContent = mid ? state.showcase?.label ?? '' : '';
  $('sb-next').hidden = !mid;
  $('to-lobby').hidden = mid;
  renderTeaser(show ? null : state.teaser);
  $('sb-secret').hidden = show || Boolean(state.teaser);
  $('scores').hidden = !show;
  if (!show) {
    $('scores').replaceChildren(); // nothing left in the page to peek at
    return;
  }
  const ranked = [...state.players].sort((a, b) => b.score - a.score);
  $('scores').replaceChildren(
    ...ranked.map((p) => {
      const li = document.createElement('li');
      li.style.setProperty('--i', ranked.indexOf(p));
      li.style.setProperty('--avatar', Avatars.hex(p.color));
      const name = document.createElement('span');
      name.className = 'score-name';
      name.textContent = p.name;
      const score = document.createElement('span');
      score.className = 'score';
      score.textContent = p.score;
      li.append(Avatars.badge(p, 'avatar-md'), name, score);
      return li;
    })
  );
}

$('to-lobby').addEventListener('click', () => socket.emit('host:to-lobby'));
$('sb-next').addEventListener('click', () => socket.emit('host:next'));
