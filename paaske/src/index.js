// The planning page's server: a Cloudflare Worker behind julebaad.dk/paaske.
//
// The files in public/ are served as they are and hold no private data. All
// data goes through POST /paaske/api/<action>, where <action> must be one of
// the names below. Each checks its input and calls the service layer.

import { createService } from './service.js';
import { hashPassword, verifyPassword, oneTimePassword, newToken, hashToken } from './password.js';
import { ICONS, COLORS, leastUsed } from '../public/paaske/avatars.js';

const COOKIE = 'paaske_login';
const DAY = 86_400_000;
const SESSION_LENGTH = 90 * DAY;
const MAX_WRONG_PASSWORDS = 10;
const LOGIN_PAUSE = 5 * 60_000;

// An error whose text is shown to the person.
class Problem extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// Reading input
// ---------------------------------------------------------------------------

function text(value, label, max, { optional = false, lines = false } = {}) {
  if (value != null && typeof value !== 'string') throw new Problem(`${label} er ikke gyldig.`);
  let clean = (value ?? '').normalize('NFC').trim();
  if (!lines) clean = clean.replace(/\s+/g, ' ');
  if (!clean && !optional) throw new Problem(`${label} mangler.`);
  if (clean.length > max) throw new Problem(`${label} må højst være ${max} tegn.`);
  return clean;
}

function whole(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new Problem(`${label} skal være mellem ${min} og ${max}.`);
  return value;
}

const id = (value) => whole(value, 'Id', 1, Number.MAX_SAFE_INTEGER);

function oneOf(value, allowed) {
  if (!allowed.includes(value)) throw new Problem('Ugyldigt valg.');
  return value;
}

function day(value) {
  const ok = typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value);
  const parsed = ok ? new Date(`${value}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Problem('Datoen er ikke gyldig.');
  return value;
}

function time(value) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Problem('Tidspunktet er ikke gyldigt.');
  return value;
}

function mustChange(changed, message) {
  if (!changed) throw new Problem(message, 409);
}

// ---------------------------------------------------------------------------
// Actions: (service, input, me) => extra data for the reply, or nothing
// ---------------------------------------------------------------------------

const NOT_YOURS = 'Det kan du ikke ændre. Måske har en anden allerede gjort det.';

const actions = {
  hent: () => {},

  skiftFigur: (s, i, me) => s.setAvatar(me.id, oneOf(i.icon, ICONS.map((x) => x.id)), oneOf(i.color, COLORS.map((x) => x.id))),

  stem: (s, i, me) =>
    i.svar === null
      ? s.removeVote(id(i.id), me.id)
      : s.vote(id(i.id), me.id, oneOf(i.svar, ['ja', 'maaske', 'nej'])),
  stemResten: (s, i, me) => s.voteOnRest(me.id, oneOf(i.svar, ['ja', 'maaske', 'nej'])),
  tilfoejDato: async (s, i, me) => mustChange(await s.addDate(day(i.dag), time(i.tid), me.id), 'Den dato og tid er allerede på listen.'),
  fjernDato: async (s, i, me) => mustChange(await s.removeDate(id(i.id), me.id, me.is_admin), 'Du kan kun fjerne dit eget forslag, og kun hvis ingen andre har stemt på det.'),

  tagMad: async (s, i, me) => mustChange(await s.claimFood(id(i.id), me.id), 'Pladsen er lige blevet taget.'),
  slipMad: (s, i, me) => s.releaseFood(id(i.id), me.id),
  tilfoejMad: (s, i, me) => s.addFood(oneOf(i.type, ['mad', 'drikke']), text(i.titel, 'Navnet', 60), whole(i.antal, 'Antal personer', 1, 16), me.id),
  fjernMad: async (s, i, me) => mustChange(await s.removeFood(id(i.id), me.id, me.is_admin), 'Du kan kun fjerne noget, du selv har tilføjet, og som ingen andre har taget.'),

  tilfoejSpil: (s, i, me) => s.addGame(me.id, text(i.titel, 'Navnet', 60), text(i.detaljer, 'Detaljerne', 500, { optional: true, lines: true })),
  retSpil: async (s, i, me) =>
    mustChange(await s.editGame(id(i.id), me.id, me.is_admin, text(i.titel, 'Navnet', 60), text(i.detaljer, 'Detaljerne', 500, { optional: true, lines: true })), NOT_YOURS),
  fjernSpil: async (s, i, me) => mustChange(await s.removeGame(id(i.id), me.id, me.is_admin), NOT_YOURS),

  blivVaert: async (s, i, me) => mustChange(await s.becomeHost(me.id), 'En anden har lige meldt sig som vært.'),
  traekVaert: async (s, i, me) => mustChange(await s.withdrawHost(me.id, me.is_admin), NOT_YOURS),
  retSted: async (s, i, me) =>
    mustChange(await s.editLocation(me.id, me.is_admin, text(i.adresse, 'Adressen', 200, { optional: true }), text(i.info, 'Informationen', 2000, { optional: true, lines: true })), NOT_YOURS),
  tilfoejBehov: async (s, i, me) => mustChange(await s.addNeed(me.id, me.is_admin, text(i.titel, 'Navnet', 60), whole(i.antal, 'Antallet', 1, 200)), NOT_YOURS),
  fjernBehov: async (s, i, me) => mustChange(await s.removeNeed(id(i.id), me.id, me.is_admin), NOT_YOURS),
  lovBehov: async (s, i, me) => {
    const amount = whole(i.antal, 'Antallet', 0, 200);
    if (amount === 0) await s.removePledge(id(i.id), me.id);
    else mustChange(await s.pledge(id(i.id), me.id, amount), 'Så mange mangler der ikke længere.');
  },
};

const adminActions = {
  laasDato: (s, i) => (i.id === null ? s.unlockDate() : s.lockDate(id(i.id))),
  nyKode: async (s, i) => {
    const code = oneTimePassword();
    mustChange(await s.resetPassword(id(i.id), await hashPassword(code)), 'Personen findes ikke.');
    return { kode: code };
  },
  tilfoejPerson: async (s, i) => {
    const name = text(i.navn, 'Navnet', 30);
    const code = oneTimePassword();
    const { users } = await s.readAll();
    mustChange(await s.addUser(name, leastUsed(ICONS, users.map((u) => u.icon)), leastUsed(COLORS, users.map((u) => u.color)), await hashPassword(code)), 'Der er allerede en med det navn.');
    return { kode: code };
  },
};

// ---------------------------------------------------------------------------
// Login
// ---------------------------------------------------------------------------

function cookie(token, maxAge) {
  return `${COOKIE}=${token}; Path=/paaske; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
}

