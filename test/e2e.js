// Abre dois Nearhands isolados, fora da tela, e conecta um no outro de verdade.
// Mouse, teclado e clipboard são simulados: o PC de quem roda o teste não é tocado.
//   node test/e2e.js            usa um relay local
//   node test/e2e.js --internet usa os relays públicos
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, launch, until, ok, start, openViewer, pinOf, typePin, wrongOf, run } = require('./lib');

run(async () => {
  const env = await start();
  const big = path.join(tmp, 'foto grande.bin');
  fs.writeFileSync(big, crypto.randomBytes(9 * 1024 * 1024 + 123));
  const a = await launch('casa', { ...env, NEARHAND_TEST_FILE: big });
  const b = await launch('trabalho', env);
  const code = await a.page.textContent('#code');
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  ok('os dois abriram sem login');
  const { version } = require('../package.json');
  assert.strictEqual(await a.page.textContent('#version'), `Versão ${version}`);
  assert.strictEqual(await a.page.title(), `Nearhand ${version}`);
  ok(`mostra a versão ${version}`);

  const minimized = await b.app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.minimize();
    await new Promise((r) => setTimeout(r, 400));
    const hidden = !w.isVisible();
    w.restore(); w.showInactive();
    return hidden;
  });
  assert(minimized, 'minimizar não escondeu a janela');
  ok('minimizar manda para a bandeja');

  const bg = () => b.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.strictEqual(await bg(), 'rgb(22, 26, 24)');
  await b.page.check('#light');
  await until(async () => (await bg()) === 'rgb(244, 241, 234)', 'modo claro');
  assert(JSON.parse(fs.readFileSync(path.join(b.dir, 'nearhand.json'), 'utf8')).light, 'modo claro não foi salvo');
  ok('abre escuro, e o modo claro funciona e fica salvo');

  await b.page.fill('#target', 'ABCD');
  await b.page.click('#form .primary');
  assert.match(await b.page.textContent('#error'), /12 letras/);
  ok('código incompleto é recusado com explicação');

  const t0 = Date.now();
  let [v] = await Promise.all([b.app.waitForEvent('window'), (async () => {
    await b.page.fill('#target', code.toLowerCase()); await b.page.click('#form .primary');
  })()]);
  v.on('pageerror', (e) => console.log('  [viewer]', e.message));
  await v.waitForSelector('#pin:not([hidden])', { timeout: 20000 });
  const pin = await pinOf(a);
  if (process.env.SHOTS) {
    await a.app.windows().find((w) => w.url().endsWith('pin.html')).screenshot({ path: path.join(process.env.SHOTS, 'senha.png') });
    await v.screenshot({ path: path.join(process.env.SHOTS, 'pedido.png') });
  }
  assert.strictEqual(await v.evaluate(() => document.getElementById('video').videoWidth), 0, 'imagem antes da aprovação');
  await typePin(v, wrongOf(pin));
  await until(async () => /errada/.test(await v.textContent('#o-title')), 'senha errada avisada');
  assert.strictEqual(await v.evaluate(() => document.getElementById('video').videoWidth), 0, 'imagem com senha errada');
  assert(!a.app.windows().some((w) => w.url().endsWith('banner.html')), 'acesso com senha errada');
  await typePin(v, pin);
  await v.waitForSelector('#overlay', { state: 'hidden', timeout: 20000 });
  ok('PC novo não vê nada sem a senha, erra e é avisado, acerta e entra');
  ok(`conectou em ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  const size = await until(() => v.evaluate(() => {
    const e = document.getElementById('video');
    return e.videoWidth && e.currentTime > 0 ? [e.videoWidth, e.videoHeight] : null;
  }), 'imagem da tela');
  const scale = /escala=(\S+)/.exec(await until(async () => fs.readFileSync(path.join(a.dir, 'desempenho.log'), 'utf8').split('\n').find((l) => /escala=/.test(l)), 'escala da imagem'))[1];
  assert(Number(scale) <= 2, 'imagem reduzida demais: ' + scale);
  ok(`tela chegando em ${size.join('x')}, escala ${scale}`);
  if (process.env.SHOTS) {
    await a.page.screenshot({ path: path.join(process.env.SHOTS, 'casa.png') });
    await b.page.screenshot({ path: path.join(process.env.SHOTS, 'trabalho.png') });
  }

  const inputs = () => a.app.evaluate(() => global.__nearhand.input.log);
  // Um PC fraco para de desenhar quadros: o mouse precisa continuar indo.
  await v.evaluate(() => { window.requestAnimationFrame = () => 0; });
  const box = await v.locator('#video').boundingBox();
  for (let i = 1; i <= 5; i++) { await v.mouse.move(box.x + i * 60, box.y + 100); await new Promise((r) => setTimeout(r, 60)); }
  // Movimentos muito próximos podem virar um só; o que não pode faltar é a posição final.
  const goal = Math.round(((300 / box.width) * 65536));
  const moves = await until(async () => {
    const l = (await inputs()).filter((x) => x.mouse?.[3] === 0xc001);
    return l.length >= 2 && Math.abs(l.at(-1).mouse[0] - goal) < 400 && l;
  }, 'posição final do mouse sem quadros', 8000).catch(async (e) => {
    console.log('  recebidos', JSON.stringify((await inputs()).slice(0, 8)), 'esperado', goal);
    throw e;
  });
  ok(`o mouse não depende do desenho da tela (${moves.length} de 5 movimentos)`);
  await v.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await v.mouse.down(); await v.mouse.up();
  await v.mouse.wheel(0, 100);
  await v.keyboard.press('KeyA'); await v.keyboard.press('ArrowUp');
  await v.keyboard.down('ShiftLeft');
  let log = await until(async () => { const l = await inputs(); return l.some((x) => x.key?.[0] === 'ShiftLeft') && l; }, 'teclado');
  const center = log[log.findIndex((x) => x.mouse?.[3] === 0x02) - 1].mouse; // posição enviada junto com o clique
  assert(Math.abs(center[0] - 32768) < 200 && Math.abs(center[1] - 32768) < 200, 'centro: ' + center);
  assert(log.some((x) => x.mouse?.[3] === 0x02) && log.some((x) => x.mouse?.[3] === 0x04), 'clique');
  assert(log.some((x) => x.mouse?.[3] === 0x800 && x.mouse[2] < 0), 'rolagem');
  assert(log.some((x) => x.key?.[0] === 'KeyA' && x.key[1]) && log.some((x) => x.key?.[0] === 'ArrowUp'), 'teclas');
  ok('mouse, rolagem e teclado chegam no lugar certo');

  // O primeiro quadro pode vir pequeno enquanto a conexão acelera: a referência é o monitor.
  const full = await a.app.evaluate(({ screen }) => {
    const d = screen.getPrimaryDisplay();
    return Math.min(Math.round(d.size.width * d.scaleFactor), 1920);
  });
  const keysFrom = async (n, what) => until(async () => { const l = (await inputs()).filter((x) => x.key).map((x) => x.key.join()); return l.length >= n && l; }, what);
  const had = (await keysFrom(0, 'teclas') || []).length;
  await v.evaluate(() => {
    document.getElementById('video').focus();
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'PrintScreen' }));
  });
  await v.selectOption('#keys', 'AltLeft+Tab');
  assert.deepStrictEqual((await keysFrom(had + 6, 'atalhos')).slice(had),
    ['PrintScreen,true', 'PrintScreen,false', 'AltLeft,true', 'Tab,true', 'Tab,false', 'AltLeft,false']);
  ok('Print Screen e Alt+Tab chegam completos');

  // O Windows descarta os comandos em silêncio quando pede uma senha: quem acessa precisa saber.
  const front = (exe) => a.app.evaluate((_e, x) => global.__nearhand.input.pretend(x), exe);
  const wiggle = async () => { for (let i = 1; i <= 5; i++) { await v.mouse.move(box.x + i * 40, box.y + 120 + Math.random() * 40); await new Promise((r) => setTimeout(r, 60)); } };
  await wiggle(); await new Promise((r) => setTimeout(r, 900));
  assert(await v.isHidden('#stuck'), 'aviso de bloqueio sem bloqueio');
  for (const [exe, says] of [['CredentialUIBroker.exe', /pedindo uma senha/], ['', /tela protegida/], ['Taskmgr.exe', /\(Taskmgr\)/]]) {
    await front(exe); await wiggle();
    await until(async () => (await v.isVisible('#stuck')) && says.test(await v.textContent('#stuck')), 'aviso de bloqueio ' + exe, 5000);
    if (process.env.SHOTS && says.test('(Taskmgr)') === false && exe) await v.screenshot({ path: path.join(process.env.SHOTS, 'bloqueio.png') });
    await front(null);
    await until(() => v.isHidden('#stuck'), 'aviso some quando volta', 5000);
  }
  ok('se o Windows de lá bloquear mouse e teclado, quem acessa é avisado, e o aviso some quando volta');

  // Clicar numa janela do Nearhand segura o processo principal dele. Os comandos têm de passar assim mesmo.
  const jam = a.app.evaluate(() => {
    const from = Date.now();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500);
    return [from, Date.now()];
  });
  await new Promise((r) => setTimeout(r, 500));
  for (let i = 1; i <= 5; i++) { await v.mouse.move(box.x + i * 50, box.y + 150); await new Promise((r) => setTimeout(r, 100)); }
  await v.mouse.down(); await v.mouse.up();
  const [from, to] = await jam;
  const during = await until(async () => {
    const l = (await inputs()).filter((x) => x.mouse && x.at > from && x.at < to - 500);
    return l.some((x) => x.mouse[3] === 0x04) && l;
  }, 'comandos com o processo principal travado');
  ok(`${during.length} comandos passaram com a janela travada`);
  for (const [q, w] of [['2', 960], ['0', full]]) {
    await v.selectOption('#quality', q);
    await until(() => v.evaluate((x) => document.getElementById('video').videoWidth === x, w), 'qualidade ' + q).catch((e) => {
      console.log(fs.readFileSync(path.join(a.dir, 'desempenho.log'), 'utf8').split('\n').filter((l) => !/via=2/.test(l)).slice(-22).join('\n'));
      throw e;
    });
  }
  await v.selectOption('#quality', 'auto');
  const diag = await until(async () => fs.readFileSync(path.join(a.dir, 'desempenho.log'), 'utf8').split('\n').find((l) => /ctl=.*rapidos=/.test(l)), 'registro');
  ok('qualidade muda e o desempenho fica registrado: ' + diag);

  await b.app.evaluate(() => { global.__nearhand.fake.text = 'copiado no trabalho ção'; });
  await until(() => a.app.evaluate(() => global.__nearhand.fake.text === 'copiado no trabalho ção'), 'clipboard ida');
  await a.app.evaluate(() => { global.__nearhand.fake.text = 'copiado em casa'; });
  await until(() => b.app.evaluate(() => global.__nearhand.fake.text === 'copiado em casa'), 'clipboard volta');
  // O simulado não pode esconder uma mudança do Electron: a leitura de verdade (só leitura) tem de devolver texto ou PNG.
  const real = await a.app.evaluate(async () => {
    const c = global.__nearhand.realClip(); const got = await c.read();
    return typeof c.seq() === 'number' && (got === null || typeof got.text === 'string' || got.png.readUInt32BE(0) === 0x89504e47);
  });
  assert(real, 'leitura da área de transferência real');
  ok('texto copiado passa nos dois sentidos');

  const picture = (seed) => a.app.evaluate(({ nativeImage }, n) => {
    const b = Buffer.alloc(1600 * 900 * 4); let x = n; // ruído: não comprime, vira um PNG de vários MB
    for (let i = 0; i < b.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = i % 4 === 3 ? 255 : x >> 16; }
    return nativeImage.createFromBitmap(b, { width: 1600, height: 900 }).toPNG().toString('base64');
  }, seed);
  const put = (x, image) => x.app.evaluate((_e, i) => { Object.assign(global.__nearhand.fake, { text: '', image: i }); }, image);
  const has = (x, image) => x.app.evaluate((_e, i) => global.__nearhand.fake.image === i, image);
  const [one, two, three] = [await picture(1), await picture(2), await picture(3)];
  let since = Date.now();
  await put(b, one); await until(() => has(a, one), 'print do trabalho para casa');
  const took = Date.now() - since;
  await until(async () => /pronta para colar no outro/.test(await v.textContent('#toast')), 'aviso de imagem entregue');
  await put(a, two); await until(() => has(b, two), 'print de casa para o trabalho');
  ok(`print passa nos dois sentidos (${(one.length * 0.75 / 1048576).toFixed(1)} MB em ${took} ms)`);
  // Copiar um texto logo depois do print: o texto é o que vale, a imagem não pode chegar por cima.
  await put(b, three); await new Promise((r) => setTimeout(r, 260));
  await b.app.evaluate(() => { global.__nearhand.fake.text = 'o último vale'; });
  await until(() => a.app.evaluate(() => global.__nearhand.fake.text === 'o último vale'), 'texto depois do print');
  await new Promise((r) => setTimeout(r, 1500));
  assert.strictEqual(await a.app.evaluate(() => global.__nearhand.fake.text), 'o último vale', 'a imagem velha passou por cima');
  const long = 'texto longo ção '.repeat(40000);
  await b.app.evaluate((_e, t) => { global.__nearhand.fake.text = t; }, long);
  await until(() => a.app.evaluate((_e, t) => global.__nearhand.fake.text === t, long), 'texto longo');
  ok('vale sempre a última cópia, e texto longo passa inteiro');

  const same = (p) => fs.existsSync(p) && fs.readFileSync(p).equals(fs.readFileSync(big));
  await v.setInputFiles('#picker', big);
  await until(async () => same(path.join(a.dir, 'Downloads', 'foto grande.bin')), 'arquivo enviado');
  await v.click('#receive');
  await until(async () => same(path.join(b.dir, 'Downloads', 'foto grande.bin')), 'arquivo recebido');
  ok('arquivo de 9 MB idêntico nos dois sentidos');

  // Arrastado para cima da imagem, cai na pasta que está naquele ponto da tela de casa.
  const target = path.join(tmp, 'Fotos da praia'); fs.mkdirSync(target);
  await a.app.evaluate((_e, dirs) => {
    global.__drops = [];
    global.__nearhand.fake.place = async (px, py) => { global.__drops.push([px, py]); return px < 0.5 ? dirs[0] : px < 0.7 ? dirs[1] : null; };
  }, [target, path.join(tmp, 'pasta que sumiu')]);
  const dropAt = (fx, names) => v.evaluate(([f, list]) => {
    const el = document.getElementById('video'); const r = el.getBoundingClientRect();
    const k = Math.min(r.width / el.videoWidth, r.height / el.videoHeight);
    const w = el.videoWidth * k; const dt = new DataTransfer();
    for (const n of list) dt.items.add(new File(['conteúdo de ' + n], n));
    const o = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + (r.width - w) / 2 + w * f, clientY: r.top + r.height / 2 };
    el.dispatchEvent(new DragEvent('dragover', o)); el.dispatchEvent(new DragEvent('drop', o));
  }, [fx, names]);
  const reads = (...p) => { try { return fs.readFileSync(path.join(...p), 'utf8'); } catch { return null; } };
  await dropAt(0.25, ['um.txt', 'dois.txt']);
  await until(async () => reads(target, 'um.txt') === 'conteúdo de um.txt' && reads(target, 'dois.txt') === 'conteúdo de dois.txt', 'arquivos na pasta');
  await until(async () => /pasta Fotos da praia/.test(await v.textContent('#toast')), 'aviso com a pasta');
  const drops = await a.app.evaluate(() => global.__drops);
  assert.strictEqual(drops.length, 1, 'uma pergunta por gesto');
  assert(Math.abs(drops[0][0] - 0.25) < 0.01 && Math.abs(drops[0][1] - 0.5) < 0.01, 'ponto: ' + drops[0]);
  await dropAt(0.25, ['um.txt']);
  await until(async () => reads(target, 'um (2).txt'), 'nome repetido não apaga o que já existe');
  await dropAt(0.6, ['sumiu.txt']); await dropAt(0.9, ['sem lugar.txt']);
  await until(async () => reads(a.dir, 'Downloads', 'sumiu.txt') && reads(a.dir, 'Downloads', 'sem lugar.txt'), 'sem pasta, vai para Downloads');
  assert(!fs.readdirSync(target).some((n) => n.endsWith('.parcial')), 'sobrou pedaço de arquivo');
  // A consulta de verdade ao Windows (só leitura) tem de responder também dentro do app instalado.
  const asked = await a.app.evaluate(async () => { const t = Date.now(); const dir = await global.__nearhand.folderAt(50, 50, 'mesa', { hwnd: '0' }).catch(() => 'erro'); return [dir, Date.now() - t]; });
  assert(asked[0] !== 'erro' && asked[1] < 3500, 'consulta da pasta: ' + asked);
  const denied = await v.evaluate(() => window.nearhand.call('file-place', 0.1, 0.1).then(() => 'entrou', () => 'barrado'));
  assert.strictEqual(denied, 'barrado');
  ok('arquivo arrastado cai na pasta onde foi solto; sem pasta ali, vai para Downloads');

  assert.strictEqual(await b.page.locator('.machine').count(), 1);
  const saved = fs.readFileSync(path.join(b.dir, 'nearhand.json'), 'utf8');
  assert(!saved.includes(code.replaceAll('-', '')), 'código salvo sem cifra');
  ok('computador salvo sozinho, com o código cifrado');

  await b.page.click('text=Renomear');
  await b.page.fill('#list input', 'PC de casa');
  await b.page.keyboard.press('Enter');
  await until(async () => (await b.page.textContent('.machine')) === 'PC de casa', 'renomear');
  ok('renomear');

  // queda: a conexão some sem aviso e precisa voltar sozinha
  await a.page.reload();
  await v.waitForSelector('#overlay:not([hidden])', { timeout: 30000 });
  await v.waitForSelector('#overlay', { state: 'hidden', timeout: 20000 });
  log = await inputs();
  assert(log.some((x) => x.key?.[0] === 'ShiftLeft' && !x.key[1]), 'Shift ficou preso');
  ok('queda: reconecta sozinho e não deixa tecla presa');

  await v.click('#close').catch(() => {});
  await a.page.waitForSelector('#status[data-s=ready]');
  v = await openViewer(b, () => b.page.click('.machine'));
  await v.waitForSelector('#overlay', { state: 'hidden', timeout: 20000 });
  ok('um clique no computador salvo conecta, sem pedir a senha de novo');

  // Um estranho que descobriu o código
  const c = await launch('estranho', env);
  const enter = async () => {
    const [w] = await Promise.all([c.app.waitForEvent('window'), (async () => {
      await c.page.fill('#target', code); await c.page.click('#form .primary');
    })()]);
    return w;
  };
  await a.page.evaluate(() => {
    const m = navigator.mediaDevices; const real = m.getUserMedia.bind(m);
    window.__captures = 0;
    m.getUserMedia = (o) => { window.__captures++; return real(o); };
  });
  const restarts = () => (fs.readFileSync(path.join(a.dir, 'desempenho.log'), 'utf8').match(/imagem presa|captura reiniciada/g) || []).length;
  const before = restarts();
  const x = await enter();
  const pin2 = await pinOf(a).catch(async (e) => {
    console.log('  estranho viu:', await x.textContent('#o-title'), '|', await x.textContent('#o-detail'));
    throw e;
  });
  for (let i = 0; i < 3; i++) {
    await typePin(x, wrongOf(pin2));
    if (i < 2) await until(async () => /tente de novo/.test(await x.textContent('#o-title')), 'nova tentativa');
  }
  await until(async () => (await x.textContent('#o-title')) === 'Senha errada', 'estranho barrado');
  await x.click('#retry');
  await until(async () => /bloqueado/.test(await x.textContent('#o-title')), 'estranho bloqueado');
  // Ao fechar, o navegador deixa um quadro vazio de 2x2; a tela de casa não pode ter chegado nem sido capturada.
  assert(await x.evaluate(() => document.getElementById('video').videoWidth) <= 2, 'estranho viu a tela');
  // Quem já está conectado pode ter a captura refeita (fica no registro); qualquer outra seria do estranho.
  await new Promise((r) => setTimeout(r, 300));
  assert.strictEqual(await a.page.evaluate(() => window.__captures), restarts() - before, 'a tela foi capturada para o estranho');
  assert(await v.isHidden('#overlay'), 'o estranho derrubou a sessão de quem já estava');
  ok(`estranho com o código: 3 erros, bloqueado, não vê a tela e não derruba quem está usando (capturas refeitas: ${restarts() - before})`);
  const forged = await a.page.evaluate(async () => {
    const id = (await window.nearhand.call('state')).trusted[0].id;
    const r = await window.nearhand.call('gate-check', { sid: 'falso', name: 'falso', pub: btoa(id), sig: 'AAAA', text: 'nearhand-acesso|x' });
    const h = await window.nearhand.call('hosting', 'falso', 'falso').then(() => 'entrou', () => 'barrado');
    return [r, h];
  });
  assert.deepStrictEqual(forged, ['bad', 'barrado']);
  ok('identidade falsa é barrada');

  const bannerPage = await until(async () => a.app.windows().find((w) => w.url().endsWith('banner.html')), 'aviso');
  await until(async () => (await bannerPage.textContent('#who')).length > 0, 'texto do aviso');
  const width = () => bannerPage.evaluate(() => window.innerWidth);
  if (process.env.SHOTS) await bannerPage.screenshot({ path: path.join(process.env.SHOTS, 'painel.png') });
  await bannerPage.click('#hide');
  await until(async () => (await width()) < 40 && await bannerPage.isVisible('#tab'), 'painel vira orelhinha');
  if (process.env.SHOTS) await bannerPage.screenshot({ path: path.join(process.env.SHOTS, 'orelhinha.png') });
  await bannerPage.click('#tab');
  await until(async () => (await width()) > 200 && await bannerPage.isVisible('#panel'), 'orelhinha abre o painel');
  ok('o painel recolhe para uma orelhinha e volta');
  await bannerPage.click('#stop').catch(() => {});
  await until(async () => (await v.textContent('#o-title')) === 'Acesso encerrado', 'encerrar pelo aviso');
  ok('o PC acessado vê o aviso e pode encerrar');

  await a.page.evaluate(async () => window.nearhand.call('remove-trusted', (await window.nearhand.call('state')).trusted[0].id));
  await v.click('#retry');
  await until(async () => /bloqueado|ainda não foi aprovado/.test(await v.textContent('#o-title')), 'PC removido volta a ser novo');
  ok('PC removido da lista perde o acesso');

  await a.page.click('#renew'); await a.page.click('#renew');
  await until(async () => (await a.page.textContent('#code')) !== code, 'código novo');
  await a.page.waitForSelector('#status[data-s=ready]');
  await until(() => v.isVisible('#retry'), 'botão de tentar');
  await v.click('#retry');
  await until(async () => (await v.textContent('#o-title')) === 'Computador não encontrado', 'código antigo recusado', 40000);
  ok('trocar o código corta o acesso antigo');
});
