// Phone controller.
const socket = io();
keepConnected(socket); // reconnect right away after a network change (reconnect.js)
const STORAGE_KEY = 'julefrokost.playerId';
const LETTERS = ['A', 'B', 'C', 'D'];
const VIEWS = ['join', 'lobby', 'avatar', 'question', 'quote', 'guess', 'challenge', 'toplist', 'friends', 'info', 'reveal', 'scoreboard'];

const $ = (id) => document.getElementById(id);
const statusEl = $('status');

let myId = null; // set once the server has accepted us

// localStorage can be unavailable (private mode), so never let it throw.
const store = {
  get() { try { return localStorage.getItem(STORAGE_KEY); } catch { return null; } },
  set(v) { try { localStorage.setItem(STORAGE_KEY, v); } catch {} },
  clear() { try { localStorage.removeItem(STORAGE_KEY); } catch {} },
};

let shownView = '';
function show(view) {
  for (const v of VIEWS) $(`${v}-view`).hidden = v !== view;
  if (view !== shownView) {
    shownView = view;
    FX.replay($(`${view}-view`), 'view-pop'); // every new screen slides in
  }
  $('me-bar').hidden = !myId || view === 'join';
}

// ---------- Avatar: an icon and a colour, picked when joining ----------

const AVATAR_KEY = 'julefrokost.avatar';
let avatar = (() => {
  try { return JSON.parse(localStorage.getItem(AVATAR_KEY)) || {}; } catch { return {}; }
})();
if (!Avatars.ICONS.some((i) => i.id === avatar.icon)) avatar.icon = Avatars.ICONS[Math.floor(Math.random() * Avatars.ICONS.length)].id;
if (!Avatars.COLORS.some((c) => c.id === avatar.color)) avatar.color = Avatars.COLORS[Math.floor(Math.random() * Avatars.COLORS.length)].id;

function saveAvatar() {
  try { localStorage.setItem(AVATAR_KEY, JSON.stringify(avatar)); } catch {}
}

// The picker: a preview, the colours and the icons. Taken = what the others chose.
function buildPicker(box, onPick) {
  const preview = document.createElement('div');
  preview.className = 'picker-preview';
  const colors = document.createElement('div');
  colors.className = 'picker-colors';
  const icons = document.createElement('div');
  icons.className = 'picker-icons';

  for (const c of Avatars.COLORS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'swatch';
    b.dataset.color = c.id;
    b.title = c.label;
    b.setAttribute('aria-label', c.label);
    b.style.setProperty('--avatar', c.hex);
    b.addEventListener('click', () => { avatar.color = c.id; onPick(); });
    colors.append(b);
  }
  for (const i of Avatars.ICONS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'icon-choice';
    b.dataset.icon = i.id;
    b.title = i.label;
    b.setAttribute('aria-label', i.label);
    b.textContent = i.emoji;
    b.addEventListener('click', () => { avatar.icon = i.id; onPick(); });
    icons.append(b);
  }
  box.replaceChildren(preview, colors, icons);
}

function updatePickers(taken = []) {
  const usedIcons = new Set(taken.map((p) => p.icon));
  for (const box of document.querySelectorAll('.avatar-picker')) {
    const preview = box.querySelector('.picker-preview');
    const label = Avatars.ICONS.find((i) => i.id === avatar.icon)?.label ?? '';
    const colorLabel = Avatars.COLORS.find((c) => c.id === avatar.color)?.label ?? '';
    const badge = Avatars.badge(avatar, 'avatar-xl');
    if (preview.dataset.key !== `${avatar.icon}/${avatar.color}`) {
      preview.dataset.key = `${avatar.icon}/${avatar.color}`;
      const text = document.createElement('span');
      text.textContent = `${label} · ${colorLabel}`;
      preview.replaceChildren(badge, text);
      FX.replay(badge, 'avatar-bounce');
    }
    for (const b of box.querySelectorAll('.swatch')) b.classList.toggle('chosen', b.dataset.color === avatar.color);
    for (const b of box.querySelectorAll('.icon-choice')) {
      b.classList.toggle('chosen', b.dataset.icon === avatar.icon);
      b.classList.toggle('taken', b.dataset.icon !== avatar.icon && usedIcons.has(b.dataset.icon));
      b.style.setProperty('--avatar', Avatars.hex(avatar.color));
    }
  }
}

