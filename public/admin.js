// Game master's phone: runs the game. The TV only shows it.
// Unlocked with the admin PIN, which is remembered on this phone.
const socket = io();
keepConnected(socket); // reconnect right away after a network change (reconnect.js)
const PIN_KEY = 'julefrokost.adminPin';
// The games in the lobby: every button the same size, with an icon.
const ROUND_BUTTONS = {
  quiz: ['❓', 'Quiz'],
  quotes: ['💬', 'Citater'],
  challenge: ['⚔️', 'Dyst'],
  toplist: ['📋', 'Toplister'],
  friends: ['💞', 'Bedste venner'],
  guess: ['🔢', 'Gætteleg'],
  finale: ['🏆', 'Kår vinderen'],
};

const $ = (id) => document.getElementById(id);

// localStorage can be unavailable (private mode), so never let it throw.
const store = {
  get() { try { return localStorage.getItem(PIN_KEY); } catch { return null; } },
  set(v) { try { localStorage.setItem(PIN_KEY, v); } catch {} },
  clear() { try { localStorage.removeItem(PIN_KEY); } catch {} },
};

let unlocked = false;
let phase = 'lobby';
let deadline = 0; // local clock time when the current timer runs out

function show(view) {
  $('login-view').hidden = view !== 'login';
  $('panel-view').hidden = view !== 'panel';
}

function login(pin) {
  socket.emit('admin:login', pin, (res) => {
    if (res.ok) {
      store.set(pin);
      unlocked = true;
      $('login-error').hidden = true;
      show('panel');
      return;
    }
    unlocked = false;
    store.clear();
    $('login-error').textContent =
      res.reason === 'paused' ? 'For mange forkerte forsøg. Vent et minut.' : 'Forkert PIN. Prøv igen.';
    $('login-error').hidden = false;
    show('login');
  });
}

// Fires on first connect and on every reconnect (phone unlocked, Wi-Fi back).
socket.on('connect', () => {
  $('status').textContent = '';
  const pin = store.get();
  if (pin) login(pin);
  else show('login');
});

socket.on('disconnect', () => {
  $('status').textContent = 'Forbindelsen røg – forbinder igen…';
});

socket.on('state', (state) => {
  if (!unlocked) return;
  render(state);
  renderSettings(state.settings);
});

// ---------- Standings and music (settings for the shared screen) ----------

let settings = null;
let volumeTimer = 0;

function renderSettings(s) {
  if (!s) return;
  settings = s;
  $('ad-standings').textContent = s.showStandings ? 'Skjul stillingen' : 'Vis stillingen mellem runderne';
  $('ad-standings-state').textContent = s.showStandings
    ? 'Stillingen vises på skærmen og telefonerne efter hver runde.'
    : 'Stillingen er hemmelig indtil finalen. Efter hver runde står der bare, at runden er slut.';
  $('ad-music').textContent = s.music ? 'Sluk musikken' : 'Tænd musikken';
  // Don't move the slider under the finger while it is being dragged.
  if (document.activeElement !== $('ad-volume')) $('ad-volume').value = s.musicVolume;
  $('ad-volume').disabled = !s.music;
}

$('ad-standings').addEventListener('click', () => {
  if (settings) socket.emit('host:settings', { showStandings: !settings.showStandings });
});

$('ad-music').addEventListener('click', () => {
  if (settings) socket.emit('host:settings', { music: !settings.music });
});

$('ad-volume').addEventListener('input', () => {
  clearTimeout(volumeTimer);
  const musicVolume = Number($('ad-volume').value);
  volumeTimer = setTimeout(() => socket.emit('host:settings', { musicVolume }), 80);
});

