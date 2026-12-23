import { ICONS, COLORS } from './avatars.js';

const $ = (selector) => document.querySelector(selector);
const main = $('#main');
const dialog = $('#dialog');

let data = null; // what the server last sent
let lastJson = '';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

// h('p', { class: 'x', onclick: fn }, 'text', node). Text is never read as HTML.
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key.startsWith('--')) node.style.setProperty(key, value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

const SVG = 'http://www.w3.org/2000/svg';
function shape(viewBox, className, ...paths) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  for (const [d, cls] of paths) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    if (cls) path.setAttribute('class', cls);
    svg.append(path);
  }
  return svg;
}

// One of the drawings in index.html.
function drawing(name, className) {
  const svg = shape('0 0 100 100', className);
  svg.removeAttribute('viewBox');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#${name}`);
  svg.append(use);
  return svg;
}

const person = (id) => data.users.find((u) => u.id === id);
const isMe = (id) => id === data.mig.id;
const isHost = () => isMe(data.party.host_id);
const names = (ids) => new Intl.ListFormat('da').format(ids.map((id) => (isMe(id) ? 'dig' : person(id)?.name ?? '?')));
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function avatar(user, className = '') {
  const icon = ICONS.find((i) => i.id === user?.icon) ?? ICONS[0];
  const color = COLORS.find((c) => c.id === user?.color) ?? COLORS[0];
  return h('span', { class: `avatar ${className}`, '--c': color.hex, title: user?.name }, icon.emoji);
}

const dateOf = (option) => new Date(`${option.day}T12:00:00`);
const dayText = (option) => dateOf(option).toLocaleDateString('da-DK', { day: 'numeric', month: 'long' });
const weekday = (option) => dateOf(option).toLocaleDateString('da-DK', { weekday: 'long' });
const clock = (option) => `kl. ${option.time.replace(':', '.')}`;
const HOLIDAYS = {
  '2027-03-21': 'Palmesøndag', '2027-03-25': 'Skærtorsdag', '2027-03-26': 'Langfredag',
  '2027-03-27': 'Påskelørdag', '2027-03-28': 'Påskedag', '2027-03-29': '2. påskedag',
};

let toastTimer;
function toast(message) {
  // An open dialog covers the page, so the message goes inside it.
  (dialog.open ? dialog : document.body).append($('#toast'));
  $('#toast').textContent = message;
  $('#toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 4500);
}

function confetti(node) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const box = node.getBoundingClientRect();
  const burst = h('div', { class: 'burst', 'aria-hidden': 'true', '--x': `${box.left + box.width / 2}px`, '--y': `${box.top + box.height / 2}px` });
  for (let i = 0; i < 26; i++) {
    const angle = Math.random() * Math.PI * 2;
    const distance = 50 + Math.random() * 110;
    burst.append(h('i', {
      '--c': COLORS[i % COLORS.length].hex,
      '--dx': `${Math.cos(angle) * distance}px`,
      '--dy': `${Math.sin(angle) * distance - 40}px`,
      '--spin': `${Math.random() * 720 - 360}deg`,
    }));
  }
  document.body.append(burst);
  setTimeout(() => burst.remove(), 1300);
}

// ---------------------------------------------------------------------------
// Talking to the server
// ---------------------------------------------------------------------------