function readToken(request) {
  const match = (request.headers.get('Cookie') ?? '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([0-9a-f]{64})(?:;|$)`));
  return match?.[1] ?? null;
}

async function login(service, input, now) {
  const name = text(input.navn, 'Navnet', 30);
  const password = text(input.kode, 'Koden', 200);
  const user = await service.findUserForLogin(name);
  if (user && user.locked_until > now) throw new Problem('For mange forkerte forsøg. Vent fem minutter, og prøv igen.', 429);
  if (!user || !(await verifyPassword(password, user.password_hash))) {
    if (user) await service.recordFailedLogin(user.id, MAX_WRONG_PASSWORDS, now + LOGIN_PAUSE);
    throw new Problem('Navn eller kode passer ikke.', 401);
  }
  const token = newToken();
  await service.startSession(user.id, await hashToken(token), now + SESSION_LENGTH, now);
  return token;
}

// ---------------------------------------------------------------------------

function reply(body, status = 200, setCookie) {
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (setCookie) headers['Set-Cookie'] = setCookie;
  return Response.json(body, { status, headers });
}

async function pageData(service, me, extra) {
  const who = { id: me.id, admin: me.is_admin === 1 };
  // Until they have chosen a password, people see nothing but that form.
  if (me.must_change) return { mig: { ...who, navn: me.name, skalVaelgeKode: true } };
  return { mig: who, ...(await service.readAll()), ...extra };
}

async function handleApi(request, env, action) {
  // Only our own page may call this: other sites can't send JSON here, and
  // their address in Origin would not match.
  if (request.method !== 'POST') throw new Problem('Kun POST.', 405);
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) throw new Problem('Kun JSON.', 415);
  const origin = request.headers.get('Origin');
  if (origin && new URL(origin).host !== new URL(request.url).host) throw new Problem('Forkert afsender.', 403);

  const body = await request.text();
  if (body.length > 10_000) throw new Problem('For meget tekst.', 413);
  let input;
  try { input = JSON.parse(body); } catch { throw new Problem('Ugyldig JSON.'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Problem('Ugyldig JSON.');

  const service = createService(env.DB);
  const now = Date.now();

  if (action === 'login') {
    const token = await login(service, input, now);
    const me = await service.findSession(await hashToken(token), now);
    return reply(await pageData(service, me), 200, cookie(token, SESSION_LENGTH / 1000));
  }

  const token = readToken(request);
  const tokenHash = token && (await hashToken(token));
  const me = tokenHash && (await service.findSession(tokenHash, now));
  if (!me) throw new Problem('Log ind først.', 401);

  if (action === 'logud') {
    await service.endSession(tokenHash);
    return reply({ ok: true }, 200, cookie('', 0));
  }

  // Each day someone visits, their login is good for another 90 days.
  let renewed;
  if (me.expires_at < now + SESSION_LENGTH - DAY) {
    await service.extendSession(tokenHash, now + SESSION_LENGTH);
    renewed = cookie(token, SESSION_LENGTH / 1000);
  }

  if (me.must_change) {
    if (action === 'vaelgKode') {
      const password = text(input.kode, 'Koden', 200);
      if (password.length < 8) throw new Problem('Koden skal være på mindst 8 tegn.');
      mustChange(await service.chooseFirstPassword(me.id, await hashPassword(password)), NOT_YOURS);
      me.must_change = 0;
    } else if (action !== 'hent') throw new Problem('Vælg din egen kode først.', 403);
    return reply(await pageData(service, me), 200, renewed);
  }

  let handler = Object.hasOwn(actions, action) ? actions[action] : null;
  if (!handler && me.is_admin && Object.hasOwn(adminActions, action)) handler = adminActions[action];
  if (!handler) throw new Problem('Ukendt handling.', 404);

  const result = await handler(service, input, me);
  return reply(await pageData(service, me, result?.kode ? { kode: result.kode } : {}), 200, renewed);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    // Only happens when trying the page locally: on julebaad.dk, / is the game.
    if (pathname === '/') return new Response(null, { status: 302, headers: { Location: '/paaske/' } });
    const action = pathname.match(/^\/paaske\/api\/([A-Za-z]+)$/)?.[1];
    if (!action) return new Response('Siden findes ikke.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
    try {
      return await handleApi(request, env, action);
    } catch (error) {
      if (error instanceof Problem) return reply({ fejl: error.message }, error.status);
      console.error(error);
      return reply({ fejl: 'Noget gik galt. Prøv igen om lidt.' }, 500);
    }
  },
};
