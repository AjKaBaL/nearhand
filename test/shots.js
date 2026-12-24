// Imagens da apresentação (pasta docs), tiradas fora da tela com nomes e área de trabalho de mentira.
//   npm run shots
const path = require('node:path');
const { launch, until, ok, start, openViewer, pinOf, typePin, run } = require('./lib');

const docs = path.join(__dirname, '..', 'docs');
const snap = async (page, name) => { await page.screenshot({ path: path.join(docs, name + '.png') }); ok(name); };

/** Troca a captura da tela real por uma área de trabalho desenhada. */
function fakeDesktop() {
  navigator.mediaDevices.getUserMedia = async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 });
    const g = c.getContext('2d');
    const box = (x, y, w, h, color, r = 0) => { g.fillStyle = color; g.beginPath(); g.roundRect(x, y, w, h, r); g.fill(); };
    const text = (s, x, y, size, color, weight = 400) => { g.fillStyle = color; g.font = `${weight} ${size}px "Segoe UI"`; g.fillText(s, x, y); };
    const draw = () => {
      box(0, 0, 1920, 1080, '#20343c');
      g.fillStyle = '#294650'; g.beginPath(); g.moveTo(0, 760); g.lineTo(520, 420); g.lineTo(900, 700); g.lineTo(1360, 330); g.lineTo(1920, 740); g.lineTo(1920, 1080); g.lineTo(0, 1080); g.fill();
      ['Projects', 'Photos', 'Invoices'].forEach((s, i) => { const y = 60 + i * 150; box(56, y, 74, 14, '#d9a441', 4); box(56, y + 8, 88, 60, '#e8b956', 6); text(s, 58, y + 100, 22, '#fff'); });
      box(300, 110, 1040, 760, '#fbfaf7', 10); box(300, 110, 1040, 54, '#ece8de', 10); text('Quarterly report', 324, 146, 22, '#333');
      text('Sales by month', 360, 236, 38, '#22312c', 600); text('Updated today', 360, 276, 22, '#7a827e');
      [180, 240, 210, 300, 280, 360, 410, 390].forEach((h, i) => { box(370 + i * 116, 780 - h, 72, h, i === 6 ? '#c8553d' : '#2f8c6a', 4); text(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug'][i], 384 + i * 116, 816, 22, '#7a827e'); });
      box(1250, 420, 520, 440, '#ffffff', 10); box(1250, 420, 520, 54, '#dfe7e3', 10); text('Notes', 1274, 456, 22, '#333');
      ['Send the report', 'Back up the photos', 'Reply to Ana', 'Book the train'].forEach((s, i) => { box(1286, 512 + i * 74, 28, 28, i < 2 ? '#2f8c6a' : '#cfd6d2', 6); text(s, 1334, 535 + i * 74, 26, '#333'); });
      box(0, 1024, 1920, 56, '#14211f'); ['#5aa9e6', '#e8b956', '#2f8c6a', '#c8553d'].forEach((k, i) => box(850 + i * 58, 1036, 34, 34, k, 7)); text('10:24', 1836, 1060, 22, '#fff');
    };
    draw(); setInterval(draw, 200);
    return c.captureStream(15);
  };
}

run(async () => {
  const env = await start();
  const lang = { ...env, NEARHAND_TEST_LANG: 'en' };
  const [a, b] = await Promise.all([launch('casa', { ...lang, NEARHAND_TEST_NAME: 'Home PC' }), launch('trabalho', { ...lang, NEARHAND_TEST_NAME: 'Office PC' })]);
  await a.page.evaluate(fakeDesktop);
  const code = await a.page.textContent('#code');
  const v = await openViewer(b, async () => { await b.page.fill('#target', code); await b.page.click('#form .primary'); });
  const pin = await pinOf(a);
  await snap(a.app.windows().find((w) => w.url().endsWith('pin.html')), 'approve');
  await typePin(v, pin);
  await v.waitForSelector('#overlay', { state: 'hidden', timeout: 25000 });
  await v.selectOption('#quality', '0');
  await until(() => v.evaluate(() => document.getElementById('video').videoWidth === 1920), 'imagem cheia', 30000);
  await new Promise((r) => setTimeout(r, 3000));
  await v.evaluate(() => { document.getElementById('toast').hidden = true; });
  await snap(v, 'session');
  const panel = await until(async () => a.app.windows().find((w) => w.url().endsWith('banner.html')), 'painel');
  await panel.waitForSelector('#who:not(:empty)');
  await new Promise((r) => setTimeout(r, 1500));
  await snap(panel, 'panel');
  await v.click('#close').catch(() => {});
  await until(async () => (await a.page.getAttribute('#status', 'data-s')) === 'ready', 'fim');
  await b.page.evaluate(() => { document.getElementById('form').reset(); document.activeElement.blur(); });
  await snap(b.page, 'home');
  await a.page.click('#tab-settings');

  await a.page.click('#phone-start');
  await a.page.evaluate(() => document.activeElement.blur());
  await snap(a.page, 'phone-code');
});
