// Phone controller.
const socket = io();
const STORAGE_KEY = 'julefrokost.playerId';
const LETTERS = ['A', 'B', 'C', 'D'];
const VIEWS = ['join', 'lobby', 'question', 'quote', 'challenge', 'toplist', 'reveal', 'scoreboard'];

const $ = (id) => document.getElementById(id);
const statusEl = $('status');

let myId = null; // set once the server has accepted us

// localStorage can be unavailable (private mode), so never let it throw.
const store = {
  get() { try { return localStorage.getItem(STORAGE_KEY); } catch { return null; } },
  set(v) { try { localStorage.setItem(STORAGE_KEY, v); } catch {} },
  clear() { try { localStorage.removeItem(STORAGE_KEY); } catch {} },
};

function show(view) {
  for (const v of VIEWS) $(`${v}-view`).hidden = v !== view;
}

function join(payload) {
  socket.emit('player:join', payload, (res) => {
    if (res.ok) {
      myId = res.playerId;
      store.set(res.playerId);
      $('hello').textContent = `Hej ${res.name}!`;
      // The server sends a 'state' right after this, which picks the view.
    } else {
      // Unknown id (e.g. the server restarted): ask for a name again.
      leaveLocally();
    }
  });
}

function leaveLocally() {
  myId = null;
  store.clear();
  show('join');
}

// Fires on first connect AND on every reconnect (phone unlocked, Wi-Fi back).
socket.on('connect', () => {
  statusEl.textContent = '';
  const savedId = store.get();
  if (savedId) join({ playerId: savedId });
  else show('join');
});

socket.on('disconnect', () => {
  statusEl.textContent = 'Forbindelsen røg – forbinder igen…';
});

socket.on('kicked', () => {
  leaveLocally();
  statusEl.textContent = 'Du blev fjernet fra spillet.';
});

// ---------- Rendering: the server decides what the phone shows ----------

socket.on('state', (state) => {
  if (!myId) return;
  const me = state.players.find((p) => p.id === myId);
  if (!me) return;

  if (state.phase === 'question') renderQuestion(state);
  else if (state.phase === 'reveal') {
    const q = state.quiz;
    renderReveal(me, state.you.result, q.options[q.answer]);
  } else if (state.phase === 'quote') renderQuote(state);
  else if (state.phase === 'quote-reveal') {
    renderReveal(me, state.you.quote.result, state.quote.reveal.answer);
  } else if (state.phase.startsWith('challenge-')) renderChallenge(state, me);
  else if (state.phase.startsWith('toplist')) renderToplist(state, me);
  else if (state.phase === 'scoreboard') renderScoreboard(state, me);
  else show('lobby');
});

function renderQuestion(state) {
  const q = state.quiz;
  const chosen = state.you.choice;

  $('pq-meta').textContent = `Spørgsmål ${q.index + 1} af ${q.total}`;
  $('pq-text').textContent = q.text;
  $('pq-locked').hidden = chosen === null;

  $('pq-options').replaceChildren(
    ...q.options.map((text, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `answer opt-${i}`;
      btn.disabled = chosen !== null;
      if (chosen === i) btn.classList.add('chosen');

      const letter = document.createElement('span');
      letter.className = 'letter';
      letter.textContent = LETTERS[i];
      const label = document.createElement('span');
      label.textContent = text;
      btn.append(letter, label);

      btn.addEventListener('click', () => {
        socket.emit('player:answer', i);
        if (navigator.vibrate) navigator.vibrate(30);
      });
      return btn;
    })
  );
  show('question');
}

let shownQuote = -1; // so a state update doesn't wipe what the player is typing

function renderQuote(state) {
  const q = state.quote;
  const sent = state.you.quote.text;

  $('pt-meta').textContent = `Citat ${q.index + 1} af ${q.total}`;
  $('pt-text').textContent = `“${q.before}_____${q.after}”` + (q.by ? ` — ${q.by}` : '');

  if (shownQuote !== q.index) {
    shownQuote = q.index;
    $('pt-input').value = '';
  }
  $('pt-input').hidden = sent !== null;
  $('pt-send').hidden = sent !== null;
  $('pt-locked').hidden = sent === null;
  $('pt-locked').textContent = sent === null ? '' : `Låst: “${sent}”. Venter på de andre…`;
  show('quote');
}

