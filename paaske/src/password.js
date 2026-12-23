// Password hashing and login tokens. Used by the Worker and by scripts/setup.mjs.

// Cloudflare's free plan allows about 10 ms of processing per request, which is
// what decides this number. The number is stored with each hash, so it can be
// raised later without breaking existing passwords.
const ITERATIONS = 40_000;

const toHex = (buffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (hex) => Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16));

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password.normalize('NFC')), 'PBKDF2', false, ['deriveBits']);
  return toHex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `${ITERATIONS}$${toHex(salt)}$${await derive(password, salt, ITERATIONS)}`;
}

export async function verifyPassword(password, stored) {
  const [iterations, salt, hash] = stored.split('$');
  const attempt = await derive(password, fromHex(salt), Number(iterations));
  let difference = 0;
  for (let i = 0; i < hash.length; i++) difference |= attempt.charCodeAt(i) ^ hash.charCodeAt(i);
  return difference === 0;
}

const WORDS = [
  'anker', 'boelge', 'paaskelilje', 'kylling', 'hare', 'sejl', 'ror', 'havn', 'fyrtaarn', 'gaekkebrev', 'snaps', 'sild',
  'lam', 'kompas', 'mast', 'krabbe', 'maage', 'tulipan', 'erantis', 'kahyt', 'dæk', 'flag', 'solskin', 'marcipan',
].map((w) => w.replace('æ', 'ae'));

// Easy to read out loud, e.g. "sejl-kylling-48213".
export function oneTimePassword() {
  const [a, b, n] = crypto.getRandomValues(new Uint32Array(3));
  return `${WORDS[a % WORDS.length]}-${WORDS[b % WORDS.length]}-${10_000 + (n % 90_000)}`;
}

export function newToken() {
  return toHex(crypto.getRandomValues(new Uint8Array(32)));
}

export async function hashToken(token) {
  return toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
}
