// Percebe quando o Windows descarta mouse e teclado. Aqui nada é enviado: o relógio é de mentira, e do
// Windows de verdade só se lê.
const assert = require('node:assert');
const { createWatch, describe, windowsSenses } = require('../src/blocked');

for (const start of [1000, 2 ** 32 - 300]) { // o relógio do Windows dá a volta a cada 49 dias
  let t = start; let last = start; let exe = 'CredentialUIBroker.exe';
  const w = createWatch({ now: () => t % 2 ** 32, lastInput: () => last % 2 ** 32, front: () => exe });
  const send = (n, lands) => { for (let i = 0; i < n; i++) { t += 16; w.sent(); if (lands) last = t; } };
  assert.strictEqual(w.check(), null);
  send(100, true); assert.strictEqual(w.check(), null, 'tudo entrando');
  t += 60000; assert.strictEqual(w.check(), null, 'parado não é bloqueio');
  send(2, false); t += 5000; assert.strictEqual(w.check(), null, 'poucos comandos não bastam');
  send(1, false); assert.deepStrictEqual(w.check(), { why: 'password', app: '' });
  t += 60000; assert(w.check(), 'continua até voltar');
  exe = 'Taskmgr.exe'; assert.deepStrictEqual(w.check(), { why: 'app', app: 'Taskmgr' });
  send(1, true); assert.strictEqual(w.check(), null, 'voltou');
  t += 100; send(10, false); assert.strictEqual(w.check(), null, 'cedo demais para acusar');
  t += 500; assert(w.check()); w.reset(); assert.strictEqual(w.check(), null);
}
assert.strictEqual(describe('').why, 'secure');
assert.strictEqual(describe('consent.exe').why, 'secure');
const s = windowsSenses();
assert(((s.now() - s.lastInput()) | 0) >= 0, 'hora da última entrada');
assert.strictEqual(typeof s.front(), 'string');
console.log('ok  percebe quando o Windows para de aceitar mouse e teclado, sem alarme falso');