let shownCategory = null; // so a state update doesn't wipe what the player is typing

function renderChallenge(state, me) {
  const c = state.challenge;
  const mine = state.you.challenge;
  const writing = state.phase === 'challenge-write';
  const voting = state.phase === 'challenge-vote';
  const done = state.phase === 'challenge-result';

  if (writing && shownCategory !== c.category) {
    shownCategory = c.category;
    $('pc-input').value = '';
  }
  if (!writing) shownCategory = null;

  $('pc-form').hidden = !(writing && mine.answer === null);
  $('pc-votes').hidden = !(voting && mine.canVote);
  $('pc-points').hidden = !done;

  let title = '';
  let sub = '';
  if (writing) {
    $('pc-meta').textContent = 'Dyst';
    title = `Kategori: ${c.category}`;
    sub = mine.answer === null ? 'Skriv din favorit.' : `Låst: “${mine.answer}”. Venter på de andre…`;
  } else {
    $('pc-meta').textContent = `${c.category} · Duel ${c.duelIndex + 1} af ${c.totalDuels}`;
    if (voting && !mine.canVote) {
      title = 'Dit svar er med i denne duel!';
      sub = 'Du kan ikke stemme her. Prøv at se uskyldig ud.';
    } else if (voting) {
      title = 'Hvad er din favorit?';
      sub = mine.vote ? 'Din stemme er låst. Venter på de andre…' : '';
      for (const side of ['a', 'b']) {
        const btn = $(`pc-vote-${side}`);
        btn.textContent = c[side];
        btn.disabled = mine.vote !== null;
        btn.classList.toggle('chosen', mine.vote === side);
      }
    } else {
      const r = c.result;
      title = r.a.points === r.b.points ? 'Uafgjort!' : `“${r.a.points > r.b.points ? c.a : c.b}” vinder!`;
      $('pc-points').textContent = mine.gained ? `+${mine.gained}` : '';
      sub = `Dine point: ${me.score}`;
    }
  }
  $('pc-title').textContent = title;
  $('pc-sub').textContent = sub;
  show('challenge');
}

let shownTurn = ''; // so a state update doesn't wipe what the player is typing
let speedList = false; // speed lists keep the keyboard open for the next guess

