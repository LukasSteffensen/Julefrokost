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

let tlBoardKey = ''; // which list the rows on screen belong to
let tlScrollKey = ''; // list + half: when it changes, the list jumps to its start (or end)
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
    ? t.mode === 'speed' ? 'Start the clock' : 'Continue'
    : teamScreen ? 'Start playing'
    : t.revealed ? (isLast ? 'Show scoreboard' : 'Next category')
    : t.mode === 'speed' ? 'Reveal the rest' : r ? 'Next turn' : 'Skip turn';
}

// The rules, one step at a time, so nobody has to read them off a busy screen later.
function renderToplistIntro(t) {
  const n = t.entryCount;
  const { rules } = t;
  const alone = t.mode === 'turns';
  let kicker = '';
  let steps = [];
  if (t.mode === 'speed') {
    kicker = 'Speed round · everyone for themselves';
    steps = [
      ['⏱️', `${rules.speedSeconds / 60} minutes on the clock`, `A list of ${n} is hidden on this screen. Find as much of it as you can.`],
      ['📱', 'Type guesses on your phone', 'As many as you like. A wrong guess costs nothing.'],
      ['⚡', 'First to type it gets it', 'Each answer can only be claimed once, so be quick.'],
      ['⭐', 'Rare answers pay more', 'The further down the list an answer is, the more points it gives.'],
    ];
  } else {
    kicker = alone ? 'Turn-based round · everyone for themselves' : `Team round · teams of ${rules.teamSize}`;
    const who = alone ? 'Each player' : 'Each team';
    steps = [
      ['📜', `A list of ${n} is hidden on this screen`, alone ? 'You take turns guessing what is on it.' : 'The teams take turns guessing what is on it. Talk it over, then one of you types the answer.'],
      ['🔝', 'First half: aim for the TOP', `${who} gets ${rules.guessesPerHalf} guesses. The closer to #1, the more points (up to ${rules.maxPoints}).`],
      ['🔻', 'Second half: aim for the BOTTOM', `${who} gets ${rules.guessesPerHalf} more. Now the closer to #${n}, the more points.`],
      ['❌', 'Not on the list? No points', `You have ${rules.turnSeconds} seconds per guess. Answers already on the board can't be used again.`],
    ];
  }
  $('tl-intro-kicker').textContent = `Category ${t.index + 1} of ${t.total} · ${kicker}`;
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
      members.append(...side.members.map((name) => el('li', '', name)));
      li.append(el('h2', '', side.label), members);
      return li;
    })
  );
}

function renderToplistPlay(state) {
  const t = state.toplist;
  const r = t.result;
  const speed = t.mode === 'speed';
  const top = t.stage === 'top';
  const running = !t.revealed && !r;

  $('tl-meta').textContent = `Category ${t.index + 1} of ${t.total} · ${t.title}`;

  let goal = '';
  let goalClass = 'goal';
  if (t.revealed) goal = 'The whole list';
  else if (speed) goal = 'Speed round';
  else {
    goal = top ? '🔝 First half: aim for the TOP' : `🔻 Second half: aim for the BOTTOM`;
    goalClass += top ? ' top' : ' bottom';
  }
  $('tl-goal').textContent = goal;
  $('tl-goal').className = goalClass;

  let headline = '';
  let detail = '';
  if (t.revealed) {
    headline = 'Here is the whole list';
    detail = `${t.found} of ${t.slots.length} found`;
  } else if (speed) {
    headline = 'Type as many as you can on your phone!';
    detail = t.prompt;
  } else if (!r) {
    headline = `${t.turnBy}, it's your turn`;
    detail = top ? 'Name something you think is near #1' : `Name something you think is near #${t.slots.length}`;
  } else if (r.timedOut) {
    headline = `${r.by} ran out of time`;
  } else if (r.rank === null) {
    headline = `“${r.text}” is not on the list`;
    detail = `Nothing for ${r.by}`;
  } else {
    headline = `${r.text} is #${r.rank}`;
    detail = `+${r.points} for ${r.by}`;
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
      if (side.active) li.append(el('span', 'side-turn', r ? 'just played' : 'guessing now'));
      return li;
    })
  );

  $('tl-status').textContent = t.revealed
    ? 'Scroll the list to see what was missed'
    : speed
      ? `${t.found} of ${t.slots.length} found · first to type it gets it`
      : `Turn ${t.turnNumber} of ${t.turnCount}`;

  renderToplistBoard(t);

  durationMs = t.durationMs;
  deadline = running ? performance.now() + t.remainingMs : 0;
}

function speedLeaders(t) {
  const found = new Map();
  for (const slot of t.slots) if (slot.by) found.set(slot.by, (found.get(slot.by) ?? 0) + 1);
  return [...found]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([label, count]) => ({ label, points: `${count} found`, members: [], active: false }));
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
    li.children[1].textContent = slot.name ?? '';
    li.children[2].textContent = slot.by ?? (t.revealed && slot.count !== null ? slot.count : '');
  });

  // A new half (or a new list) starts where the action is: the top, or the very end.
  const scrollKey = `${t.index}/${t.revealed ? 'reveal' : t.stage ?? 'speed'}`;
  if (scrollKey !== tlScrollKey) {
    tlScrollKey = scrollKey;
    const toEnd = t.stage === 'bottom' && !t.revealed;
    board.scrollTo({ top: toEnd ? board.scrollHeight : 0, behavior: 'smooth' });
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
