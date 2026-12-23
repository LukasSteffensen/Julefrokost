// Runs the real server code against a fresh local D1 database.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { getPlatformProxy } from 'wrangler';
import worker from '../src/index.js';
import { hashPassword } from '../src/password.js';

let platform;
let env;

before(async () => {
  platform = await getPlatformProxy({ persist: false });
  env = { DB: platform.env.DB };
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).sort()) {
    const sql = readFileSync(new URL(file, dir), 'utf8').replace(/--.*$/gm, '');
    for (const statement of sql.split(';')) if (statement.trim()) await env.DB.prepare(statement).run();
  }
  for (const [name, admin] of [['Lukas', 1], ['Emma', 0], ['Bro', 0]]) {
    await env.DB.prepare(`INSERT INTO users (name, icon, color, password_hash, is_admin) VALUES (?, 'egg', 'sky', ?, ?)`)
      .bind(name, await hashPassword(`engang-${name}`), admin).run();
  }
});
after(() => platform.dispose());

function person() {
  let cookie = '';
  const call = async (action, input = {}, headers = {}) => {
    const response = await worker.fetch(new Request(`https://julebaad.dk/paaske/api/${action}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers }, body: JSON.stringify(input),
    }), env);
    const set = response.headers.get('Set-Cookie');
    if (set) cookie = set.split(';')[0];
    return { status: response.status, setCookie: set, ...(await response.json()) };
  };
  return call;
}
async function loggedIn(name) {
  const call = person();
  const first = await call('login', { navn: name, kode: `engang-${name}` });
  if (first.status === 200) await call('vaelgKode', { kode: `min-kode-${name}` });
  else assert.equal((await call('login', { navn: name, kode: `min-kode-${name}` })).status, 200);
  return call;
}

test('the bare local address leads to the page', async () => {
  const response = await worker.fetch(new Request('http://localhost:8787/'), env);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), '/paaske/');
});

test('nothing is shown without a login', async () => {
  const call = person();
  for (const action of ['hent', 'stem', 'nyKode', 'findesIkke']) {
    const r = await call(action);
    assert.equal(r.status, 401);
    assert.equal(r.users, undefined);
  }
});

test('a one-time password only opens the choose-a-password step', async () => {
  const call = person();
  const r = await call('login', { navn: 'emma', kode: 'engang-Emma' });
  assert.equal(r.status, 200);
  assert.equal(r.mig.skalVaelgeKode, true);
  assert.equal(r.users, undefined);
  assert.match(r.setCookie, /Max-Age=7776000; HttpOnly; Secure; SameSite=Lax/);
  assert.equal((await call('tagMad', { id: 1 })).status, 403);
  assert.equal((await call('vaelgKode', { kode: 'kort' })).status, 400);
  assert.equal((await call('vaelgKode', { kode: 'min-kode-Emma' })).users.length, 3);
  assert.equal((await person()('login', { navn: 'Emma', kode: 'engang-Emma' })).status, 401);
  const all = await call('hent');
  assert.doesNotMatch(JSON.stringify(all), /password|hash/);
});

test('a one-person dish goes to one person, even at the same moment', async () => {
  const [emma, bro] = [await loggedIn('Emma'), await loggedIn('Bro')];
  const results = await Promise.all([emma('tagMad', { id: 1 }), bro('tagMad', { id: 1 })]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  assert.equal((await emma('hent')).claims.filter((c) => c.item_id === 1).length, 1);
  assert.equal((await emma('tagMad', { id: 6 })).status, 200);
  assert.equal((await bro('tagMad', { id: 6 })).status, 200);
});

test('dates: vote, change, withdraw, add, lock', async () => {
  const [emma, lukas] = [await loggedIn('Emma'), await loggedIn('Lukas')];
  const start = await emma('hent');
  assert.equal(start.dates.length, 8);
  assert.ok(start.dates.every((d) => new Date(`${d.day}T00:00Z`).getUTCDay() === 6));
  await emma('stem', { id: 4, svar: 'ja' });
  assert.equal((await emma('stem', { id: 4, svar: 'nej' })).votes.length, 1);
  assert.equal((await emma('stem', { id: 4, svar: null })).votes.length, 0);
  await emma('stem', { id: 2, svar: 'ja' });
  const rest = (await emma('stemResten', { svar: 'nej' })).votes;
  assert.equal(rest.length, 8);
  assert.deepEqual(rest.filter((v) => v.answer === 'ja').map((v) => v.option_id), [2]);
  assert.equal((await emma('tilfoejDato', { dag: '2027-05-01', tid: '13:00' })).dates.length, 9);
  assert.equal((await emma('tilfoejDato', { dag: '2027-05-01', tid: '13:00' })).status, 409);
  assert.equal((await emma('tilfoejDato', { dag: '2027-02-30', tid: '13:00' })).status, 400);
  assert.equal((await emma('fjernDato', { id: 1 })).status, 409);
  assert.equal((await emma('laasDato', { id: 4 })).status, 404);
  assert.equal((await lukas('laasDato', { id: 4 })).party.locked_option_id, 4);
  assert.equal((await lukas('laasDato', { id: null })).party.locked_option_id, null);
});

test('games belong to the person who added them', async () => {
  const [emma, bro] = [await loggedIn('Emma'), await loggedIn('Bro')];
  const { games } = await emma('tilfoejSpil', { titel: "Robert'); DROP TABLE games;--", detaljer: '' });
  assert.equal(games[0].title, "Robert'); DROP TABLE games;--");
  assert.equal((await bro('fjernSpil', { id: games[0].id })).status, 409);
  assert.equal((await emma('fjernSpil', { id: games[0].id })).games.length, 0);
});

test('one host, and pledges never exceed the need', async () => {
  const [emma, bro] = [await loggedIn('Emma'), await loggedIn('Bro')];
  assert.equal((await bro('tilfoejBehov', { titel: 'Stole', antal: 8 })).status, 409);
  assert.equal((await emma('blivVaert')).status, 200);
  assert.equal((await bro('blivVaert')).status, 409);
  assert.equal((await bro('retSted', { adresse: 'x', info: '' })).status, 409);
  const { needs } = await emma('tilfoejBehov', { titel: 'Stole', antal: 8 });
  assert.equal((await bro('lovBehov', { id: needs[0].id, antal: 5 })).status, 200);
  assert.equal((await emma('lovBehov', { id: needs[0].id, antal: 4 })).status, 409);
  assert.equal((await emma('lovBehov', { id: needs[0].id, antal: 3 })).pledges.length, 2);
  assert.equal((await bro('lovBehov', { id: needs[0].id, antal: 0 })).pledges.length, 1);
  assert.equal((await emma('traekVaert')).party.host_id, null);
});

test('an admin can add people and reset a password, which logs them out', async () => {
  const [lukas, bro] = [await loggedIn('Lukas'), await loggedIn('Bro')];
  const added = await lukas('tilfoejPerson', { navn: 'Ny Ven' });
  assert.equal((await person()('login', { navn: 'ny ven', kode: added.kode })).status, 200);
  const { users } = await bro('hent');
  assert.equal((await bro('nyKode', { id: 1 })).status, 404);
  const { kode } = await lukas('nyKode', { id: users.find((u) => u.name === 'Bro').id });
  assert.equal((await bro('hent')).status, 401);
  assert.equal((await person()('login', { navn: 'Bro', kode })).mig.skalVaelgeKode, true);
});

test('ten wrong passwords pause the account, and other sites are refused', async () => {
  const call = person();
  for (let i = 0; i < 10; i++) assert.equal((await call('login', { navn: 'Lukas', kode: 'forkert' })).status, 401);
  assert.equal((await call('login', { navn: 'Lukas', kode: 'min-kode-Lukas' })).status, 429);
  assert.equal((await call('login', { navn: 'Emma', kode: 'min-kode-Emma' }, { Origin: 'https://ond.example' })).status, 403);
});
