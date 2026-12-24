// Regras da aprovação de PCs novos, com relógio falso.
const assert = require('node:assert');
const { newDevice, signAs, verify, createGate } = require('../src/trust');
let t = 0; let shown = null; const list = [];
const fresh = () => createGate({ list: () => list, add: (d) => list.push(d), show: (r) => { shown = r; }, now: () => t });
const ask = (g, dev, sid, text = 'nearhand-acesso|' + sid) => g.check({ sid, name: 'x', text, ...signAs(dev, text) });
const wrong = () => String((Number(shown.pin) + 1) % 1000000).padStart(6, '0');
const a = newDevice(); const b = newDevice();

const p = signAs(a, 'um');
assert(verify({ ...p, text: 'um' }));
assert.strictEqual(verify({ ...p, text: 'dois' }), null, 'assinatura reaproveitada em outra conexão');
assert.strictEqual(verify({ pub: signAs(b, 'um').pub, sig: p.sig, text: 'um' }), null, 'assinatura de outro PC');
assert.strictEqual(verify({}), null);

let g = fresh();
assert.strictEqual(ask(g, a, 's1'), 'new');
assert.match(shown.pin, /^\d{6}$/);
assert.strictEqual(ask(g, b, 's2'), 'busy');
assert.strictEqual(g.enter('s2', shown.pin), 'dead', 'senha usada por outra conexão');
for (const bad of ['', undefined, null, {}, shown.pin + '0', shown.pin.slice(0, 5)]) {
  g = fresh(); ask(g, a, 's1');
  assert.strictEqual(g.enter('s1', bad === undefined ? undefined : bad), 'wrong');
  assert.strictEqual(g.deviceOf('s1'), null);
}
g = fresh(); ask(g, a, 's1');
let pin = shown.pin; t += 120001;
assert.strictEqual(g.enter('s1', pin), 'dead', 'senha vencida');

g = fresh(); ask(g, a, 's1'); pin = shown.pin;
const w = wrong();
assert.deepStrictEqual([g.enter('s1', w), g.enter('s1', w), g.enter('s1', w)], ['wrong', 'wrong', 'dead']);
assert.strictEqual(g.enter('s1', pin), 'dead', 'senha certa depois de 3 erros');
assert.strictEqual(ask(g, b, 's3'), 'blocked');
t += 600001;
assert.strictEqual(ask(g, b, 's3'), 'new');
assert.strictEqual(g.refuse(), 's3');
assert.strictEqual(shown, null);
assert.strictEqual(ask(g, b, 's4'), 'blocked');
t += 60001;
ask(g, a, 's5'); pin = shown.pin;
assert.strictEqual(g.enter('s5', pin.slice(0, 3) + ' ' + pin.slice(3)), 'ok');
assert.strictEqual(g.enter('s5', pin), 'dead', 'senha usada duas vezes');
assert.strictEqual(list.length, 1);
assert.strictEqual(ask(g, a, 's6'), 'trusted');
g.forget('s6');
assert.strictEqual(g.deviceOf('s6'), null);
assert.strictEqual(ask(g, b, 's7'), 'new');
console.log('ok  regras da aprovação de PCs');
