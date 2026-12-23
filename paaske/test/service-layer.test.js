// The website may only reach the database through src/service.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const files = ['src/', 'public/paaske/'].flatMap((dir) =>
  readdirSync(new URL(dir, root)).filter((f) => f.endsWith('.js')).map((f) => dir + f));

test('only the service layer has SQL or uses the database', () => {
  const sql = /\b(SELECT\s.+\sFROM|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\w+\s+SET)\b|\.(prepare|batch)\(/;
  const offenders = files.filter((f) => f !== 'src/service.js' && sql.test(readFileSync(new URL(f, root), 'utf8')));
  assert.deepEqual(offenders, []);
  const index = readFileSync(new URL('src/index.js', root), 'utf8');
  assert.equal(index.match(/env\.DB/g).length, 1, 'env.DB is only handed to createService');
});

test('the service layer never builds SQL from values', () => {
  assert.doesNotMatch(readFileSync(new URL('src/service.js', root), 'utf8'), /\$\{/);
});