// Sent once logged in, and again whenever the code or open/closed changes.
let joinOpen = true;
socket.on('join-info', ({ url, code, open }) => {
  joinOpen = open;
  $('ad-url').textContent = url.replace(/^https?:\/\//, '');
  $('ad-code').textContent = code;
  $('ad-join-state').textContent = open
    ? 'Nye spillere kan være med (QR-koden på skærmen har koden i sig).'
    : 'Lukket: ingen nye spillere kan være med. Spillere der allerede er med kan stadig komme ind igen.';
  $('ad-toggle-join').textContent = open ? 'Luk for nye spillere' : 'Åbn for nye spillere';
});

$('ad-toggle-join').addEventListener('click', () => {
  socket.emit('host:set-join-open', !joinOpen);
});

$('ad-new-code').addEventListener('click', () => {
  if (confirm('Lav en ny gæstekode? Spillere der allerede er med bliver i spillet. Nye skal bruge den nye kode/QR.')) {
    socket.emit('host:new-code');
  }
});

// ---------- What is happening right now, and what the big button does ----------

// The button that ends a round: the standings only show if the game master chose so.
function endLabel(state) {
  return state.settings?.showStandings ? 'Vis stillingen' : 'Afslut runden';
}

// The button before a showcase: a peek at the standings in the middle of a long game.
function showcaseLabel(state) {
  return state.settings?.showStandings ? 'Vis stillingen' : 'Kig på stillingen 👀';
}

function describe(state) {
  const p = state.phase;
  const online = state.players.filter((pl) => pl.connected).length;

  if (p === 'lobby') {
    return { round: 'Lobby', title: 'Vælg en runde', detail: `${online} ${online === 1 ? 'spiller er' : 'spillere er'} med` };
  }
  if (p === 'scoreboard') {
    const leader = [...state.players].sort((a, b) => b.score - a.score)[0];
    const show = state.settings?.showStandings;
    return {
      round: show ? 'Stillingen' : 'Runden er slut',
      title: !show ? 'Stillingen er hemmelig 🤫' : leader ? `${leader.name} fører med ${leader.score}` : 'Stillingen',
      detail: state.settings?.showStandings
        ? 'Stillingen vises på skærmen.'
        : 'Tryk "Vis stillingen mellem runderne" længere nede, hvis du vil se den.',
    };
  }

  if (p === 'showcase') {
    return {
      round: state.showcase?.label || 'Et kig på stillingen',
      title: state.settings?.showStandings ? 'Stillingen vises på skærmen' : 'Et kig på stillingen 👀',
      detail: 'Spillet fortsætter, når du trykker.',
      next: 'Fortsæt spillet',
    };
  }

  if (p === 'quiz-intro') {
    return { round: 'Quiz', title: `${state.quiz.total} spørgsmål`, detail: 'Reglerne vises på skærmen.', next: 'Start første spørgsmål' };
  }
  if (p === 'quote-intro') {
    return { round: 'Citater', title: `${state.quote.total} citater`, detail: 'Reglerne vises på skærmen.', next: 'Start første citat' };
  }
  if (p === 'guess-intro') {
    return { round: 'Gætteleg', title: `${state.guess.total} spørgsmål`, detail: 'Reglerne vises på skærmen.', next: 'Start første spørgsmål' };
  }
  if (p === 'guess' || p === 'guess-reveal') {
    const g = state.guess;
    const open = p === 'guess';
    const best = g.reveal?.guesses.find((x) => x.closest);
    return {
      round: `Gætteleg · ${g.index + 1} af ${g.total}`,
      title: g.question,
      detail: open
        ? `${g.answeredIds.length} af ${online} har gættet`
        : `Svar: ${g.reveal.answerText}${g.unit ? ` ${g.unit}` : ''}${best ? ` · tættest: ${best.name}` : ''}`,
      next: open ? 'Afslør nu' : g.index === g.total - 1 ? endLabel(state) : g.showcaseNext ? showcaseLabel(state) : 'Næste spørgsmål',
      remainingMs: open ? g.remainingMs : null,
    };
  }
  if (p === 'challenge-intro') {
    const c = state.challenge;
    const round = c.totalRounds > 1 ? `Dyst · runde ${c.round} af ${c.totalRounds}` : 'Dyst';
    return { round, title: `Kategori: ${c.category}`, detail: 'Reglerne vises på skærmen.', next: 'Åbn for svar' };
  }
  if (p === 'finale') {
    const f = state.finale;
    const winners = f.entries.filter((e) => e.place === 1).map((e) => e.name);
    return {
      round: 'Finalen',
      title: f.done ? `Vinder: ${winners.join(' & ')} 🏆` : 'Kåring af vinderen',
      detail: f.done ? 'Konfetti! Tryk for at gå tilbage til lobbyen.' : `${f.entries.length} af ${f.playerCount} placeringer afsløret`,
      next: f.done ? 'Tilbage til lobbyen'
        : f.nextStage === 'rest' ? 'Vis resten af stillingen'
        : f.nextStage === 1 ? 'Afslør vinderen! 🥁'
        : `Afslør ${f.nextStage}. pladsen`,
    };
  }

  if (p === 'question' || p === 'reveal') {
    const q = state.quiz;
    const open = p === 'question';
    return {
      round: `Quiz · spørgsmål ${q.index + 1} af ${q.total}`,
      title: q.text,
      detail: open ? `${q.answeredIds.length} af ${online} har svaret` : `Svar: ${q.options[q.answer]}`,
      next: open ? 'Afslør nu' : q.index === q.total - 1 ? endLabel(state) : q.showcaseNext ? showcaseLabel(state) : 'Næste spørgsmål',
      remainingMs: open ? q.remainingMs : null,
    };
  }

  if (p === 'quote' || p === 'quote-reveal') {
    const q = state.quote;
    const open = p === 'quote';
    return {
      round: `Citater · ${q.index + 1} af ${q.total}`,
      title: `${q.before}_____${q.after}`,
      detail: open ? `${q.answeredIds.length} af ${online} har svaret` : `Svar: ${q.reveal.answer}`,
      next: open ? 'Afslør nu' : q.index === q.total - 1 ? endLabel(state) : 'Næste citat',
      remainingMs: open ? q.remainingMs : null,
    };
  }

  if (p.startsWith('challenge-')) {
    const c = state.challenge;
    const isLast = c.duelIndex === c.totalDuels - 1;
    const lastRound = c.round === c.totalRounds;
    const inRound = c.totalRounds > 1 ? ` · runde ${c.round} af ${c.totalRounds}` : '';
    if (p === 'challenge-write') {
      return {
        round: `Dyst${inRound}`,
        title: `Kategori: ${c.category}`,
        detail: `${c.answeredIds.length} af ${online} har svaret`,
        next: 'Luk for svar',
        remainingMs: c.remainingMs,
      };
    }
    if (p === 'challenge-vote') {
      return {
        round: `Dyst${inRound} · duel ${c.duelIndex + 1} af ${c.totalDuels}`,
        title: `${c.a} mod ${c.b}` + (c.extra ? ' (det ene er husets bud)' : ''),
        detail: `${c.votedIds.length} af ${c.voterCount} har stemt`,
        next: 'Luk afstemningen',
        remainingMs: c.remainingMs,
      };
    }
    const r = c.result;
    return {
      round: `Dyst${inRound} · duel ${c.duelIndex + 1} af ${c.totalDuels}`,
      title: r.a.votes === r.b.votes ? 'Uafgjort!' : `${r.a.votes > r.b.votes ? c.a : c.b} vinder`,
      detail: `${c.a}: ${r.a.points} · ${c.b}: ${r.b.points}` + (c.repeat ? ` (ekstra duel: “${c[c.repeat]}” spiller ikke om point)` : '') +
        (c.house ? ` (“${c[c.house]}” er husets bud)` : ''),
      next: !isLast ? 'Næste duel' : lastRound ? endLabel(state) : showcaseLabel(state),
    };
  }

  if (p.startsWith('toplist')) {
    const t = state.toplist;
    const base = { round: `Toplister · kategori ${t.index + 1} af ${t.total}`, title: t.title };
    const isLast = t.index === t.total - 1;
    const speed = t.mode === 'speed';
    if (p === 'toplist-intro') {
      return { ...base, detail: 'Reglerne vises på skærmen.', next: speed ? 'Start uret' : 'Start første tur' };
    }
    if (p === 'toplist-teams') return { ...base, detail: 'Holdene vises på skærmen.', next: 'Start spillet' };
    if (p === 'toplist-speed') {
      return { ...base, detail: `${t.found} af ${t.entryCount} fundet`, next: 'Afslør resten', remainingMs: t.remainingMs };
    }
    if (p === 'toplist-turn') {
      return {
        ...base,
        detail: `Tur ${t.turnNumber} af ${t.turnCount} · ${t.turnBy} gætter`,
        next: 'Spring turen over',
        remainingMs: t.remainingMs,
      };
    }
    if (p === 'toplist-result') {
      const r = t.result;
      const detail = r.timedOut
        ? `${r.by} løb tør for tid`
        : r.rank === null
          ? `${r.by}: “${r.text}” er ikke på listen`
          : `${r.by}: ${r.text} er nr. ${r.rank} (+${r.points})`;
      return { ...base, detail, next: t.turnNumber >= t.turnCount ? 'Vis hele listen' : 'Næste tur' };
    }
    return { ...base, detail: `${t.found} af ${t.entryCount} fundet`, next: isLast ? endLabel(state) : t.showcaseNext ? showcaseLabel(state) : 'Næste kategori' };
  }

  if (p.startsWith('friends-')) {
    const f = state.friends;
    const base = { round: 'Bedste venner', title: f.prompt };
    if (p === 'friends-intro') return { ...base, detail: 'Reglerne vises på skærmen.', next: 'Start uret' };
    if (p === 'friends-play') {
      const answers = Object.values(f.answerCounts).reduce((a, b) => a + b, 0);
      const matches = f.links.reduce((a, l) => a + l.strength, 0);
      return { ...base, detail: `${answers} svar · ${matches} matches`, next: 'Stop nu', remainingMs: f.remainingMs };
    }
    const best = f.result.best;
    return {
      ...base,
      detail: best ? `Bedste venner: ${best.aName} & ${best.bName} (${best.strength})` : 'Ingen fælles svar',
      next: endLabel(state),
    };
  }

  return { round: '', title: p, detail: '' };
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function render(state) {
  phase = state.phase;
  const d = describe(state);
  $('ad-round').textContent = d.round;
  $('ad-title').textContent = d.title;
  $('ad-detail').textContent = d.detail;

  $('ad-next').hidden = !d.next;
  $('ad-next').textContent = d.next ?? '';
  deadline = d.remainingMs != null ? performance.now() + d.remainingMs : 0;

  const inLobby = phase === 'lobby';
  $('ad-start').hidden = !inLobby;
  if (inLobby) {
    $('ad-start').replaceChildren(
      ...state.availableRounds.map((name) => {
        const [icon, label] = ROUND_BUTTONS[name] ?? ['🎲', name];
        const btn = el('button', name === 'finale' ? 'game-card finale-card' : 'game-card');
        btn.append(el('span', 'game-icon', icon), el('b', '', label));
        btn.type = 'button';
        btn.addEventListener('click', () => startRound(name));
        return btn;
      })
    );
  } else {
    $('ad-error').hidden = true;
  }
  $('ad-lobby').hidden = inLobby;
  $('ad-lobby').className = phase === 'scoreboard' ? '' : 'secondary';

  // Players, best score first, or by name while the standings are secret
  // (the game master is often playing too). Kicking asks first: it can't be undone.
  const showScores = Boolean(state.settings?.showStandings);
  const ranked = [...state.players].sort((a, b) =>
    showScores ? b.score - a.score : a.name.localeCompare(b.name, 'da'));
  const online = ranked.filter((p) => p.connected).length;
  $('ad-count').textContent = `Spillere · ${online} online${ranked.length > online ? `, ${ranked.length - online} væk` : ''}`;
  $('ad-players').replaceChildren(
    ...ranked.map((p) => {
      const li = el('li', p.connected ? '' : 'offline');
      li.append(Avatars.badge(p, 'avatar-sm'), el('span', 'admin-player-name', p.name), el('span', 'admin-player-score', showScores ? p.score : ''));
      const kick = el('button', 'quiet', '✕');
      kick.type = 'button';
      kick.title = `Fjern ${p.name}`;
      kick.addEventListener('click', () => {
        if (confirm(`Fjern ${p.name} fra spillet? Pointene forsvinder.`)) socket.emit('host:kick', p.id);
      });
      li.append(kick);
      return li;
    })
  );
}

function tickTimer() {
  const left = deadline ? Math.max(0, deadline - performance.now()) : 0;
  const s = Math.ceil(left / 1000);
  $('ad-timer').textContent = deadline ? `⏱ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '';
  requestAnimationFrame(tickTimer);
}
tickTimer();

// ---------- Buttons ----------

function startRound(name) {
  $('ad-error').hidden = true;
  socket.emit('host:start-round', name, (res) => {
    if (res && !res.ok) {
      $('ad-error').textContent = res.reason;
      $('ad-error').hidden = false;
    }
  });
  if (navigator.vibrate) navigator.vibrate(30);
}

// A short pause after each press, so a double tap doesn't skip a step.
$('ad-next').addEventListener('click', () => {
  socket.emit('host:next');
  if (navigator.vibrate) navigator.vibrate(30);
  $('ad-next').disabled = true;
  setTimeout(() => { $('ad-next').disabled = false; }, 700);
});

$('ad-lobby').addEventListener('click', () => {
  if (phase !== 'scoreboard' && !confirm('Afbryd runden og gå tilbage til lobbyen?')) return;
  socket.emit('host:to-lobby');
});

$('ad-reset').addEventListener('click', () => {
  if (confirm('Sæt alle spilleres point til 0?')) socket.emit('host:reset-scores');
});

$('ad-logout').addEventListener('click', () => {
  store.clear();
  location.reload();
});

$('login-view').addEventListener('submit', (e) => {
  e.preventDefault();
  const pin = $('pin').value.trim();
  if (pin) login(pin);
});
