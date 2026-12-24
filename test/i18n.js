// Todo texto que aparece no app precisa existir nos cinco idiomas, com as mesmas lacunas {0}.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'src');
const used = new Set();
for (const f of fs.readdirSync(dir)) {
  if (!/\.(js|html)$/.test(f) || f === 'i18n.js') continue;
  const s = fs.readFileSync(path.join(dir, f), 'utf8');
  if (f.endsWith('.html')) {
    for (const m of s.matchAll(/\sdata-t>([^<]+)</g)) used.add(m[1].trim());
    for (const [tag, names] of s.matchAll(/<[^>]*data-ta="([^"]+)"[^>]*>/g)) {
      for (const n of names.split(' ')) used.add(new RegExp(`\\s${n}="([^"]+)"`).exec(tag)[1]);
    }
    continue;
  }
  const text = f === 'preload.js' ? '' : s;
  // tr(...), t(...), overlay(...) e toast(...) recebem o texto; as tabelas têm nome próprio.
  for (const m of text.matchAll(/\b(?:tr|t|overlay|toast)\(((?:[^()]|\((?:[^()]|\([^()]*\))*\))*)\)/g)) {
    for (const q of m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)) if (/^[A-ZÀ-Ú{].*[\p{L}\d.:}%?)]$/u.test(q[1]) && !/^[A-Z][a-z]+[A-Z]/.test(q[1])) used.add(q[1]);
  }
  for (const m of text.matchAll(/const (?:STATUS|WHY|REFUSED) = \{([\s\S]*?)\n\};/g)) {
    for (const q of m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)) used.add(q[1]);
  }
}
if (process.argv.includes('--lista')) { console.log([...used].join('\n')); process.exit(); }
const { LANGS, pack, fromLcid, fromLocales } = require('../src/i18n');
const holes = (s) => (s.match(/\{\d\}/g) || []).sort().join();
for (const l of LANGS.filter((x) => x !== 'pt')) {
  const { dict } = pack(l);
  assert.deepStrictEqual([...used].filter((k) => !dict[k]), [], `sem tradução em ${l}`);
  assert.deepStrictEqual(Object.keys(dict).filter((k) => !used.has(k)), [], 'tradução sem uso');
  for (const [k, v] of Object.entries(dict)) assert.strictEqual(holes(v), holes(k), `${l}: ${k}`);
}
assert.strictEqual(fromLcid('1046'), 'pt'); assert.strictEqual(fromLcid('3082\r\n'), 'es'); assert.strictEqual(fromLcid('1034'), 'es');
assert.strictEqual(fromLcid('2052'), 'zh'); assert.strictEqual(fromLcid('1049'), 'ru'); assert.strictEqual(fromLcid('1033'), 'en'); assert.strictEqual(fromLcid('x'), null);
assert.strictEqual(fromLocales(['fr-FR', 'pt-BR']), 'pt'); assert.strictEqual(fromLocales(['zh-Hans-CN']), 'zh'); assert.strictEqual(fromLocales(['fr']), 'en'); assert.strictEqual(fromLocales([]), 'en');
console.log(`ok  ${used.size} textos em ${LANGS.length} idiomas`);
