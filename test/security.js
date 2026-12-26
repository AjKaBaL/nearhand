// Código do celular, histórico, falta de uso, cliques em rede ruim, idiomas e agradecimento.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { totp } = require('../src/trust');
const { launch, until, ok, start, openViewer, pinOf, typePin, wrongOf, shot, run } = require('./lib');

run(async () => {
  const env = await start();
  const [a, b] = await Promise.all([launch('casa', env), launch('trabalho', env)]);
  const call = (x, ...args) => x.page.evaluate((p) => window.nearhand.call(...p), args);
  const code = await a.page.textContent('#code');
  const title = (v) => v.textContent('#o-title');
  const inside = (v) => v.waitForSelector('#overlay', { state: 'hidden', timeout: 25000 });

  /* idiomas */
  await a.page.click('#tab-settings');
  for (const [lang, ready] of [['en', 'Ready to be accessed'], ['es', 'Listo para recibir acceso'], ['zh', '可以被访问'], ['ru', 'Готов к подключению']]) {
    await a.page.selectOption('#lang', lang);
    await until(async () => (await a.page.textContent('#status')) === ready, 'idioma ' + lang);
    const wide = await a.page.evaluate(() => ['mine', 'settings'].map((x) => document.getElementById(x)).filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.id));
    assert.deepStrictEqual(wide, [], 'texto não coube em ' + lang);
    await shot(a.page, 'ajustes-' + lang);
  }
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(a.dir, 'nearhand.json'), 'utf8')).lang, 'ru');
  await a.page.selectOption('#lang', 'pt');
  await until(async () => (await a.page.textContent('#status')) === 'Pronto para ser acessado', 'volta ao português');
  ok('troca de idioma na hora, nos cinco, e fica salva');

  for (const k of ['clip', 'thanks', 'enabled']) assert(await a.page.isChecked('#' + k), k + ' deveria vir ligado');

  /* aprovação e histórico */
  const connect = () => openViewer(b, async () => { await b.page.fill('#target', code); await b.page.click('#form .primary'); });
  let v = await connect();
  await v.waitForSelector('#pin:not([hidden])', { timeout: 25000 });
  await typePin(v, await pinOf(a));
  await inside(v);

  /* rede ruim: o caminho garantido atrasa 1,5 s e os comandos passam mesmo assim, uma vez só e em ordem */
  const inputs = () => a.app.evaluate(() => global.__nearhand.input.log);
  const before = (await inputs()).length;
  await v.evaluate(() => {
    const real = RTCDataChannel.prototype.send;
    window.__fix = () => { RTCDataChannel.prototype.send = real; };
    RTCDataChannel.prototype.send = function send(x) { if (this.label === 'ctl') setTimeout(() => real.call(this, x), 1500); else real.call(this, x); };
  });
  await v.focus('#video');
  const t0 = Date.now();
  await v.keyboard.type('abc');
  const keys = async () => (await inputs()).slice(before).filter((x) => x.key).map((x) => x.key.join(' ')).join(', ');
  const want = 'KeyA true, KeyA false, KeyB true, KeyB false, KeyC true, KeyC false';
  await until(async () => (await keys()) === want, 'teclas pelo caminho rápido', 1200);
  const took = Date.now() - t0;
  await new Promise((r) => setTimeout(r, 2000));
  assert.strictEqual(await keys(), want, 'tecla repetida');
  await v.evaluate(() => window.__fix());
  ok(`com 1,5 s de atraso na rede, as teclas chegaram em ${took} ms, em ordem e sem repetir`);

  /* textos copiados desligados */
  await call(a, 'set', 'clip', false);
  await a.app.evaluate(() => { global.__nearhand.fake.text = 'segredo de casa'; });
  await b.app.evaluate(() => { global.__nearhand.fake.text = 'segredo do trabalho'; });
  await new Promise((r) => setTimeout(r, 1800));
  assert.strictEqual(await b.app.evaluate(() => global.__nearhand.fake.text), 'segredo do trabalho');
  assert.strictEqual(await a.app.evaluate(() => global.__nearhand.fake.text), 'segredo de casa');
  const png = await a.app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(400, 200), { width: 10, height: 10 }).toPNG().toString('base64'));
  await b.app.evaluate((_e, i) => { Object.assign(global.__nearhand.fake, { text: '', image: i }); }, png);
  await new Promise((r) => setTimeout(r, 1200));
  assert.strictEqual(await a.app.evaluate(() => global.__nearhand.fake.text), 'segredo de casa', 'imagem passou com a cópia desligada');
  ok('com a cópia desligada, nenhum texto nem imagem passa');

  /* agradecimento, só para quem acessou */
  await v.click('#close').catch(() => {});
  const thanks = await until(async () => b.app.windows().find((w) => w.url().endsWith('thanks.html')), 'agradecimento');
  await thanks.waitForSelector('h1');
  assert.match(await thanks.textContent('body'), /estrela no GitHub/);
  await shot(thanks, 'obrigado');
  assert(!a.app.windows().some((w) => w.url().endsWith('thanks.html')), 'agradecimento no PC acessado');
  await thanks.click('#x').catch(() => {});
  await until(async () => !b.app.windows().some((w) => w.url().endsWith('thanks.html')), 'fechar o agradecimento');
  ok('agradecimento aparece ao terminar e fecha');
  const log = () => fs.readFileSync(path.join(a.dir, 'acessos.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  await until(async () => log().at(-1).why === 'viewer', 'histórico da sessão');
  assert.strictEqual(log().at(-1).kind, 'session');

  /* código do celular */
  const { secret } = await call(a, 'phone-begin');
  assert.strictEqual(await call(a, 'phone-confirm', '000000'), null);
  assert.strictEqual((await call(a, 'state')).phone, null, 'ligou sem confirmar');
  let step = Math.floor(Date.now() / 30000);
  await a.page.click('#phone-start');
  await shot(a.page, 'celular');
  const key = (await a.page.textContent('#phone-key')).replaceAll(' ', '');
  assert(key.length === 32 && key !== secret);
  await a.page.fill('#phone-in', totp(key, step)); await a.page.click('#phone-form .primary');
  await a.page.waitForSelector('#phone-codes:not([hidden])');
  const spare = await a.page.locator('#spare li').allTextContents();
  assert.strictEqual(spare.length, 8);
  await a.page.click('#spare-done');
  await a.page.waitForSelector('#phone-on-view:not([hidden])');
  const saved = fs.readFileSync(path.join(a.dir, 'nearhand.json'), 'utf8');
  assert(!saved.includes(key) && !saved.includes(spare[0].replace('-', '')), 'segredo salvo sem cifra');
  ok('código do celular liga só depois de confirmado e fica cifrado');

  const again = () => openViewer(b, () => b.page.click('.machine'));
  v = await again();
  await until(async () => /código do celular/.test(await title(v)), 'pedir o código do celular');
  await shot(v, 'pede-celular');
  assert.strictEqual(await v.evaluate(() => document.getElementById('video').videoWidth), 0);
  await typePin(v, totp(key, step));
  await until(async () => /tente de novo/.test(await title(v)), 'número já usado recusado');
  await typePin(v, totp(key, step + 1));
  await inside(v);
  ok('PC aprovado também digita o código; número repetido não vale');
  assert.strictEqual(await call(a, 'phone-off'), false, 'desligou de longe');
  ok('quem está conectado não consegue desligar a proteção');

  await a.page.reload(); // queda: o mesmo PC volta sem digitar de novo
  await v.waitForSelector('#overlay:not([hidden])', { timeout: 30000 });
  await inside(v);
  ok('depois de uma queda, volta sem pedir o código');
  await v.click('#close').catch(() => {});
  await a.page.waitForSelector('#status[data-s=ready]');
  v = await again();
  await until(async () => /código do celular/.test(await title(v)), 'encerrou de propósito: pede de novo');
  await typePin(v, spare[0]);
  await inside(v);
  assert.strictEqual((await call(a, 'state')).phone.left, 7);
  ok('encerrou de propósito: pede de novo, e o código de reserva entra');

  /* falta de uso */
  await a.app.evaluate(() => { global.__nearhand.idleMs = 6000; });
  await call(a, 'set', 'light', false);
  await v.waitForSelector('#toast:not([hidden])', { timeout: 15000 });
  assert.match(await v.textContent('#toast'), /encerrada em \d+ segundos/);
  const box = await v.locator('#video').boundingBox();
  await v.mouse.move(box.x + 200, box.y + 200);
  await v.waitForSelector('#toast', { state: 'hidden', timeout: 2500 });
  assert(await v.isHidden('#overlay'));
  await until(async () => (await title(v)) === 'Encerrado por falta de uso', 'encerrar parado', 12000);
  await a.page.waitForSelector('#status[data-s=ready]');
  await until(async () => log().at(-1).why === 'idle', 'motivo no histórico');
  ok('avisa, continua se mexer e encerra se ninguém mexer');

  /* estranho errando o código do celular */
  const c = await launch('estranho', env);
  const x = await openViewer(c, async () => { await c.page.fill('#target', code); await c.page.click('#form .primary'); });
  await until(async () => /código do celular/.test(await title(x)), 'estranho');
  assert(!a.app.windows().some((w) => w.url().endsWith('pin.html')), 'senha na tela com o celular ligado');
  for (let i = 0; i < 5; i++) {
    await typePin(x, wrongOf(totp(key, step + 9)));
    await until(async () => (await title(x)) !== 'Conferindo', 'resposta');
  }
  assert.strictEqual(await title(x), 'Código errado');
  assert.strictEqual((await call(a, 'state')).trusted.length, 1);
  await until(async () => log().at(-1).why === 'tries' && log().at(-1).kind === 'denied', 'tentativa no histórico');
  await a.app.evaluate(() => { global.__nearhand.idleMs = null; });
  await until(async () => (await call(a, 'phone-off')) === true, 'desligar em casa');
  ok('estranho com o código de acesso é barrado e fica no histórico');

  await a.page.click('#tab-connect'); await a.page.click('#tab-settings');
  await until(async () => (await a.page.locator('#h-list li').count()) >= 4, 'histórico na tela');
  assert.match(await a.page.locator('#h-list li').first().textContent(), /não entrou/);
  await a.page.locator('#h-list').scrollIntoViewIfNeeded();
  await shot(a.page, 'historico');
  const all = fs.readFileSync(path.join(a.dir, 'acessos.log'), 'utf8') + fs.readFileSync(path.join(a.dir, 'desempenho.log'), 'utf8');
  for (const s of ['segredo', key, spare[0].replace('-', ''), code, code.replaceAll('-', '')]) assert(!all.includes(s), 'segredo no registro');
  ok('histórico na tela, e nenhum segredo nos registros');
});