buildPicker($('join-picker'), () => { saveAvatar(); updatePickers(lastState?.players ?? []); });
buildPicker($('lobby-picker'), () => {
  saveAvatar();
  updatePickers(otherPlayers());
  socket.emit('player:avatar', avatar);
  if (navigator.vibrate) navigator.vibrate(15);
});
updatePickers();

function otherPlayers() {
  return (lastState?.players ?? []).filter((p) => p.id !== myId);
}

let pickingAvatar = false;
$('change-avatar').addEventListener('click', () => {
  pickingAvatar = true;
  updatePickers(otherPlayers());
  show('avatar');
});
$('avatar-done').addEventListener('click', () => {
  pickingAvatar = false;
  show('lobby');
});

function renderMe(me) {
  const key = `${me.icon}/${me.color}/${me.name}`;
  if ($('me-bar').dataset.key === key) return;
  $('me-bar').dataset.key = key;
  const name = document.createElement('b');
  name.textContent = me.name;
  $('me-bar').replaceChildren(Avatars.badge(me, 'avatar-sm'), name);
  const big = Avatars.badge(me, 'avatar-xl avatar-float');
  $('lobby-avatar').replaceChildren(big);
  document.documentElement.style.setProperty('--me', Avatars.hex(me.color));
}

// The QR code on the shared screen has the guest code in it (?code=1234), so a
// guest who scans it only types their name. The code is then kept out of the
// address bar, so it isn't passed on by copying the link.
const urlCode = new URLSearchParams(location.search).get('code');
if (urlCode) {
  $('code').value = urlCode;
  $('code').hidden = true;
  history.replaceState(null, '', location.pathname);
}

const JOIN_ERRORS = {
  'code-wrong': 'Forkert kode. Koden står på den store skærm.',
  closed: 'Spillet er lukket for nye spillere. Spørg spillederen.',
  paused: 'For mange forkerte forsøg. Vent et minut.',
};