async function send(action, input = {}) {
  let response;
  let body;
  try {
    response = await fetch(`/paaske/api/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    });
    body = await response.json();
  } catch {
    throw new Error('Ingen forbindelse. Prøv igen om lidt.');
  }
  if (!response.ok) throw Object.assign(new Error(body.fejl ?? 'Noget gik galt.'), { status: response.status });
  return body;
}

// Do something, then show the page as the server now sees it.
async function act(action, input, { from } = {}) {
  try {
    const reply = await send(action, input);
    if (from) confetti(from);
    show(reply);
    return reply;
  } catch (error) {
    if (error.status === 401) {
      dialog.close();
      showLogin();
    }
    toast(error.message);
    if (error.status === 409) refresh();
    return null;
  }
}

async function refresh() {
  try {
    show(await send('hent'));
  } catch (error) {
    if (error.status === 401) showLogin();
    else if (!data) main.replaceChildren(h('section', { class: 'login' }, h('p', {}, error.message), h('button', { onclick: refresh }, 'Prøv igen')));
  }
}

function show(reply) {
  const { kode, ...next } = reply;
  if (next.mig.skalVaelgeKode) return showChoosePassword(next.mig);
  const json = JSON.stringify(next);
  if (json === lastJson) return;
  lastJson = json;
  data = next;
  render();
}

// ---------------------------------------------------------------------------
// Dialogs
// ---------------------------------------------------------------------------

function openDialog(title, ...content) {
  dialog.replaceChildren(
    h('div', { class: 'dialog-head' },
      h('h2', { id: 'dialog-title' }, title),
      h('button', { class: 'close', type: 'button', 'aria-label': 'Luk', onclick: () => dialog.close() }, '×')),
    ...content,
  );
  if (!dialog.open) dialog.showModal();
}
dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
dialog.addEventListener('close', () => document.body.append($('#toast')));

function field(label, name, props = {}, value = '') {
  const input = props.lines ? h('textarea', { name, rows: props.lines, maxlength: props.maxlength }) : h('input', { name, ...props });
  input.value = value;
  return h('label', { class: 'field' }, h('span', {}, label), input);
}

// `submit` gets the form's values; the dialog closes when it returns something.
function form(button, submit, ...fields) {
  return h('form', {
    onsubmit: async (event) => {
      event.preventDefault();
      const submitter = event.target.querySelector('[type=submit]');
      submitter.disabled = true;
      const done = await submit(Object.fromEntries(new FormData(event.target)));
      submitter.disabled = false;
      if (done) dialog.close();
    },
  }, ...fields, h('button', { type: 'submit' }, button));
}

function confirmDialog(title, text, button, action) {
  openDialog(title, h('p', {}, text), h('div', { class: 'row' },
    h('button', { class: 'danger', onclick: async () => { if (await action()) dialog.close(); } }, button),
    h('button', { class: 'quiet', onclick: () => dialog.close() }, 'Fortryd')));
}

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

function showGate(...content) {
  data = null;
  lastJson = '';
  $('#nav').hidden = true;
  $('#account').replaceChildren();
  $('#crew').replaceChildren(...['chick', 'rabbit', 'lamb'].map((icon, i) => avatar({ icon, color: COLORS[i * 2].id })));
  main.replaceChildren(h('section', { class: 'login' }, ...content));
}

function gateForm(button, action, ...fields) {
  const error = h('p', { class: 'error', role: 'alert' });
  return h('form', {
    onsubmit: async (event) => {
      event.preventDefault();
      const submitter = event.target.querySelector('[type=submit]');
      const values = Object.fromEntries(new FormData(event.target));
      error.textContent = '';
      if ('igen' in values && values.igen !== values.kode) { error.textContent = 'De to koder er ikke ens.'; return; }
      submitter.disabled = true;
      try { show(await send(action, values)); } catch (e) { error.textContent = e.message; }
      submitter.disabled = false;
    },
  }, ...fields, error, h('button', { type: 'submit' }, button));
}

function showLogin() {
  $('#hero-line').textContent = 'Skibet er ladet med æg, sild og snaps.';
  showGate(
    h('h2', {}, 'Kom om bord'),
    gateForm('Log ind', 'login',
      field('Navn', 'navn', { required: true, autocomplete: 'username', autocapitalize: 'words', maxlength: 30 }),
      field('Kode', 'kode', { type: 'password', required: true, autocomplete: 'current-password' })),
    h('p', { class: 'hint' }, 'Første gang bruger du engangskoden, du har fået af Lukas.'),
  );
}

function showChoosePassword(me) {
  $('#hero-line').textContent = `Velkommen om bord, ${me.navn}!`;
  showGate(
    h('h2', {}, 'Vælg din egen kode'),
    h('p', {}, 'Engangskoden virker kun denne ene gang. Vælg en kode på mindst 8 tegn.'),
    gateForm('Gem koden', 'vaelgKode',
      h('input', { type: 'text', name: 'navn', value: me.navn, autocomplete: 'username', hidden: true }),
      field('Ny kode', 'kode', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' }),
      field('Ny kode igen', 'igen', { type: 'password', required: true, minlength: 8, autocomplete: 'new-password' })),
  );
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

const sections = {};

function section(id, title, intro, mascot) {
  const body = h('div', { class: 'body' });
  const introNode = h('p', { class: 'intro' }, intro);
  sections[id] = { body, intro: introNode };
  return h('section', { id, class: 'stop' }, h('div', { class: 'stop-head' }, h('div', {}, h('h2', {}, title), introNode), drawing(mascot, 'mascot')), body);
}

function buildPage() {
  dateCards.clear();
  main.replaceChildren(
    section('dato', 'Hvornår sejler vi?', '', 'chick-shell'),
    section('mad', 'Hvad er der i kabyssen?', '', 'chick'),
    section('spil', 'Hvad laver vi om bord?', 'Tager du et spil eller en leg med? Skriv det her, så alle kan glæde sig.', 'chick-shell'),
    section('sted', 'Hvor lægger vi til?', '', 'chick-diver'),
    h('footer', {},
      drawing('lily', 'lily'), drawing('egg-stripes', 'sunk'), drawing('chick-diver', 'diver'), drawing('egg-dots', 'sunk'), drawing('lily', 'lily tall'),
      h('button', { class: 'hidden-egg', 'aria-label': 'Et gemt påskeæg', onclick: (e) => { confetti(e.currentTarget); toast('Du fandt påskeægget på havets bund!'); } }, '🥚'),
      drawing('egg-band', 'sunk'), drawing('chick-diver', 'diver late'), drawing('lily', 'lily')),
  );
  $('#nav').hidden = false;
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) for (const a of $('#nav').children) a.classList.toggle('here', a.hash === `#${entry.target.id}`);
    }
  }, { rootMargin: '-45% 0px -50%' });
  main.querySelectorAll('.stop').forEach((s) => observer.observe(s));
}

