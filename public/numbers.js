// Reading and writing numbers the Danish way. Used by the phones (to show what a
// guess means before it is sent) and by the server (rounds/guess.js), so both
// read a guess the same way.
//
//   "491.540.784"   -> 491540784   (dots group thousands)
//   "491 540 784"   -> 491540784
//   "2,5"           -> 2.5         (comma is the decimal mark)
//   "2,5 mio"       -> 2500000     (also: tusind/t/k, mio/million(er), mia/mrd/milliard(er), billion(er))
//   "491540784 + 144593500" -> 636134284 (only for answers in guesses.json)

(function (root) {
  const SUFFIXES = [
    [/^(tusinde?|t|k)$/, 1e3],
    [/^(mio\.?|millions?|millioner|m)$/, 1e6],
    [/^(mia\.?|mrd\.?|milliards?|milliarder)$/, 1e9],
    [/^(bio\.?|billions?|billioner)$/, 1e12], // Danish billion = 1.000 mia
  ];

  // Turns "491.540.784" or "2,5" into a JS number, or NaN.
  function parseDigits(raw) {
    let s = raw;
    const dots = (s.match(/\./g) || []).length;
    const commas = (s.match(/,/g) || []).length;
    if (dots && commas) {
      // Both used: the one that comes last is the decimal mark.
      const decimal = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
      const group = decimal === ',' ? '.' : ',';
      s = s.split(group).join('').replace(decimal, '.');
    } else if (dots) {
      // "1.000" and "1.000.000" group thousands; "2.5" is a decimal.
      s = dots > 1 || /^\d{1,3}\.\d{3}$/.test(s) ? s.split('.').join('') : s;
    } else if (commas) {
      // "1,000,000" groups thousands; "2,5" and "1,000" are decimals (Danish).
      s = commas > 1 ? s.split(',').join('') : s.replace(',', '.');
    }
    return /^\d+(\.\d+)?$|^\.\d+$/.test(s) ? Number(s) : NaN;
  }

  function multiplier(word) {
    if (!word) return 1;
    for (const [re, m] of SUFFIXES) if (re.test(word)) return m;
    return NaN;
  }

  // One number as a player types it. Returns NaN if it can't be read.
  function parseNumber(text) {
    let s = String(text ?? '').toLowerCase().trim();
    s = s.replace(/\s*(kr\.?|kroner|%|stk\.?)$/, ''); // a unit at the end doesn't matter
    s = s.replace(/(\d)\s+(?=\d)/g, '$1'); // "491 540 784"
    const m = s.match(/^(-)?\s*([\d.,]+)\s*([a-zæøå.]*)$/);
    if (!m) return NaN;
    const value = parseDigits(m[2]) * multiplier(m[3]);
    return m[1] ? -value : value;
  }

  // An answer from guesses.json: a number, or a sum like "491540784 + 144593500".
  // Supports + - * / and brackets, with the same number rules as above. No eval.
  function evaluate(expr) {
    if (typeof expr === 'number') return expr;
    const src = String(expr ?? '').toLowerCase();
    const tokens = [];
    const re = /\s*(?:([()+\-*/×x·])|(\d[\d.,]*(?:\s+\d{3}(?![\d]))*\s*(?:tusinde?|mio\.?|millioner|million|mia\.?|mrd\.?|milliarder|milliard|billioner|billion|bio\.?|k|t)?(?![a-zæøå])))/y;
    let pos = 0;
    while (pos < src.length) {
      if (/^\s*$/.test(src.slice(pos))) break;
      re.lastIndex = pos;
      const m = re.exec(src);
      if (!m) return NaN;
      tokens.push(m[1] ? { op: m[1].replace(/[×x·]/, '*') } : { num: parseNumber(m[2]) });
      pos = re.lastIndex;
    }
    let i = 0;
    const peek = () => tokens[i];
    function factor() {
      const t = tokens[i++];
      if (!t) return NaN;
      if (t.op === '-') return -factor();
      if (t.op === '(') {
        const v = sum();
        return tokens[i++]?.op === ')' ? v : NaN;
      }
      return 'num' in t ? t.num : NaN;
    }
    function product() {
      let v = factor();
      while (peek()?.op === '*' || peek()?.op === '/') v = tokens[i++].op === '*' ? v * factor() : v / factor();
      return v;
    }
    function sum() {
      let v = product();
      while (peek()?.op === '+' || peek()?.op === '-') v = tokens[i++].op === '+' ? v + product() : v - product();
      return v;
    }
    const value = sum();
    return i === tokens.length && Number.isFinite(value) ? value : NaN;
  }

  // 636134284 -> "636.134.284", 2.5 -> "2,5"
  function formatNumber(n) {
    if (!Number.isFinite(n)) return '';
    const abs = Math.abs(n);
    const decimals = abs >= 100 ? 0 : abs >= 1 ? 2 : 4;
    const [int, frac] = abs.toFixed(decimals).split('.');
    const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    const tail = frac && /[1-9]/.test(frac) ? ',' + frac.replace(/0+$/, '') : '';
    return (n < 0 ? '-' : '') + grouped + tail;
  }

  // "491540784 + 144593500" -> "491.540.784 + 144.593.500", for showing the sum on screen.
  function formatExpression(expr) {
    if (typeof expr === 'number') return formatNumber(expr);
    return String(expr).replace(/\d[\d.,]*/g, (num) => formatNumber(parseNumber(num)) || num);
  }

  // Timing of the guessing round's reveal, shared by the big screen and the
  // phones: the guesses fade in one at a time, then the right answer.
  const REVEAL_FIRST_MS = 400;
  const REVEAL_STEP_MS = 1100;
  const REVEAL_PAUSE_MS = 700; // a breath before the answer
  const revealGuessDelayMs = (i) => REVEAL_FIRST_MS + i * REVEAL_STEP_MS;
  const revealAnswerDelayMs = (count) => (count ? revealGuessDelayMs(count - 1) + REVEAL_STEP_MS + REVEAL_PAUSE_MS : REVEAL_FIRST_MS);

  const api = { parseNumber, evaluate, formatNumber, formatExpression, revealGuessDelayMs, revealAnswerDelayMs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Numbers = api;
})(typeof window !== 'undefined' ? window : globalThis);