function join(payload) {
  socket.emit('player:join', { ...payload, icon: avatar.icon, color: avatar.color }, (res) => {
    if (res.ok) {
      myId = res.playerId;
      store.set(res.playerId);
      $('join-error').hidden = true;
      $('hello').textContent = `Hej ${res.name}!`;
      // The server sends a 'state' right after this, which picks the view.
      return;
    }
    // Unknown id (e.g. the server restarted): ask for a name again.
    leaveLocally();
    if (JOIN_ERRORS[res.reason]) {
      $('join-error').textContent = JOIN_ERRORS[res.reason];
      $('join-error').hidden = false;
    }
    if (res.reason === 'code-wrong') {
      // The code from the QR may be old: let them type the one on the screen.
      $('code').hidden = false;
      $('code').value = '';
      $('code').focus();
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

let lastState = null;

socket.on('state', (state) => {
  lastState = state;
  if (!myId) return;
  const me = state.players.find((p) => p.id === myId);
  if (!me) return;
  renderMe(me);
  if (pickingAvatar && state.phase === 'lobby') {
    // Keep what the others chose up to date while picking.
    avatar = { icon: me.icon, color: me.color };
    updatePickers(otherPlayers());
    return;
  }
  pickingAvatar = false;

  if (['quiz-intro', 'quote-intro', 'challenge-intro', 'guess-intro'].includes(state.phase)) renderIntro(state);
  else if (state.phase === 'finale') renderFinale(state);
  else if (state.phase === 'question') renderQuestion(state);
  else if (state.phase === 'reveal') {
    const q = state.quiz;
    renderReveal(me, state.you.result, q.options[q.answer]);
  } else if (state.phase === 'quote') renderQuote(state);
  else if (state.phase === 'quote-reveal') {
    renderReveal(me, state.you.quote.result, state.quote.reveal.answer);
  } else if (state.phase === 'guess') renderGuess(state);
  else if (state.phase === 'guess-reveal') renderGuessReveal(state, me);
  else if (state.phase.startsWith('challenge-')) renderChallenge(state, me);
  else if (state.phase.startsWith('toplist')) renderToplist(state, me);
  else if (state.phase.startsWith('friends-')) renderFriends(state, me);
  else if (state.phase === 'scoreboard' || state.phase === 'showcase') renderScoreboard(state, me);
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

// ---------- Guessing: type a number ----------

let shownGuess = -1; // so a state update doesn't wipe what the player is typing
let guessUnit = '';

function renderGuess(state) {
  const g = state.guess;
  const sent = state.you.guess.guess;

  $('pg-meta').textContent = `Gæt ${g.index + 1} af ${g.total}`;
  $('pg-text').textContent = g.question;

  if (shownGuess !== g.index) {
    shownGuess = g.index;
    $('pg-input').value = '';
    setGuessUnit('');
  }
  for (const id of ['pg-input', 'pg-units', 'pg-preview', 'pg-send']) $(id).hidden = sent !== null;
  $('pg-locked').hidden = sent === null;
  $('pg-locked').textContent = sent === null ? '' : `Låst: ${sent.valueText}${g.unit ? ` ${g.unit}` : ''}. Venter på de andre…`;
  updateGuessPreview();
  show('guess');
}

// What the phone will send: the typed number plus the chosen tusind/mio/mia.
function guessText() {
  const typed = $('pg-input').value.trim();
  return typed && guessUnit && !/[a-zæøå]\s*$/i.test(typed) ? `${typed} ${guessUnit}` : typed;
}

function setGuessUnit(suffix) {
  guessUnit = suffix;
  for (const btn of $('pg-units').querySelectorAll('button')) btn.classList.toggle('chosen', btn.dataset.suffix === suffix);
  updateGuessPreview();
}

// Shows the number in full, so "636 mio" or "491540784" is easy to check before locking.
function updateGuessPreview() {
  const text = guessText();
  const value = Numbers.parseNumber(text);
  const preview = $('pg-preview');
  if (!text) preview.textContent = '';
  else if (Number.isFinite(value)) preview.textContent = `= ${Numbers.formatNumber(value)}${lastState?.guess?.unit ? ` ${lastState.guess.unit}` : ''}`;
  else preview.textContent = 'Skriv et tal, f.eks. 2,5 eller 1.200';
  preview.classList.toggle('bad', Boolean(text) && !Number.isFinite(value));
}

// The phone waits with the result until the big screen has shown the answer.
let guessRevealKey = '';
let guessRevealAt = 0;
let guessRevealTimer = null;

function renderGuessReveal(state, me) {
  shownGuess = -1;
  const r = state.guess.reveal;
  const key = `${state.guess.index}/${r.answer}`;
  if (guessRevealKey !== key) {
    guessRevealKey = key;
    guessRevealAt = Date.now() + Numbers.revealAnswerDelayMs(r.guesses.length);
    clearTimeout(guessRevealTimer);
    guessRevealTimer = setTimeout(() => {
      if (lastState?.phase === 'guess-reveal') renderGuessReveal(lastState, lastState.players.find((p) => p.id === myId) ?? me);
    }, guessRevealAt - Date.now() + 50);
  }
  if (Date.now() < guessRevealAt) {
    renderInfo(`Gæt ${state.guess.index + 1} af ${state.guess.total}`, 'Kig på skærmen 👀', '', 'Gættene bliver vist et ad gangen…');
    return;
  }
  const mine = state.you.guess;
  const unit = state.guess.unit ? ` ${state.guess.unit}` : '';
  let title = 'For langsom!';
  if (mine.result) title = mine.result.closest ? 'Tættest på! 🎯' : `Nr. ${mine.result.rank} af ${mine.result.of}`;
  const sub = [
    `Svaret: ${r.answerText}${unit}`,
    mine.guess ? `Dit gæt: ${mine.guess.valueText}${unit}` : '',
    `Dine point: ${me.score}`,
  ].filter(Boolean).join(' · ');
  renderInfo(`Gæt ${state.guess.index + 1} af ${state.guess.total}`, title, mine.result ? `+${mine.result.points}` : '', sub);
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
    $('pc-meta').textContent = c.totalRounds > 1 ? `Dyst · runde ${c.round} af ${c.totalRounds}` : 'Dyst';
    title = `Kategori: ${c.category}`;
    sub = mine.answer === null ? 'Skriv din favorit.' : `Låst: “${mine.answer}”. Venter på de andre…`;
  } else {
    $('pc-meta').textContent = `${c.category} · Duel ${c.duelIndex + 1} af ${c.totalDuels}`;
    if (voting && !mine.canVote) {
      title = 'Dit svar er med i denne duel!';
      sub = 'Du kan ikke stemme her. Prøv at se uskyldig ud.';
      if (c.repeat && c[c.repeat].toLowerCase() === mine.answer?.toLowerCase()) sub = 'Det er en ekstra duel, så dit svar spiller ikke om point denne gang.';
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
      title = r.a.votes === r.b.votes ? 'Uafgjort!' : `“${r.a.votes > r.b.votes ? c.a : c.b}” vinder!`;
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
    title = `${mine.team ? 'Jeres tur' : 'Din tur'}! Nævn noget tæt på TOPPEN af listen`;
    sub = fb
      ? `${fb.text} er allerede taget af ${fb.by}. Prøv et andet!`
      : mine.teammates.length
        ? `Bliv enig med ${mine.teammates.join(' og ')}. Det første svar, der sendes, tæller.`
        : 'Tættere på nr. 1 = flere point. Stavefejl gør ikke noget.';
  } else {
    title = `${t.turnBy} gætter…`;
    sub = 'De går efter toppen af listen';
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

let seenMatch = null; // the latest match this phone has already buzzed for

function renderFriends(state, me) {
  const f = state.friends;
  const mine = state.you.friends;
  const intro = state.phase === 'friends-intro';
  const playing = state.phase === 'friends-play';
  const done = state.phase === 'friends-result';
  const fb = mine.feedback;
  const lm = mine.lastMatch;

  $('pf-meta').textContent = 'Bedste venner';
  $('pf-input').hidden = !playing;
  $('pf-send').hidden = !playing;
  $('pf-points').hidden = !done;

  let title = f.prompt;
  let match = '';
  let sub = '';
  if (intro) {
    sub = 'Se reglerne på den store skærm. Når uret starter, skriver du så mange svar, du kan.';
    seenMatch = null;
  } else if (playing) {
    if (lm) match = `💞 Match med ${lm.name}: “${lm.text}”`;
    const stats = `${mine.answers.length} svar · ${mine.matches} ${mine.matches === 1 ? 'match' : 'matches'} · +${mine.gained}`;
    sub = fb?.status === 'repeat' ? `Du har allerede skrevet “${fb.text}”`
      : fb?.status === 'short' ? 'Svaret skal være mindst to tegn langt'
      : fb?.status === 'full' ? 'Du har skrevet rigtig mange svar. Nu må de andre indhente dig!'
      : fb?.status === 'saved' ? `“${fb.text}” er gemt · ${stats}`
      : stats;
  } else if (done) {
    const best = mine.best;
    title = mine.isBest ? 'I er aftenens bedste venner! 💞'
      : best?.friendId ? `Din bedste ven er ${best.friendName} 💞`
      : 'Ingen fælles svar denne gang 🥲';
    match = best?.friendId ? best.words.map((w) => `“${w}”`).join(' · ') : '';
    $('pf-points').textContent = `+${mine.gained}`;
    sub = best?.friendId
      ? `${best.strength} fælles svar · Dine point: ${me.score}`
      : `Dine point: ${me.score}`;
  }

  // Buzz and bounce whenever someone writes the same as you.
  if (playing && lm && seenMatch !== null && lm.seq !== seenMatch) {
    if (navigator.vibrate) navigator.vibrate([40, 30, 80]);
    $('pf-match').classList.remove('pop');
    void $('pf-match').offsetWidth;
    $('pf-match').classList.add('pop');
  }
  if (playing) seenMatch = lm?.seq ?? 0;

  $('pf-title').textContent = title;
  $('pf-match').textContent = match;
  $('pf-sub').textContent = sub;
  $('pf-answers').replaceChildren(
    ...(intro ? [] : mine.answers.slice(0, 15)).map((a) => { // the newest few is enough
      const li = document.createElement('li');
      li.textContent = a.with.length ? `${a.text} 💞 ${a.with.join(', ')}` : a.text;
      if (a.with.length) li.className = 'shared';
      return li;
    })
  );
  show('friends');
}

function renderInfo(meta, title, big, sub) {
  $('pi-meta').textContent = meta;
  if ($('pi-title').textContent !== title) {
    $('pi-title').classList.remove('swap');
    void $('pi-title').offsetWidth;
    $('pi-title').classList.add('swap');
  }
  $('pi-title').textContent = title;
  if (big && $('pi-big').textContent !== big) {
    FX.replay($('pi-big'), 'points-pop');
    if (big.startsWith('+') && big !== '+0') setTimeout(() => FX.burst($('pi-big'), { count: 30 }), 120);
  }
  $('pi-big').textContent = big;
  $('pi-sub').textContent = sub;
  show('info');
}

function renderIntro(state) {
  if (state.phase === 'quiz-intro') {
    renderInfo('Næste runde', 'Quiz! ❓', '', `${state.quiz.total} spørgsmål. Se reglerne på den store skærm. Du svarer her.`);
  } else if (state.phase === 'quote-intro') {
    renderInfo('Næste runde', 'Citater! 💬', '', 'Se reglerne på den store skærm. Du skriver det manglende ord her.');
  } else if (state.phase === 'guess-intro') {
    renderInfo('Næste runde', 'Gætteleg! 🔢', '', `${state.guess.total} spørgsmål, hvor svaret er et tal. Du skriver dit gæt her.`);
  } else {
    const c = state.challenge;
    const title = c.totalRounds > 1 ? `Dyst! ⚔️ Runde ${c.round} af ${c.totalRounds}` : 'Dyst! ⚔️';
    renderInfo('Næste runde', title, '', `Kategori: ${c.category}. Tænk over din favorit, mens reglerne bliver læst op.`);
  }
}

let finaleSeen = false; // so the phone only buzzes once when your place is revealed

function renderFinale(state) {
  const mine = state.you.finale;
  if (!mine.revealed) {
    finaleSeen = false;
    renderInfo('Finalen', 'Spændingen stiger… 🥁', '', 'Kig på den store skærm. Din placering bliver afsløret om lidt.');
    return;
  }
  if (!finaleSeen) {
    finaleSeen = true;
    if (mine.place <= 3) {
      setTimeout(() => FX.burst(null, { count: 90, spread: 1.6 }), 300);
      if (mine.place === 1) setTimeout(() => FX.burst(null, { count: 90, spread: 2 }), 900);
    }
    if (navigator.vibrate) navigator.vibrate(mine.place === 1 ? [100, 60, 100, 60, 300] : [80]);
  }
  const medal = { 1: '🏆', 2: '🥈', 3: '🥉' }[mine.place] ?? '🎄';
  const title = mine.place === 1 ? 'Du vandt! 🏆' : `Du blev nr. ${mine.place}! ${medal}`;
  renderInfo('Finalen', title, `${mine.score} point`, `ud af ${mine.total} spillere. Tak for i aften!`);
}

let revealKey = ''; // celebrate once per answer, not on every update

function renderReveal(me, result, answerText) {
  shownQuote = -1;
  const verdict = !result ? 'slow' : result.correct ? 'good' : 'bad';
  const key = `${lastState?.phase}/${answerText}/${verdict}`;
  if (revealKey !== key) {
    revealKey = key;
    $('reveal-view').dataset.verdict = verdict;
    FX.replay($('pr-verdict'), verdict === 'good' ? 'verdict-good' : 'verdict-bad');
    if (verdict === 'good') setTimeout(() => FX.burst($('pr-verdict'), { count: 50 }), 150);
    if (verdict === 'bad' && navigator.vibrate) navigator.vibrate([40, 40, 40]);
  }
  $('pr-verdict').textContent = !result ? 'For langsom! 🐌' : result.correct ? 'Rigtigt! 🎉' : 'Forkert! ❄️';
  $('pr-points').textContent = result && result.correct ? `+${result.points}` : '';
  $('pr-answer').textContent = `Svar: ${answerText}`;
  $('pr-score').textContent = `Dine point: ${me.score}`;
  show('reveal');
}

function renderScoreboard(state, me) {
  // Your place stays a secret until the finale, unless the game master shows the standings.
  const visible = Boolean(state.settings?.showStandings);
  const rank = state.players.filter((p) => p.score > me.score).length + 1;
  const mid = state.phase === 'showcase'; // a peek in the middle of a game
  $('ps-intro').textContent = mid ? (visible ? 'Lige nu er du' : 'Et kig på stillingen') : visible ? 'Du endte som' : 'Runden er slut';
  $('ps-rank').textContent = visible ? `Nr. ${rank} af ${state.players.length}` : mid ? '👀' : '🤫';
  $('ps-score').textContent = visible ? `${me.score} point` : mid ? 'Kig op på skærmen! Spillet fortsætter om lidt.' : 'Stillingen er hemmelig indtil finalen. Kig op på skærmen!';
  show('scoreboard');
}

// ---------- Inputs ----------

$('join-view').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('name').value.trim();
  const code = $('code').value.trim();
  if (name) join({ name, code });
});

$('quote-view').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('pt-input').value.trim();
  if (!text) return;
  socket.emit('player:quote-answer', text);
  if (navigator.vibrate) navigator.vibrate(30);
});

$('guess-view').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = guessText();
  if (!Number.isFinite(Numbers.parseNumber(text))) return updateGuessPreview();
  socket.emit('player:guess', text, (res) => {
    if (!res.ok) $('pg-preview').textContent = 'Gættet blev ikke modtaget. Prøv igen.';
  });
  if (navigator.vibrate) navigator.vibrate(30);
});

$('pg-input').addEventListener('input', updateGuessPreview);

for (const btn of $('pg-units').querySelectorAll('button')) {
  btn.addEventListener('click', () => {
    setGuessUnit(btn.dataset.suffix);
    $('pg-input').focus();
  });
}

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

$('friends-view').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('pf-input').value.trim();
  if (!text) return;
  socket.emit('player:friends-answer', text);
  $('pf-input').value = '';
  $('pf-input').focus(); // keep the keyboard up for the next answer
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
  FX.replay($('buzz'), 'buzzed');
  FX.burst($('buzz'), { count: 18, spread: 0.6 });
  if (navigator.vibrate) navigator.vibrate(40);
});

$('leave').addEventListener('click', () => {
  socket.emit('player:leave');
  leaveLocally();
});

// Points pop in with a bounce whenever they change.
for (const node of document.querySelectorAll('.points')) {
  new MutationObserver(() => {
    if (node.id !== 'pi-big' && node.textContent) FX.replay(node, 'points-pop');
  }).observe(node, { childList: true, characterData: true, subtree: true });
}