function render() {
  if (!main.querySelector('.stop')) buildPage();
  // Redrawing replaces buttons, so put the keyboard focus back where it was.
  const focused = document.activeElement?.dataset?.key;
  renderHero();
  renderDates();
  renderFood();
  renderGames();
  renderPlace();
  if (focused && !dialog.open) main.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

function ranking() {
  return data.dates.map((option) => {
    const by = (answer) => data.votes.filter((v) => v.option_id === option.id && v.answer === answer).map((v) => v.user_id);
    const [yes, maybe, no] = [by('ja'), by('maaske'), by('nej')];
    return { option, yes, maybe, no, score: yes.length + maybe.length / 2 };
  });
}

function renderHero() {
  const me = person(data.mig.id);
  $('#account').replaceChildren(
    ...(data.mig.admin ? [h('button', { onclick: openAdmin }, 'Deltagere')] : []),
    h('button', { class: 'me', onclick: openProfile, 'aria-label': `${me.name}: din figur og log ud` }, avatar(me)),
  );
  $('#crew').replaceChildren(...data.users.map((u) => avatar(u)));

  const locked = data.dates.find((d) => d.id === data.party.locked_option_id);
  const line = $('#hero-line');
  if (locked) {
    const today = new Date();
    const days = Math.round((Date.parse(locked.day) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000);
    const left = days > 1 ? `Vi sejler om ${days} dage` : days === 1 ? 'Vi sejler i morgen' : days === 0 ? 'Vi sejler i dag!' : 'Tak for turen!';
    line.replaceChildren(h('strong', {}, left), h('br'), `${capital(weekday(locked))} den ${dayText(locked)} ${clock(locked)}`);
  } else {
    const missing = data.dates.filter((d) => !data.votes.some((v) => v.option_id === d.id && isMe(v.user_id))).length;
    line.textContent = missing ? `Du mangler at svare på ${missing} ${missing === 1 ? 'dato' : 'datoer'}.` : 'Du har svaret på alle datoer. Nu venter vi på vinden.';
  }
}

// --- Dates: each is an egg boat, lifted by the votes ---

const dateCards = new Map(); // option id -> its nodes, kept so the water can move

function newDateCard(option) {
  const c = {
    date: h('strong'), when: h('span'), tag: h('span', { class: 'tag' }), crew: h('div', { class: 'mini-crew' }),
    count: h('span', { class: 'count' }), mine: h('span', { class: 'mine' }), buttons: {},
  };
  const boat = h('div', { class: 'mini-boat' },
    shape('0 0 120 60', 'mini-flag', ['M58 6h4v54h-4z', 'mast'], ['M62 6L100 17 62 28Z', 'flag']),
    drawing('chick', 'captain'),
    c.crew,
    shape('0 0 120 52', 'mini-hull',
      ['M3 12L12 3 21 11 31 2 41 11 51 2 60 11 69 2 79 11 89 2 99 11 108 3 117 12C115 38 90 51 60 51S5 38 3 12Z', 'shell'],
      ['M6 22L17 30 28 22 39 30 50 22 61 30 72 22 83 30 94 22 105 30 114 22 111 30 105 37 94 30 83 38 72 30 61 38 50 30 39 38 28 30 17 38 9 30Z', 'band']));
  const tank = h('button', { class: 'tank', type: 'button', 'data-key': `d${option.id}`, onclick: () => openDate(option.id) },
    h('span', { class: 'water' }, boat, h('span', { class: 'ripple' })), h('span', { class: 'when' }, c.date, c.when, c.tag));
  for (const [answer, label] of [['ja', 'Ja'], ['maaske', 'Måske'], ['nej', 'Nej']]) {
    c.buttons[answer] = h('button', {
      type: 'button', class: `vote ${answer}`,
      onclick: (e) => {
        const on = e.currentTarget.getAttribute('aria-pressed') === 'true';
        act('stem', { id: option.id, svar: on ? null : answer }, { from: answer === 'ja' && !on ? e.currentTarget : null });
      },
    }, label);
  }
  c.node = h('article', { class: 'date-card' }, tank, c.count, c.mine, h('div', { class: 'votes', role: 'group', 'aria-label': `Din stemme på ${dayText(option)}` }, ...Object.values(c.buttons)));
  c.tank = tank;
  return c;
}

function renderDates() {
  const { body, intro } = sections.dato;
  const ranked = ranking();
  const best = Math.max(...ranked.map((r) => r.score), 0);
  const leaders = ranked.filter((r) => best > 0 && r.score === best);
  const locked = data.party.locked_option_id;
  intro.textContent = locked
    ? 'Datoen er valgt. Skriv den i kalenderen!'
    : 'Svar på alle datoerne, og sig ja til alle de dage, du kan. Hvert ja løfter båden.';

  if (!body.firstChild) {
    body.append(h('div', { class: 'harbour' }), h('div', { class: 'progress' }), h('button', { class: 'add', 'data-key': 'ny-dato', onclick: openNewDate }, 'Foreslå en anden dato'));
  }
  const harbour = body.firstChild;
  renderProgress(harbour.nextSibling, locked);
  for (const [id, card] of dateCards) {
    if (!data.dates.some((d) => d.id === id)) { card.node.remove(); dateCards.delete(id); }
  }
  ranked.forEach(({ option, yes, maybe, no, score }, index) => {
    let card = dateCards.get(option.id);
    if (!card) dateCards.set(option.id, (card = newDateCard(option)));
    if (harbour.children[index] !== card.node) harbour.insertBefore(card.node, harbour.children[index] ?? null);

    const isLocked = locked === option.id;
    card.date.textContent = dayText(option);
    card.when.textContent = `${weekday(option)} ${clock(option)}`;
    card.tag.textContent = isLocked ? 'Valgt' : [HOLIDAYS[option.day], !locked && best > 0 && score === best && (leaders.length > 1 ? 'Fører, delt' : 'Fører')].filter(Boolean).join(' · ');
    card.node.style.setProperty('--level', score / data.users.length);
    card.node.style.setProperty('--egg', COLORS[option.id % COLORS.length].hex);
    card.node.style.setProperty('--egg2', COLORS[(option.id + 3) % COLORS.length].hex);
    card.node.style.setProperty('--sway', `${-(option.id % 5) * 0.9}s`);
    card.node.classList.toggle('leading', locked ? isLocked : best > 0 && score === best);
    card.node.classList.toggle('locked', isLocked);
    card.node.classList.toggle('passed', Boolean(locked) && !isLocked);
    const shown = yes.length > 5 ? yes.slice(0, 4) : yes;
    card.crew.replaceChildren(...shown.map((id) => avatar(person(id))), ...(yes.length > 5 ? [h('span', { class: 'avatar more' }, `+${yes.length - 4}`)] : []));
    card.count.textContent = `${yes.length} ja, ${maybe.length} måske, ${no.length} nej`;
    card.tank.setAttribute('aria-label', `${dayText(option)}, ${weekday(option)} ${clock(option)}. ${card.count.textContent}. Se hvem.`);
    const mine = data.votes.find((v) => v.option_id === option.id && isMe(v.user_id))?.answer;
    card.mine.textContent = { ja: 'Du kan', maaske: 'Du kan måske', nej: 'Du kan ikke' }[mine] ?? 'Kan du?';
    card.node.dataset.mine = mine ?? 'mangler';
    for (const [answer, button] of Object.entries(card.buttons)) button.setAttribute('aria-pressed', String(answer === mine));
  });
}

// How far you are, and one tap for the dates that are left.
function renderProgress(box, locked) {
  const mine = data.votes.filter((v) => isMe(v.user_id));
  const left = data.dates.length - mine.length;
  const yes = mine.filter((v) => v.answer === 'ja').length;
  box.hidden = Boolean(locked);
  const rest = (svar, label, className) =>
    h('button', { class: className, 'data-key': `rest-${svar}`, onclick: (e) => act('stemResten', { svar }, { from: svar === 'ja' ? e.currentTarget : null }) }, label);
  box.replaceChildren(
    h('p', {}, h('strong', {}, left ? `Du har svaret på ${mine.length} af ${data.dates.length} datoer` : 'Du har svaret på alle datoer'),
      left ? 'Mangler du kun at svare det samme på resten?' : `Du har sagt ja til ${yes} af ${data.dates.length}. Du kan altid ændre dine svar.`),
    ...(left ? [h('div', { class: 'row' }, rest('ja', 'Ja til resten', 'small'), rest('nej', 'Nej til resten', 'quiet small'))] : []));
}

function openDate(id) {
  const { option, yes, maybe, no } = ranking().find((r) => r.option.id === id);
  const answered = new Set([...yes, ...maybe, ...no]);
  const missing = data.users.map((u) => u.id).filter((u) => !answered.has(u));
  const group = (label, ids) => ids.length && h('div', { class: 'who' }, h('h3', {}, `${label} (${ids.length})`),
    h('ul', {}, ids.map((u) => h('li', {}, avatar(person(u)), person(u).name))));
  const locked = data.party.locked_option_id === id;
  const mayRemove = data.mig.admin || (isMe(option.created_by) && [...answered].every(isMe));
  openDialog(`${capital(dayText(option))} ${clock(option)}`,
    ...[group('Kan', yes), group('Måske', maybe), group('Kan ikke', no), group('Har ikke stemt', missing)].filter(Boolean),
    h('div', { class: 'row' }, ...[
      data.mig.admin && h('button', { onclick: async (e) => { if (await act('laasDato', { id: locked ? null : id }, { from: locked ? null : e.currentTarget })) dialog.close(); } }, locked ? 'Åbn afstemningen igen' : 'Vælg denne dato'),
      mayRemove && h('button', { class: 'quiet', onclick: () => confirmDialog('Fjern datoen?', `${capital(dayText(option))} og alle stemmer på den bliver slettet.`, 'Fjern', () => act('fjernDato', { id })) }, 'Fjern datoen'),
    ].filter(Boolean)));
}

function openNewDate() {
  openDialog('Foreslå en dato', form('Tilføj dato', (v) => act('tilfoejDato', v),
    field('Dato', 'dag', { type: 'date', required: true, min: new Date().toISOString().slice(0, 10) }, data.dates.at(-1)?.day),
    field('Tidspunkt', 'tid', { type: 'time', required: true }, '12:00')));
}

// --- Food: every place is an egg in the tray ---

let editingFood = false; // showing the remove buttons

const mayRemoveFood = (item) =>
  data.mig.admin || (isMe(item.created_by) && data.claims.every((c) => c.item_id !== item.id || isMe(c.user_id)));

function renderFood() {
  const { body, intro } = sections.mad;
  const places = data.food.reduce((sum, f) => sum + f.capacity, 0);
  intro.textContent = `Et tomt æg er en ledig plads. ${data.claims.length} af ${places} er taget.`;
  const list = (kind, title) => h('div', { class: 'menu' }, h('h3', {}, title), h('ul', {}, data.food.filter((f) => f.kind === kind).map(foodRow)));
  body.replaceChildren(
    h('div', { class: 'menus' }, list('mad', 'Mad'), list('drikke', 'Drikke')),
    h('div', { class: 'edit-list' },
      h('button', { class: 'add', 'data-key': 'ny-mad', onclick: openNewFood }, 'Tilføj mad eller drikke'),
      data.food.some(mayRemoveFood) && h('button', { class: 'quiet', 'data-key': 'ret-mad', onclick: () => { editingFood = !editingFood; render(); } }, editingFood ? 'Færdig' : 'Fjern noget')),
  );
}

function foodRow(item) {
  const takers = data.claims.filter((c) => c.item_id === item.id).map((c) => c.user_id);
  const mine = takers.includes(data.mig.id);
  const full = takers.length >= item.capacity;
  const removing = editingFood && mayRemoveFood(item);
  const eggs = Array.from({ length: item.capacity }, (_, i) => (takers[i] ? avatar(person(takers[i]), 'egg') : h('span', { class: 'egg empty' })));
  return h('li', { class: full ? 'full' : '' },
    h('div', { class: 'dish' },
      h('span', { class: 'dish-name' }, item.title),
      h('span', { class: 'dish-who' }, takers.length ? capital(names(takers)) : item.capacity === 1 ? '1 person' : `Op til ${item.capacity} personer`)),
    h('div', { class: 'tray', 'aria-hidden': 'true' }, eggs),
    removing ? h('button', { class: 'danger small', 'aria-label': `Fjern ${item.title} fra listen`, onclick: () => confirmDialog('Fjern fra listen?', `${item.title} bliver slettet for alle.`, 'Fjern', () => act('fjernMad', { id: item.id })) }, 'Fjern')
      : mine ? h('button', { class: 'quiet small', 'data-key': `f${item.id}`, 'aria-label': `Slip ${item.title}`, onclick: () => act('slipMad', { id: item.id }) }, 'Slip')
        : full ? h('span', { class: 'taken' }, 'Taget')
          : h('button', { class: 'small', 'data-key': `f${item.id}`, 'aria-label': `Tag ${item.title}`, onclick: (e) => act('tagMad', { id: item.id }, { from: e.currentTarget }) }, 'Tag den'));
}

function openNewFood() {
  openDialog('Tilføj til listen', form('Tilføj', (v) => act('tilfoejMad', { ...v, antal: Number(v.antal) }),
    h('fieldset', { class: 'choice' }, h('legend', {}, 'Hvad er det?'),
      h('label', {}, h('input', { type: 'radio', name: 'type', value: 'mad', checked: true }), 'Mad'),
      h('label', {}, h('input', { type: 'radio', name: 'type', value: 'drikke' }), 'Drikke')),
    field('Navn', 'titel', { required: true, maxlength: 60, placeholder: 'F.eks. rullepølse' }),
    field('Hvor mange personer kan tage den?', 'antal', { type: 'number', min: 1, max: 16, required: true, inputmode: 'numeric' }, 1)));
}

// --- Entertainment ---

function renderGames() {
  sections.spil.body.replaceChildren(
    data.games.length
      ? h('ul', { class: 'games' }, data.games.map((g) => h('li', {},
        h('h3', {}, g.title),
        g.details && h('p', { class: 'details' }, g.details),
        h('p', { class: 'by' }, avatar(person(g.user_id)), `${isMe(g.user_id) ? 'Du' : person(g.user_id).name} tager det med`),
        (isMe(g.user_id) || data.mig.admin) && h('div', { class: 'row' },
          h('button', { class: 'quiet small', 'data-key': `s${g.id}`, onclick: () => openGame(g) }, 'Ret'),
          h('button', { class: 'quiet small', onclick: () => confirmDialog('Fjern spillet?', `${g.title} bliver slettet.`, 'Fjern', () => act('fjernSpil', { id: g.id })) }, 'Fjern')))))
      : h('div', { class: 'empty-note' }, drawing('chick-shell', 'mascot'), 'Ingen har meldt et spil ind endnu. Æggetrilning tæller også.'),
    h('button', { class: 'add', 'data-key': 'nyt-spil', onclick: () => openGame() }, 'Jeg tager et spil med'),
  );
}

function openGame(game) {
  openDialog(game ? 'Ret spillet' : 'Jeg tager et spil med', form(game ? 'Gem' : 'Tilføj', (v) => act(game ? 'retSpil' : 'tilfoejSpil', { ...v, id: game?.id }),
    field('Spil eller leg', 'titel', { required: true, maxlength: 60 }, game?.title),
    field('Detaljer, hvis du vil', 'detaljer', { lines: 4, maxlength: 500 }, game?.details)));
}

// --- Location, needs and general information ---

function renderPlace() {
  const { body, intro } = sections.sted;
  const { host_id: hostId, address, info } = data.party;
  const mayEdit = isHost() || data.mig.admin;
  intro.textContent = hostId ? 'Her er havnen, og det, vi skal have med.' : 'Vi mangler en havn. Har du plads til os alle?';

  const place = h('div', { class: 'panel port' }, ...(hostId
    ? [h('p', { class: 'by' }, avatar(person(hostId)), isHost() ? 'Du er vært' : `${person(hostId).name} er vært`),
      h('h3', {}, address || 'Adressen kommer snart'),
      address && h('a', { href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Vis på kort')]
    : [h('h3', {}, 'Hvem lægger hus til?'), h('p', {}, 'Værten skriver adressen og en liste over det, der mangler, så andre kan tage det med.'),
      h('button', { 'data-key': 'vaert', onclick: () => confirmDialog('Vil du være vært?', `Så holder vi frokosten hos dig, og der kommer op til ${data.users.length} personer.`, 'Ja, kom an', () => act('blivVaert')) }, 'Jeg vil gerne være vært')]
  ).filter(Boolean),
  mayEdit && h('div', { class: 'row' }, h('button', { class: 'small', 'data-key': 'ret-sted', onclick: openPlace }, 'Ret adresse og information'),
    hostId && h('button', { class: 'quiet small', onclick: () => confirmDialog('Træk værtskabet tilbage?', 'Adressen bliver slettet. Listen over det, der mangler, bliver stående.', 'Træk tilbage', () => act('traekVaert')) }, isHost() ? 'Jeg kan ikke alligevel' : 'Fjern værten')));

  const infoPanel = h('div', { class: 'panel' }, h('h3', {}, 'Godt at vide'), h('p', { class: 'details' }, info || 'Der er ikke skrevet noget endnu. Her kommer praktisk info som parkering, sovepladser og hvornår vi skal hjem.'));

  const needs = h('div', { class: 'panel needs' }, h('h3', {}, 'Det mangler vi'),
    data.needs.length ? h('ul', {}, data.needs.map((n) => needRow(n, mayEdit)))
      : h('p', {}, hostId ? 'Der mangler ikke noget lige nu.' : 'Når vi har en vært, kommer listen over borde, stole, glas og andet her.'),
    mayEdit && h('button', { class: 'small', 'data-key': 'nyt-behov', onclick: openNeed }, 'Tilføj noget, der mangler'));

  body.replaceChildren(h('div', { class: 'place' }, place, infoPanel, needs));
}

function needRow(need, mayEdit) {
  const pledges = data.pledges.filter((p) => p.need_id === need.id);
  const covered = pledges.reduce((sum, p) => sum + p.amount, 0);
  const mine = pledges.find((p) => isMe(p.user_id))?.amount ?? 0;
  const left = need.amount - covered;
  const set = (antal) => act('lovBehov', { id: need.id, antal });
  return h('li', {},
    h('div', { class: 'need-top' }, h('strong', {}, `${need.amount} × ${need.title}`), h('span', {}, left ? `Mangler ${left}` : 'Klaret'),
      mayEdit && h('button', { class: 'remove', 'aria-label': `Fjern ${need.title}`, onclick: () => confirmDialog('Fjern fra listen?', `${need.title} bliver slettet for alle.`, 'Fjern', () => act('fjernBehov', { id: need.id })) }, '×')),
    h('div', { class: 'bar', role: 'img', 'aria-label': `${covered} af ${need.amount}` }, h('i', { '--done': covered / need.amount })),
    h('div', { class: 'need-bottom' },
      h('span', {}, pledges.map((p) => `${isMe(p.user_id) ? 'Du' : person(p.user_id).name}: ${p.amount}`).join(', ')),
      h('div', { class: 'stepper' }, h('span', {}, 'Jeg tager'),
        h('button', { 'data-key': `n${need.id}-`, 'aria-label': 'En færre', disabled: mine === 0, onclick: () => set(mine - 1) }, '−'),
        h('output', {}, mine),
        h('button', { 'data-key': `n${need.id}+`, 'aria-label': 'En mere', disabled: left === 0, onclick: () => set(mine + 1) }, '+'))));
}

function openPlace() {
  openDialog('Sted og information', form('Gem', (v) => act('retSted', v),
    field('Adresse', 'adresse', { maxlength: 200, autocomplete: 'street-address' }, data.party.address),
    field('Godt at vide', 'info', { lines: 7, maxlength: 2000 }, data.party.info)));
}

function openNeed() {
  openDialog('Hvad mangler der?', form('Tilføj', (v) => act('tilfoejBehov', { ...v, antal: Number(v.antal) }),
    field('Ting', 'titel', { required: true, maxlength: 60, placeholder: 'F.eks. klapstole' }),
    field('Hvor mange?', 'antal', { type: 'number', min: 1, max: 200, required: true, inputmode: 'numeric' }, 1)));
}

// --- You, and the admin's list of people ---

function openProfile() {
  const me = person(data.mig.id);
  const pick = (list, name, draw) => h('fieldset', { class: 'picks' }, h('legend', {}, name === 'icon' ? 'Figur' : 'Farve'),
    list.map((x) => h('label', {}, h('input', { type: 'radio', name, value: x.id, checked: x.id === me[name], 'aria-label': x.label }), draw(x))));
  openDialog(me.name,
    form('Gem', (v) => act('skiftFigur', v),
      pick(ICONS, 'icon', (x) => h('span', { class: 'avatar' }, x.emoji)),
      pick(COLORS, 'color', (x) => h('span', { class: 'avatar', '--c': x.hex }))),
    h('button', { class: 'quiet', onclick: async () => { try { await send('logud'); } catch (e) { return toast(e.message); } dialog.close(); showLogin(); } }, 'Log ud'));
}

function showCode(name, code) {
  openDialog(`Engangskode til ${name}`, h('p', { class: 'code' }, code), h('p', {}, 'Koden vises kun nu. Send den til personen, som så vælger sin egen.'),
    h('button', { onclick: async () => { try { await navigator.clipboard.writeText(code); toast('Koden er kopieret.'); } catch { toast('Kunne ikke kopiere. Marker koden, og kopier den selv.'); } } }, 'Kopier koden'));
}

function openAdmin() {
  openDialog('Deltagere',
    h('ul', { class: 'people' }, data.users.map((u) => h('li', {}, avatar(u), h('span', {}, u.name, u.must_change ? h('small', {}, 'Har ikke logget ind endnu') : ''),
      !isMe(u.id) && h('button', { class: 'quiet small', onclick: () => confirmDialog(`Ny kode til ${u.name}?`, 'Den gamle kode holder op med at virke, og personen bliver logget ud.', 'Lav ny kode', async () => {
        const reply = await act('nyKode', { id: u.id });
        if (reply) showCode(u.name, reply.kode);
      }) }, 'Ny kode')))),
    form('Tilføj person', async (v) => { const reply = await act('tilfoejPerson', v); if (reply) showCode(v.navn, reply.kode); }, field('Ny deltager', 'navn', { required: true, maxlength: 30 })));
}

// ---------------------------------------------------------------------------

refresh();
// Pick up what others have done.
setInterval(() => { if (data && !document.hidden) refresh(); }, 30_000);
document.addEventListener('visibilitychange', () => { if (data && !document.hidden) refresh(); });
