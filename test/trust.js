// Regras da aprovação de PCs novos, com relógio falso.
const assert = require('node:assert');
const { newDevice, signAs, verify, createGate, newSecret, totp, newBackup, useCode } = require('../src/trust');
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

/* código do celular */
// Valores de referência da RFC 6238 (SHA-1, últimos 6 dígitos)
const RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
for (const [at, want] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']]) {
  assert.strictEqual(totp(RFC, Math.floor(at / 30)), want);
}
assert.match(newSecret(), /^[A-Z2-7]{32}$/);
t = 1e12;
const step = () => Math.floor(t / 30000);
const { codes, hashes } = newBackup();
const phone = { secret: RFC, backup: hashes };
assert(useCode(phone, totp(RFC, step()), t));
assert(!useCode(phone, totp(RFC, step()), t), 'número usado duas vezes');
assert(!useCode(phone, totp(RFC, step() - 1), t), 'número anterior depois de um mais novo');
assert(!useCode(phone, totp(RFC, step() + 5), t));
assert(useCode(phone, codes[0].slice(0, 5) + '-' + codes[0].slice(5).toLowerCase(), t));
assert(!useCode(phone, codes[0], t), 'código de reserva usado duas vezes');
assert.strictEqual(phone.backup.length, 7);
for (const bad of ['', null, undefined, {}, '12345', '1234567']) assert(!useCode(phone, bad, t));

const devs = [];
let on = true;
const cg = createGate({ list: () => devs, add: (d) => devs.push(d), show: () => assert.fail('senha na tela com o celular ligado'), code: () => on && ((x) => x === 'certo'), now: () => t });
assert.strictEqual(ask(cg, a, 'n1'), 'code', 'PC novo');
assert.strictEqual(cg.deviceOf('n1'), null);
assert.strictEqual(cg.enter('n1', 'x'), 'wrong');
assert.strictEqual(cg.enter('n1', 'certo'), 'ok');
assert.strictEqual(devs.length, 1);
const id = cg.deviceOf('n1');
cg.forget('n1');
assert.strictEqual(ask(cg, a, 'n2'), 'code', 'PC aprovado também digita');
cg.forget('n2');
assert.strictEqual(cg.enter('n2', 'certo'), 'dead', 'conexão encerrada');
cg.dropped(id);
assert.strictEqual(ask(cg, a, 'n3'), 'trusted', 'volta de queda');
assert.strictEqual(ask(cg, b, 'n4'), 'code', 'queda de um não libera outro');
cg.ended();
assert.strictEqual(ask(cg, a, 'n5'), 'code');
cg.dropped(id); t += 120001;
assert.strictEqual(ask(cg, a, 'n6'), 'code', 'queda antiga');
for (let i = 0; i < 4; i++) assert.strictEqual(cg.enter('n4', 'x'), 'wrong');
assert.strictEqual(cg.enter('n4', 'x'), 'dead');
assert.strictEqual(ask(cg, b, 'n7'), 'blocked');
assert.strictEqual(cg.enter('n6', 'certo'), 'ok', 'estranho não tranca quem é de casa');
t += 300001;
assert.strictEqual(ask(cg, b, 'n8'), 'code');
console.log('ok  regras do código do celular');

(async () => {
  const { InOrder, FastSender } = await import('../src/order.js');
  // Rede ruim: o caminho garantido atrasa e as cópias se perdem ao acaso. Tudo uma vez, em ordem.
  const got = []; const at = [];
  const box = new InOrder((m) => { got.push(m.v); at[m.v] = performance.now(); });
  const sent = [];
  let i = 0;
  const s = new FastSender((m) => setTimeout(() => box.push(m), 500), (r) => { if (i++ % 3) setTimeout(() => r.l.forEach((m) => box.push(m, true)), 5); });
  for (let v = 0; v < 60; v++) { sent[v] = performance.now(); s.push({ t: 'k', v }); await new Promise((r) => setTimeout(r, 10)); }
  await new Promise((r) => setTimeout(r, 700));
  assert.deepStrictEqual(got, Array.from({ length: 60 }, (_, v) => v));
  const worst = Math.max(...at.map((x, v) => x - sent[v]));
  assert(worst < 300, `pior atraso ${worst}`);
  const o = []; const q = new InOrder((m) => o.push(m.q));
  for (const c of [2, 2, 1, 1, 4, NaN, -1, 1e9, 3, undefined]) q.push({ q: c });
  q.push(null);
  assert.deepStrictEqual(o, [1, 2, 3, 4]);
  console.log(`ok  cliques e teclas em ordem, uma vez só (pior atraso ${Math.round(worst)} ms com 500 ms de rede)`);
})();
