// Gets the planning page running, on this PC (--local) or on julebaad.dk (--remote).
// Safe to run again: it only does what is missing, and publishes the newest code.
//
// People come from deltagere.txt, one name per line, with * after an admin.
// New people get a one-time password, written to engangskoder(-lokalt).txt.
//
// This runs with the owner's own Cloudflare login. The website itself only
// reaches the database through src/service.js.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword, oneTimePassword } from '../src/password.js';
import { ICONS, COLORS, leastUsed } from '../public/paaske/avatars.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = path.join(ROOT, 'wrangler.jsonc');
const PEOPLE = path.join(ROOT, 'deltagere.txt');
const WRANGLER = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const DB = 'paaskefrokost';
const NO_ID = '00000000-0000-0000-0000-000000000000';

const remote = process.argv.includes('--remote');
const onlyPrepare = process.argv.includes('--prepare'); // don't start or publish the page
const where = remote ? '--remote' : '--local';
const codesFile = path.join(ROOT, remote ? 'engangskoder.txt' : 'engangskoder-lokalt.txt');

// `capture` returns what wrangler printed; otherwise it talks to the window directly.
function wrangler(args, { capture = false, quiet = false } = {}) {
  const result = spawnSync(process.execPath, [WRANGLER, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    env: quiet ? { ...process.env, CI: '1' } : process.env, // CI: no yes/no questions
  });
  if (result.status !== 0) {
    if (capture) console.error(result.stdout, result.stderr);
    throw new Error(`"wrangler ${args.slice(0, 3).join(' ')}" gik galt. Se beskeden ovenfor.`);
  }
  return result.stdout;
}
const json = (args) => JSON.parse(wrangler([...args, '--json'], { capture: true }));
const sqlText = (value) => `'${String(value).replaceAll("'", "''")}'`;

function connect() {
  const out = spawnSync(process.execPath, [WRANGLER, 'whoami'], { cwd: ROOT, encoding: 'utf8' });
  if (out.status !== 0 || /not authenticated/i.test(out.stdout + out.stderr)) {
    console.log('\nLog ind på Cloudflare i browseren, der åbner nu.');
    wrangler(['login']);
  }
}

function createDatabase() {
  const config = readFileSync(CONFIG, 'utf8');
  if (!config.includes(NO_ID)) return;
  const find = () => json(['d1', 'list']).find((d) => d.name === DB)?.uuid;
  let id = find();
  if (!id) {
    console.log('\nOpretter databasen...');
    wrangler(['d1', 'create', DB], { capture: true });
    id = find();
  }
  if (!id) throw new Error('Databasen blev ikke fundet, efter den blev oprettet.');
  writeFileSync(CONFIG, config.replace(NO_ID, id));
}

async function addPeople() {
  if (!existsSync(PEOPLE)) throw new Error('deltagere.txt mangler. Skriv et navn på hver linje, og sæt * efter en administrator.');
  const people = readFileSync(PEOPLE, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    .map((line) => ({ name: line.replace(/\s*\*$/, ''), admin: line.endsWith('*') ? 1 : 0 }));
  const users = json(['d1', 'execute', DB, where, '--command', 'SELECT name, icon, color FROM users'])[0].results;
  const known = new Set(users.map((u) => u.name.toLowerCase()));
  const fresh = people.filter((p) => !known.has(p.name.toLowerCase()));
  if (!fresh.length) return;

  const rows = [];
  const codes = [];
  for (const { name, admin } of fresh) {
    const user = { icon: leastUsed(ICONS, users.map((u) => u.icon)), color: leastUsed(COLORS, users.map((u) => u.color)) };
    users.push(user);
    const code = oneTimePassword();
    codes.push(`${name}: ${code}`);
    rows.push(`(${[name, user.icon, user.color, await hashPassword(code)].map(sqlText).join(', ')}, ${admin})`);
  }
  const dir = mkdtempSync(path.join(tmpdir(), 'paaske-'));
  try {
    const file = path.join(dir, 'personer.sql');
    writeFileSync(file, `INSERT INTO users (name, icon, color, password_hash, is_admin) VALUES\n${rows.join(',\n')};\n`);
    wrangler(['d1', 'execute', DB, where, '--file', file], { capture: true, quiet: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  appendFileSync(codesFile, `${codes.join('\n')}\n`);
  console.log(`\n${fresh.length} nye personer. Deres engangskoder står i ${path.basename(codesFile)}.`);
}

try {
  if (remote) {
    connect();
    createDatabase();
  }
  wrangler(['d1', 'migrations', 'apply', DB, where], { quiet: true });
  await addPeople();
  if (onlyPrepare) {
    // Nothing more to do.
  } else if (remote) {
    wrangler(['deploy']);
    console.log('\nSiden er online: https://julebaad.dk/paaske');
  } else {
    console.log('\nÅbn http://localhost:8787/paaske i browseren. Tryk Ctrl+C her for at stoppe.\n');
    wrangler(['dev', '--port', '8787']);
  }
} catch (error) {
  console.error(`\n${error.message}`);
  process.exitCode = 1;
}
