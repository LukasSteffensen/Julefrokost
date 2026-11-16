// Shared screen (TV / laptop).
const socket = io();
const $ = (id) => document.getElementById(id);
const LETTERS = ['A', 'B', 'C', 'D'];

let deadline = 0; // local clock time when the current question runs out
let durationMs = 1;

fetch('/api/join-info')
  .then((r) => r.json())
  .then(({ url, qr }) => {
    $('qr').src = qr;
    $('join-url').textContent = url.replace(/^https?:\/\//, '');
  });

socket.on('connect', () => socket.emit('host:join'));

socket.on('state', (state) => {
  const inQuiz = state.phase === 'question' || state.phase === 'reveal';
  $('lobby-view').hidden = state.phase !== 'lobby';
  const inQuote = state.phase === 'quote' || state.phase === 'quote-reveal';
  $('quiz-view').hidden = !inQuiz;
  const inChallenge = state.phase.startsWith('challenge-');
  $('quote-view').hidden = !inQuote;
  $('challenge-view').hidden = !inChallenge;
  const inToplist = state.phase.startsWith('toplist');
  $('toplist-view').hidden = !inToplist;
  $('scoreboard-view').hidden = state.phase !== 'scoreboard';

  if (state.phase === 'lobby') renderLobby(state);
  else if (inQuiz) renderQuiz(state);
  else if (inQuote) renderQuote(state);
  else if (inChallenge) renderChallenge(state);
  else if (inToplist) renderToplist(state);
  else if (state.phase === 'scoreboard') renderScoreboard(state);
});

// ---------- Lobby ----------

function renderLobby(state) {
  const n = state.players.length;
  $('count').textContent = n === 0 ? 'Waiting for players…' : `${n} player${n === 1 ? '' : 's'} joined`;

  $('players').replaceChildren(
    ...state.players.map((p) => {
      const li = document.createElement('li');
      li.className = 'player' + (p.connected ? '' : ' offline');
      li.dataset.id = p.id;

      const name = document.createElement('span');
      name.textContent = p.score ? `${p.name} · ${p.score}` : p.name; // textContent: never treated as HTML

      const kick = document.createElement('button');
      kick.type = 'button';
      kick.textContent = '✕';
      kick.title = `Remove ${p.name}`;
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

$('reset-scores').addEventListener('click', () => socket.emit('host:reset-scores'));

// ---------- Quiz ----------

function renderQuiz(state) {
  const q = state.quiz;
  const revealed = state.phase === 'reveal';
  const isLast = q.index === q.total - 1;

  $('q-meta').textContent = [q.category, `Question ${q.index + 1} of ${q.total}`].filter(Boolean).join(' · ');
  $('q-text').textContent = q.text;

  $('q-options').replaceChildren(
    ...q.options.map((text, i) => {
      const li = document.createElement('li');
      li.className = `option opt-${i}`;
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

  const connected = state.players.filter((p) => p.connected).length;
  $('q-status').textContent = revealed
    ? `${q.counts[q.answer]} got it right`
    : `${q.answeredIds.length} of ${connected} answered`;
  $('next').textContent = !revealed ? 'Reveal now' : isLast ? 'Show scoreboard' : 'Next question';

  durationMs = q.durationMs;
  deadline = revealed ? 0 : performance.now() + q.remainingMs;
}

const timerBars = document.querySelectorAll('.timer-bar');
function tickTimer() {
  const left = Math.max(0, deadline - performance.now());
  for (const bar of timerBars) bar.style.width = `${(left / durationMs) * 100}%`;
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

  $('qt-meta').textContent = `Quote ${q.index + 1} of ${q.total}`;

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
        btn.append(name, ` ${guess.text}`);
        btn.addEventListener('click', () => showFeatured(guess));
        li.append(btn);
        return li;
      })
    );

    $('qt-wrong').hidden = reveal.wrong.length < 2; // a single guess is already in the spotlight

    $('qt-correct').textContent = reveal.correctNames.length
      ? `Got it right: ${reveal.correctNames.join(', ')}`
      : 'Nobody got it right!';
  }

  const connected = state.players.filter((p) => p.connected).length;
  $('qt-status').textContent = reveal ? '' : `${q.answeredIds.length} of ${connected} answered`;
  $('qt-next').textContent = !reveal ? 'Reveal now' : isLast ? 'Show scoreboard' : 'Next quote';

  durationMs = q.durationMs;
  deadline = reveal ? 0 : performance.now() + q.remainingMs;
}

function showFeatured(guess) {
  $('qt-featured').hidden = !guess;
  if (!guess) return;
  $('qt-featured-name').textContent = guess.name;
  $('qt-featured-text').textContent = `“${guess.text}”`;
}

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
    $('ch-meta').textContent = 'Challenge';
    $('ch-headline').textContent = `Category: ${c.category}`;
    $('ch-hint').textContent = 'Type your favourite on your phone. The answers will duel each other!';
    $('ch-status').textContent = `${c.answeredIds.length} of ${connected} answered`;
    $('ch-next').textContent = 'Close answers';
  } else {
    $('ch-meta').textContent = `${c.category} · Duel ${c.duelIndex + 1} of ${c.totalDuels}`;
    $('ch-a-text').textContent = c.a;
    $('ch-b-text').textContent = c.b;

    if (voting) {
      $('ch-headline').textContent = 'Which is your favourite? Vote now!';
    } else if (r.a.points === r.b.points) {
      $('ch-headline').textContent = "It's a tie!";
    } else {
      $('ch-headline').textContent = `${r.a.points > r.b.points ? c.a : c.b} wins!`;
    }

    // After the vote: reveal who wrote each answer, who voted for it, and dim the loser.
    for (const side of ['a', 'b']) {
      const mine = r?.[side];
      const other = r?.[side === 'a' ? 'b' : 'a'];
      $(`ch-${side}-label`).textContent = mine ? `by ${mine.authors.join(' & ') || 'someone who left'}` : '';
      $(`ch-${side}-votes`).textContent = mine ? voteLine(mine) : '';
      $(`ch-${side}`).className =
        'duel-card' + (!r || mine.points === other.points ? '' : mine.points > other.points ? ' winner' : ' loser');
    }

    $('ch-status').textContent = voting
      ? `${c.votedIds.length} of ${c.voterCount} voted · each vote is worth ${c.pointsPerVote} points`
      : '';
    $('ch-next').textContent = voting ? 'Close vote' : isLast ? 'Show scoreboard' : 'Next duel';
  }

  durationMs = c.durationMs || 1;
  deadline = r ? 0 : performance.now() + c.remainingMs;
}

function voteLine(side) {
  if (side.voters.length === 0) return '0 votes';
  return `+${side.points} · ${side.voters.join(', ')}`;
}

$('ch-next').addEventListener('click', () => socket.emit('host:next'));

// ---------- Top list: guess the entries ----------

function renderToplist(state) {
  const t = state.toplist;
  const r = t.result;
  const speed = t.mode === 'speed';
  const isLast = t.index === t.total - 1;
  const end = t.stage === 'top' ? 'TOP' : 'BOTTOM';
  const running = !t.revealed && !r;

  let progress = 'The whole list';
  if (!t.revealed && speed) progress = 'Speed round';
  else if (!t.revealed) progress = `${t.stage === 'top' ? 'First half: the top' : 'Second half: the bottom'} · Turn ${t.turnNumber} of ${t.turnCount}`;
  $('tl-meta').textContent = `${t.title} · ${progress}`;

  let headline = '';
  let detail = '';
  if (t.revealed) {
    headline = 'Here is the whole list';
    detail = speed ? `${t.found} of ${t.slots.length} found` : '';
  } else if (speed) {
    headline = 'Type as many as you can on your phone!';
    detail = t.prompt;
  } else if (!r) {
    headline = `${t.turnBy}: name something near the ${end}`;
    detail = t.prompt;
  } else if (r.timedOut) {
    headline = `${r.by} ran out of time`;
  } else if (r.rank === null) {
    headline = `“${r.text}” is not on the list`;
    detail = `Nothing for ${r.by}`;
  } else {
    headline = `${r.text} is #${r.rank}`;
    detail = `+${r.points} for ${r.by} · aiming for the ${r.stage === 'top' ? 'top' : 'bottom'}`;
  }
  $('tl-title').textContent = headline;
  $('tl-result').textContent = detail;
  $('tl-result').className = 'tl-result' + (r ? (r.points ? ' hit' : ' miss') : '');

  // Who takes the turns (and, in team mode, with whom). The side whose turn it is lights up.
  $('tl-sides').hidden = t.sides.length === 0;
  $('tl-sides').replaceChildren(
    ...t.sides.map((side) => {
      const li = document.createElement('li');
      li.className = side.active ? 'active' : '';
      const label = document.createElement('b');
      label.textContent = side.label;
      li.append(label);
      if (t.mode === 'teams') li.append(` ${side.members.join(', ')}`);
      return li;
    })
  );

  const rows = t.slots.length <= 100 ? 20 : 25;
  $('tl-board').style.setProperty('--rows', rows);
  $('tl-board').replaceChildren(
    ...t.slots.map((slot) => {
      const li = document.createElement('li');
      li.className = 'slot' + (slot.by ? ' found' : slot.name ? ' missed' : '');
      if (r && r.rank === slot.rank) li.classList.add('latest');

      const rank = document.createElement('span');
      rank.className = 'slot-rank';
      rank.textContent = slot.rank;
      li.append(rank);

      if (slot.name) {
        const name = document.createElement('span');
        name.className = 'slot-name';
        name.textContent = slot.name;
        const side = document.createElement('span');
        side.className = 'slot-side';
        side.textContent = slot.by ?? '';
        li.append(name, side);
      }
      return li;
    })
  );

  let status = '';
  if (!t.revealed && speed) status = `${t.found} of ${t.slots.length} found · first to type it gets it`;
  else if (!t.revealed) status = t.stage === 'top' ? 'Closer to #1 = more points' : `Closer to #${t.slots.length} = more points`;
  $('tl-status').textContent = status;
  $('tl-next').textContent = t.revealed
    ? isLast ? 'Show scoreboard' : 'Next list'
    : speed ? 'Reveal the rest' : r ? 'Next turn' : 'Skip turn';

  durationMs = t.durationMs;
  deadline = running ? performance.now() + t.remainingMs : 0;
}

$('tl-next').addEventListener('click', () => socket.emit('host:next'));

// Space / Enter / right arrow also move the round forward.
document.addEventListener('keydown', (e) => {
  const playing = ['quiz-view', 'quote-view', 'challenge-view', 'toplist-view'].some((id) => !$(id).hidden);
  if (!playing || e.target.closest('button')) return;
  if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') {
    e.preventDefault();
    socket.emit('host:next');
  }
});

// ---------- Scoreboard ----------

function renderScoreboard(state) {
  const ranked = [...state.players].sort((a, b) => b.score - a.score);
  $('scores').replaceChildren(
    ...ranked.map((p) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = p.name;
      const score = document.createElement('span');
      score.className = 'score';
      score.textContent = p.score;
      li.append(name, score);
      return li;
    })
  );
}

$('to-lobby').addEventListener('click', () => socket.emit('host:to-lobby'));
