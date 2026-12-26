// Atalhos do Windows que vão para o outro PC. O gancho é o de verdade, mas nos testes ele só enxerga a
// tecla F24, que ninguém usa: o teclado de quem roda o teste não é tocado.
const { launch, start, openViewer, pinOf, typePin, until, ok, run } = require('./lib');
const assert = require('node:assert');
const { createFilter } = require('../src/hotkeys');

const mine = { mine: true, alt: false, ctrl: false };
const f = createFilter();
assert.strictEqual(f(0x09, true, mine), null, 'Tab sozinho passa');
assert.strictEqual(f(0x09, true, { ...mine, alt: true }), 'Tab');
assert.strictEqual(f(0x09, false, { mine: false }), 'Tab', 'quem teve o apertar segurado tem o soltar');
assert.strictEqual(f(0x09, false, mine), null);
assert.strictEqual(f(0x09, true, { ...mine, alt: true, mine: false }), null, 'fora da janela nada é segurado');
assert.strictEqual(f(0x5b, true, { ...mine, mine: false }), null);
assert.strictEqual(f(0x5b, true, mine), 'MetaLeft');
assert.strictEqual(f(0x1b, true, mine), null);
assert.strictEqual(f(0x1b, true, { ...mine, ctrl: true }), 'Escape');
for (const vk of [0x41, 0x0d, 0x20, 0x11, 0x12, 0x10]) assert.strictEqual(f(vk, true, { ...mine, alt: true, ctrl: true }), null, 'tecla comum passa');
ok('só os atalhos do Windows são segurados, e só na janela de acesso');

function f24(down) {
  const send = require('koffi').load('user32.dll').func('uint32 __stdcall SendInput(uint32 n, void *inputs, int size)');
  const b = Buffer.alloc(40);
  b.writeUInt32LE(1, 0); b.writeUInt16LE(0x87, 8); b.writeUInt32LE(down ? 0 : 2, 12);
  assert.strictEqual(send(1, b, 40), 1);
}
run(async () => {
  const env = { ...await start(), NEARHAND_TEST_HOLD: '1' };
  const [a, b] = await Promise.all([launch('casa', env), launch('trabalho', env)]);
  const code = await a.page.textContent('#code');
  const v = await openViewer(b, async () => { await b.page.fill('#target', code); await b.page.click('#form .primary'); });
  await typePin(v, await pinOf(a));
  await v.waitForSelector('#overlay', { state: 'hidden', timeout: 25000 });
  const keys = () => a.app.evaluate(() => global.__nearhand.input.log.filter((x) => x.key).map((x) => x.key.join()));
  const holding = (on) => until(async () => (await b.app.evaluate(() => !!global.__nearhand.input.held)) === on, 'gancho ligado');
  await v.focus('#video'); await holding(true);
  f24(true); f24(false);
  await until(async () => (await keys()).join(' ') === 'F24,true F24,false', 'tecla segurada chega ao outro PC');
  const t = Date.now(); f24(true); f24(false);
  await until(async () => (await keys()).length === 4, 'segunda vez');
  ok(`o Windows entrega o atalho ao Nearhand e ele chega ao outro PC (${Date.now() - t} ms)`);

  // Alt vem pelo navegador; Tab, pelo gancho. Mesmo com o Tab chegando antes, a ordem fica certa.
  const hot = (m) => b.app.evaluate((_e, k) => global.__nearhand.input.onHotkey(k), m);
  let n = (await keys()).length;
  await v.keyboard.down('AltLeft');
  for (const d of [true, false, true, false]) await hot({ c: 'Tab', d, alt: true, ctrl: false });
  await new Promise((r) => setTimeout(r, 200));
  await v.keyboard.up('AltLeft');
  await until(async () => (await keys()).length >= n + 6, 'Alt+Tab+Tab');
  assert.deepStrictEqual((await keys()).slice(n), ['AltLeft,true', 'Tab,true', 'Tab,false', 'Tab,true', 'Tab,false', 'AltLeft,false']);
  n += 6;
  await hot({ c: 'Tab', d: true, alt: true, ctrl: false }); await hot({ c: 'Tab', d: false, alt: true, ctrl: false });
  await until(async () => (await keys()).length >= n + 3, 'Tab antes do Alt');
  assert.deepStrictEqual((await keys()).slice(n), ['AltLeft,true', 'Tab,true', 'Tab,false']);
  ok('Alt+Tab com o Alt segurado passeia pelas janelas do outro PC');

  // Fora da tela do outro PC, os atalhos voltam a ser deste.
  await v.focus('#quality'); await holding(false);
  n = (await keys()).length;
  f24(true); f24(false);
  await new Promise((r) => setTimeout(r, 500));
  assert(!(await keys()).slice(n).some((k) => k.startsWith('F24')), 'tecla segurada sem a tela em uso');
  await v.focus('#video'); await holding(true);
  await v.click('#close').catch(() => {});
  await holding(false);
  ok('fora da tela do outro PC, e ao fechar, os atalhos voltam a ser deste PC');
});
