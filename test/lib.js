// Partes comuns dos testes: relay local, dois Nearhands isolados e fora da tela, e a faxina no fim.
const { _electron } = require('playwright-core');
const { WebSocketServer } = require('ws');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const internet = process.argv.includes('--internet');
const packaged = process.argv.slice(2).find((a) => a.endsWith('.exe'));
const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nearhand-'));
const apps = [];

function relay() {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  const subs = new Map();
  wss.on('connection', (ws) => {
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m[0] === 'REQ') { subs.set(ws, { id: m[1], topics: m[2]['#x'] }); ws.send(JSON.stringify(['EOSE', m[1]])); }
      if (m[0] === 'EVENT') {
        const raw = Buffer.from(m[1].content, 'base64').toString('latin1');
        assert(!/"sdp"|candidate:|"offer"|"answer"|"sid"/.test(raw + m[1].content), 'conteúdo legível no relay');
        for (const [c, s] of subs) if (s.topics.includes(m[1].tags[0][1])) c.send(JSON.stringify(['EVENT', s.id, m[1]]));
      }
    });
    ws.on('close', () => subs.delete(ws));
  });
  return wss;
}

async function launch(name, env = {}) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const app = await _electron.launch({
    colorScheme: null, // sem isto o Playwright força o modo claro
    ...(packaged ? { executablePath: path.resolve(packaged), args: [] } : { executablePath: require('electron'), args: [root] }),
    env: { ...process.env, NEARHAND_TEST_DIR: dir, ...env },
  });
  apps.push(app);
  const page = await app.firstWindow();
  page.on('console', (m) => { if (m.type() === 'error') console.log(`  [${name}]`, m.text()); });
  page.on('pageerror', (e) => console.log(`  [${name}]`, e.message));
  await page.waitForSelector('#status[data-s=ready]', { timeout: 30000 });
  return { app, page, dir };
}
async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn().catch(() => null);
    if (v) return v;
    if (Date.now() > end) throw new Error('não aconteceu: ' + what);
    await new Promise((r) => setTimeout(r, 150));
  }
}
const ok = (t) => console.log('ok  ' + t);

async function start() {
  const wss = internet ? null : relay();
  if (wss) await new Promise((r) => wss.once('listening', r));
  return internet ? {} : { NEARHAND_RELAYS: `ws://127.0.0.1:${wss.address().port}` };
}
/** Clica no que abre uma janela de acesso e devolve a janela. */
async function openViewer(b, click) {
  const [v] = await Promise.all([b.app.waitForEvent('window', { predicate: (w) => !/thanks|pin|banner/.test(w.url()) }), click()]);
  return v;
}
const pinOf = async (x) => {
  const p = await until(async () => x.app.windows().find((w) => w.url().endsWith('pin.html')), 'senha na tela de casa');
  return until(async () => { const t = (await p.textContent('#pin')).replace(/\D/g, ''); return t.length === 6 && t; }, 'senha gerada');
};
const typePin = async (page, pin) => {
  await page.waitForSelector('#pin:not([hidden])', { timeout: 20000 });
  await page.fill('#pin-in', pin); await page.click('#pin button');
};
const wrongOf = (pin) => String((Number(pin) + 1) % 1000000).padStart(6, '0');
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };

function run(test) {
  test().then(() => console.log('\nTudo passou.')).catch((e) => { console.error('\nFALHOU:', e); process.exitCode = 1; }).finally(async () => {
    for (const a of apps) await a.evaluate(({ app }) => app.exit(0)).catch(() => {});
    await new Promise((r) => setTimeout(r, 800));
    try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { console.log('sobrou ' + tmp); }
    process.exit();
  });
}

module.exports = { tmp, launch, until, ok, start, openViewer, pinOf, typePin, wrongOf, shot, run };