function renderToplist(state, me) {
  const t = state.toplist;
  const mine = state.you.toplist;
  const r = t.result;
  const fb = mine.feedback;
  const speed = t.mode === 'speed';
  const intro = state.phase === 'toplist-intro';
  const teamScreen = state.phase === 'toplist-teams';
  const waiting = intro || teamScreen;
  const myTurn = !waiting && !t.revealed && (speed || (!r && t.turnIds.includes(me.id)));
  const end = t.stage === 'top' ? 'TOPPEN' : 'BUNDEN';
  speedList = speed;

  const turnKey = `${t.index}/${t.turnNumber}`;
  if (myTurn && shownTurn !== turnKey) {
    shownTurn = turnKey;
    $('pl-input').value = '';
    if (navigator.vibrate) navigator.vibrate([60, 40, 60]);
  }

  $('pl-meta').textContent = mine.team ? `${t.title} · Hold ${mine.team}` : t.title;
  $('pl-input').hidden = !myTurn;
  $('pl-send').hidden = !myTurn;
  $('pl-send').textContent = speed ? 'Gæt' : 'Lås svar';
  $('pl-points').hidden = !(r || t.revealed) || waiting;

  let title = '';
  let sub = '';
  let points = '';
  if (intro) {
    title = t.title;
    sub = speed
      ? 'Hurtigrunde: se reglerne på den store skærm. Du skriver dine gæt her.'
      : 'Se reglerne på den store skærm. Du skriver dit gæt her, når det er din tur.';
  } else if (teamScreen) {
    title = `Du er på hold ${mine.team}`;
    sub = mine.teammates.length ? `Sammen med ${mine.teammates.join(' og ')}. Find dem!` : 'Du er alene denne gang!';
  } else if (t.revealed) {
    title = speed ? 'Tiden er gået!' : 'Det var hele listen!';
    points = `+${mine.gained}`;
    sub = speed ? `Du fandt ${mine.hits} · Dine point: ${me.score}` : `Dine point: ${me.score}`;
  } else if (speed) {
    title = !fb
      ? 'Skriv så mange du kan!'
      : fb.status === 'hit' ? `${fb.text} er nr. ${fb.rank}! +${fb.points}`
      : fb.status === 'taken' ? `${fb.text}: ${fb.by} kom først`
      : fb.status === 'yours' ? `Du har allerede fundet ${fb.text}`
      : `“${fb.text}” er ikke på listen`;
    sub = `${t.found} af ${t.slots.length} fundet · dig: ${mine.hits} (+${mine.gained})`;
  } else if (r) {
    title = r.timedOut ? `${r.by} løb tør for tid` : r.rank === null ? `“${r.text}” er ikke på listen` : `${r.text} er nr. ${r.rank}`;
    points = r.points ? `+${r.points}` : '';
    sub = r.points ? `til ${r.by}` : '';
  } else if (myTurn) {
    title = `${mine.team ? 'Jeres tur' : 'Din tur'}! Nævn noget tæt på ${end} af listen`;
    sub = fb
      ? `${fb.text} er allerede taget af ${fb.by}. Prøv et andet!`
      : mine.teammates.length
        ? `Bliv enig med ${mine.teammates.join(' og ')}. Det første svar, der sendes, tæller.`
        : `Tættere på nr. ${t.stage === 'top' ? 1 : t.slots.length} = flere point`;
  } else {
    title = `${t.turnBy} gætter…`;
    sub = `De går efter ${end.toLowerCase()} af listen`;
  }
  if ($('pl-title').textContent !== title) {
    $('pl-title').classList.remove('swap');
    void $('pl-title').offsetWidth;
    $('pl-title').classList.add('swap');
  }
  $('pl-title').textContent = title;
  $('pl-points').textContent = points;
  $('pl-sub').textContent = sub;
  show('toplist');
}

function renderReveal(me, result, answerText) {
  shownQuote = -1;
  $('pr-verdict').textContent = !result ? 'For langsom!' : result.correct ? 'Rigtigt!' : 'Forkert!';
  $('pr-points').textContent = result && result.correct ? `+${result.points}` : '';
  $('pr-answer').textContent = `Svar: ${answerText}`;
  $('pr-score').textContent = `Dine point: ${me.score}`;
  show('reveal');
}

function renderScoreboard(state, me) {
  const rank = state.players.filter((p) => p.score > me.score).length + 1;
  $('ps-rank').textContent = `Nr. ${rank} af ${state.players.length}`;
  $('ps-score').textContent = `${me.score} point`;
  show('scoreboard');
}

// ---------- Inputs ----------

$('join-view').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('name').value.trim();
  if (name) join({ name });
});

$('quote-view').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('pt-input').value.trim();
  if (!text) return;
  socket.emit('player:quote-answer', text);
  if (navigator.vibrate) navigator.vibrate(30);
});

$('toplist-view').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('pl-input').value.trim();
  if (!text) return;
  socket.emit('player:toplist-guess', text);
  if (speedList) {
    $('pl-input').value = '';
    $('pl-input').focus();
  } else if (navigator.vibrate) navigator.vibrate(30);
});

$('pc-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('pc-input').value.trim();
  if (text) socket.emit('player:challenge-answer', text);
});

for (const side of ['a', 'b']) {
  $(`pc-vote-${side}`).addEventListener('click', () => {
    socket.emit('player:challenge-vote', side);
    if (navigator.vibrate) navigator.vibrate(30);
  });
}

$('buzz').addEventListener('click', () => {
  socket.emit('player:buzz');
  if (navigator.vibrate) navigator.vibrate(40);
});

$('leave').addEventListener('click', () => {
  socket.emit('player:leave');
  leaveLocally();
});
