const { app, BrowserWindow, Menu, Tray, clipboard, desktopCapturer, dialog, ipcMain,
  MessageChannelMain, nativeImage, nativeTheme, powerSaveBlocker, safeStorage, screen, session, utilityProcess } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { newDevice, signAs, createGate } = require('./trust');

// Só para os testes: janelas fora da tela, sem mexer no mouse, no teclado nem no clipboard reais.
const TEST = process.env.NEARHAND_TEST_DIR || null;
if (TEST) app.setPath('userData', TEST);

app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const RELAYS = process.env.NEARHAND_RELAYS ? process.env.NEARHAND_RELAYS.split(',') : [
  'wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://nostr.mom',
  'wss://relay.snort.social', 'wss://offchain.pub',
];
const STUN = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478', 'stun:stun.nextcloud.com:443'];

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 letras sem I, O, 0, 1
const newCode = () => Array.from(crypto.randomBytes(12), (b) => ALPHABET[b & 31]).join('');
const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const validCode = (s) => s.length === 12 && [...s].every((c) => ALPHABET.includes(c));

let home; let banner; let tray; let input; let store; let blocker = null; let quitting = false;
let hosting = false; let displayId = null;
const viewers = new Map(); // webContents.id -> { win, code, save, machineId, name }

/* ---------- dados salvos (códigos cifrados pelo Windows) ---------- */
const storeFile = () => path.join(app.getPath('userData'), 'nearhand.json');
const seal = (s) => safeStorage.encryptString(s).toString('base64');
const unseal = (s) => safeStorage.decryptString(Buffer.from(s, 'base64'));

function loadStore() {
  const base = { code: null, enabled: true, ask: false, always: false, light: false, turn: null, machines: [], device: null, trusted: [] };
  try { store = { ...base, ...JSON.parse(fs.readFileSync(storeFile(), 'utf8')) }; } catch { store = base; }
  try { if (!validCode(unseal(store.code))) throw 0; } catch { store.code = seal(newCode()); saveStore(); }
  try { signAs(unseal(store.device), ''); } catch { store.device = seal(newDevice()); saveStore(); }
}
function saveStore() {
  const tmp = storeFile() + '.tmp';
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(store, null, 1));
  fs.renameSync(tmp, storeFile());
}
function turnServer() {
  if (!store.turn) return null;
  try { return JSON.parse(unseal(store.turn)); } catch { return null; }
}
function network() {
  const ice = [{ urls: STUN }];
  const t = turnServer();
  if (t?.urls) ice.push(t);
  return { relays: RELAYS, ice, name: os.hostname() };
}
function publicState() {
  return {
    ...network(), code: unseal(store.code), enabled: store.enabled, ask: store.ask, always: store.always, light: store.light,
    turn: turnServer(), machines: store.machines.map(({ id, name }) => ({ id, name })),
    trusted: store.trusted, version: app.getVersion(),
  };
}
const refresh = () => home?.webContents.send('state', publicState());

/* ---------- janelas ---------- */
function makeWindow(opts, file) {
  const win = new BrowserWindow({
    autoHideMenuBar: true, icon: path.join(__dirname, 'icon.png'), backgroundColor: store.light ? '#f4f1ea' : '#161a18', ...opts, show: false,
    ...(TEST ? { x: -30000, y: -30000, skipTaskbar: true, focusable: false } : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, file));
  return win;
}
const reveal = (win) => {
  if (win.isMinimized()) win.restore();
  if (TEST) win.showInactive(); else { win.show(); win.focus(); }
};

function createHome() {
  home = makeWindow({ width: 820, height: 600, minWidth: 640, minHeight: 520, title: `Nearhand ${app.getVersion()}` }, 'home.html');
  home.webContents.on('did-finish-load', () => input.link());
  home.once('ready-to-show', () => { if (!process.argv.includes('--oculto')) reveal(home); });
  // Fechar ou minimizar deixa o PC acessível pela bandeja; "Sair" encerra de verdade.
  home.on('minimize', () => home.hide());
  home.on('close', (e) => { if (!quitting) { e.preventDefault(); home.hide(); } });
}

function openViewer({ code, name, machineId, save }) {
  const title = name || 'Conectando';
  const win = makeWindow({ width: 1280, height: 800, minWidth: 480, minHeight: 320, title }, 'viewer.html');
  const id = win.webContents.id;
  viewers.set(id, { win, code, name, machineId, save });
  win.once('ready-to-show', () => reveal(win));
  win.on('closed', () => { viewers.delete(id); watchClipboard(); });
}

/* Painel de quem está sendo controlado: encostado na direita, recolhe e deixa só uma orelhinha.
   Sem área de arrastar: arrastar seguraria este processo (ver input-process.js). */
let panelOpen = true;
function panelBounds() {
  const a = screen.getPrimaryDisplay().workArea;
  const [width, height] = panelOpen ? [272, 138] : [22, 84];
  return { width, height, x: a.x + a.width - width, y: a.y + a.height - 138 - 24 + (138 - height) / 2 };
}
function placePanel() {
  if (!banner) return;
  const b = panelBounds();
  banner.setBounds(TEST ? { ...b, x: -30000, y: -30000 } : b);
}

function setHosting(name) {
  hosting = !!name;
  banner?.destroy(); banner = null;
  if (hosting) {
    panelOpen = true; // sessão nova sempre começa aberta, para ninguém deixar de ver
    banner = makeWindow({
      ...panelBounds(), frame: false, thickFrame: false, roundedCorners: false, resizable: false, minimizable: false,
      maximizable: false, alwaysOnTop: true, skipTaskbar: true, focusable: false,
    }, 'banner.html');
    banner.setAlwaysOnTop(true, 'screen-saver');
    const since = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    banner.once('ready-to-show', () => { banner?.webContents.send('banner', { name, since, open: panelOpen }); banner?.showInactive(); });
  }
  tray?.setToolTip(hosting ? `Nearhand: ${name} está neste PC` : `Nearhand ${app.getVersion()}`);
  watchClipboard();
  return input.hosting(hosting);
}

/* ---------- PCs novos: senha de uso único na tela deste PC ---------- */
let pinWin = null; let hostingSid = null;
const gate = createGate({
  list: () => store.trusted,
  add: (pc) => { store.trusted.push(pc); saveStore(); refresh(); },
  show: (request) => {
    pinWin?.destroy(); pinWin = null;
    if (!request) return;
    const a = screen.getPrimaryDisplay().workArea;
    pinWin = makeWindow({
      width: 300, height: 226, x: a.x + a.width - 300, y: a.y + a.height - 226 - 24 - 138 - 12, frame: false, thickFrame: false,
      roundedCorners: false, resizable: false, minimizable: false, maximizable: false, alwaysOnTop: true, skipTaskbar: true, focusable: false,
    }, 'pin.html');
    pinWin.setAlwaysOnTop(true, 'screen-saver');
    pinWin.once('ready-to-show', () => { pinWin?.webContents.send('pin', request); pinWin?.showInactive(); });
  },
});

/* ---------- mouse e teclado (processo separado, ver input-process.js) ---------- */
function startInput() {
  const simulated = !!TEST && !process.env.NEARHAND_TEST_REAL_INPUT;
  const me = { log: [], count: { ok: 0, recusado: 0 } };
  let child;
  const rect = () => {
    const d = screen.getAllDisplays().find((s) => String(s.id) === displayId) || screen.getPrimaryDisplay();
    return screen.dipToScreenRect(null, d.bounds);
  };
  me.setDisplay = () => child.postMessage({ display: rect() });
  // Só termina quando o processo confirma: um comando que chegasse antes seria descartado.
  let id = 0; const waiting = new Map();
  me.hosting = (on) => new Promise((done) => {
    waiting.set(++id, done);
    const mine = id;
    setTimeout(() => { if (waiting.delete(mine)) done(); }, 2000);
    child.postMessage({ on, id: mine });
  });
  /** Liga a página que recebe a conexão direto ao processo, sem passar por este aqui. */
  me.link = () => {
    if (!home || home.isDestroyed()) return;
    const { port1, port2 } = new MessageChannelMain();
    child.postMessage({ display: rect() }, [port1]);
    home.webContents.postMessage('input-port', null, [port2]);
  };
  const start = () => {
    child = utilityProcess.fork(path.join(__dirname, 'input-process.js'), simulated ? ['--simulado'] : [], { serviceName: 'Nearhand Input' });
    child.on('message', (m) => {
      if (m.ack) { waiting.get(m.ack)?.(); waiting.delete(m.ack); return; }
      me.count = m.count; if (TEST) me.log.push(...m.log);
    });
    child.once('exit', () => { if (!quitting) setTimeout(() => { start(); me.link(); me.hosting(hosting); }, 300); });
  };
  start();
  for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, () => { me.setDisplay(); placePanel(); });
  return me;
}

/* ---------- área de transferência ---------- */
const fake = { text: '' };
const clip = TEST
  ? { readText: () => fake.text, writeText: (t) => { fake.text = t; } } : clipboard;
let clipTimer = null; let lastClip = '';
function watchClipboard() {
  const need = hosting || viewers.size > 0;
  if (need && !clipTimer) {
    lastClip = clip.readText();
    clipTimer = setInterval(() => {
      const now = clip.readText();
      if (!now || now === lastClip) return;
      lastClip = now;
      if (hosting) home.webContents.send('clip', now);
      for (const v of viewers.values()) v.win.webContents.send('clip', now);
    }, 700);
  } else if (!need && clipTimer) { clearInterval(clipTimer); clipTimer = null; }
}

/* ---------- arquivos ---------- */
const incoming = new Map();
const outgoing = new Map();
const downloads = () => (TEST ? path.join(TEST, 'Downloads') : app.getPath('downloads'));
function safeName(name) {
  let n = path.win32.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 150);
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
  return n;
}
function freePath(name) {
  const { name: base, ext } = path.parse(name);
  let p = path.join(downloads(), name);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(downloads(), `${base} (${i})${ext}`);
  return p;
}

/* ---------- pedidos das janelas ---------- */
const isHome = (e) => home && e.sender === home.webContents;
const viewerOf = (e) => viewers.get(e.sender.id);
function handle(name, who, fn) {
  ipcMain.handle(name, (e, ...a) => {
    if (!who(e)) throw new Error('não permitido');
    return fn(e, ...a);
  });
}
const any = (e) => isHome(e) || !!viewerOf(e);

function registerIpc() {
  handle('state', isHome, () => publicState());
  handle('set', isHome, (_e, k, v) => {
    if (!['enabled', 'ask', 'always', 'light'].includes(k)) return;
    store[k] = !!v; saveStore(); applyAlways(); applyTheme(); refresh();
  });
  handle('set-turn', isHome, (_e, t) => {
    const urls = String(t?.urls || '').trim();
    if (urls && !/^turns?:[^\s]+$/.test(urls)) return false;
    store.turn = urls ? seal(JSON.stringify({ urls, username: String(t.username || ''), credential: String(t.credential || '') })) : null;
    saveStore(); refresh(); return true;
  });
  handle('new-code', isHome, () => { store.code = seal(newCode()); saveStore(); refresh(); });
  handle('copy', isHome, (_e, s) => clip.writeText(String(s)));
  handle('connect', isHome, (_e, { code, save }) => {
    const c = cleanCode(code);
    if (!validCode(c)) return 'O código tem 12 letras e números. Confira se não faltou nada.';
    if (!TEST && c === unseal(store.code)) return 'Esse é o código deste próprio computador.';
    const known = store.machines.find((m) => { try { return unseal(m.code) === c; } catch { return false; } });
    openViewer({ code: c, save: !!save, name: known?.name, machineId: known?.id });
    return null;
  });
  handle('open-machine', isHome, (_e, id) => {
    const m = store.machines.find((x) => x.id === id);
    if (!m) return null;
    const open = [...viewers.values()].find((v) => v.machineId === id);
    if (open) { reveal(open.win); return null; }
    try { openViewer({ code: unseal(m.code), name: m.name, machineId: id }); return null; } catch {
      return 'Não consegui ler o código salvo. Remova este computador e conecte de novo.';
    }
  });
  handle('rename-machine', isHome, (_e, id, name) => {
    const m = store.machines.find((x) => x.id === id);
    const n = String(name).trim().slice(0, 60);
    if (m && n) { m.name = n; saveStore(); }
    refresh();
  });
  handle('remove-machine', isHome, (_e, id) => {
    store.machines = store.machines.filter((m) => m.id !== id); saveStore(); refresh();
  });

  // este PC sendo acessado
  handle('screens', isHome, async () => {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    const primary = String(screen.getPrimaryDisplay().id);
    return sources.map((s) => ({ source: s.id, display: s.display_id, primary: s.display_id === primary }));
  });
  handle('use-display', isHome, (_e, id) => { displayId = String(id); input.setDisplay(); });
  handle('hosting', isHome, (_e, name, sid) => {
    // Última barreira: sem autorização registrada aqui, nenhum comando é aceito.
    if (name && !gate.deviceOf(sid)) throw new Error('não autorizado');
    hostingSid = name ? sid : null;
    return setHosting(name ? String(name).slice(0, 60) : null);
  });
  handle('gate-check', isHome, (_e, p) => gate.check({ ...p, sid: String(p.sid), name: String(p.name).slice(0, 60) }));
  handle('gate-pin', isHome, (_e, sid, typed) => gate.enter(String(sid), typed));
  handle('gate-forget', isHome, (_e, sid) => gate.forget(String(sid)));
  handle('remove-trusted', isHome, (_e, id) => {
    const live = hostingSid && gate.deviceOf(hostingSid) === id;
    store.trusted = store.trusted.filter((d) => d.id !== id);
    saveStore(); refresh();
    if (live) home.webContents.send('stop-hosting');
  });
  ipcMain.on('pin-refuse', (e) => {
    if (!pinWin || e.sender !== pinWin.webContents) return;
    const sid = gate.refuse();
    if (sid) home.webContents.send('pin-refused', sid);
  });
  handle('ask', isHome, async (_e, name) => {
    if (TEST) return process.env.NEARHAND_TEST_ACCEPT !== '0';
    const r = await dialog.showMessageBox({
      type: 'question', title: 'Nearhand', buttons: ['Permitir', 'Recusar'], defaultId: 1, cancelId: 1, noLink: true,
      message: `${String(name).slice(0, 60)} quer acessar este computador`,
      detail: 'A pessoa vai ver a sua tela e usar o mouse e o teclado. Permita só se você conhece quem está pedindo.',
      signal: AbortSignal.timeout(60000),
    });
    return r.response === 0;
  });
  // Só números de desempenho da sessão, guardados neste PC, para descobrir a causa de lentidão.
  ipcMain.on('diag', (e, line) => {
    if (!isHome(e)) return;
    const f = path.join(app.getPath('userData'), 'desempenho.log');
    try {
      if (fs.existsSync(f) && fs.statSync(f).size > 300000) fs.renameSync(f, f + '.antigo');
      fs.appendFileSync(f, `${new Date().toLocaleTimeString('pt-BR')} ${String(line).slice(0, 400)} | windows aceitou=${input.count.ok} recusou=${input.count.recusado}\n`);
    } catch { /* o registro nunca pode atrapalhar a sessão */ }
  });
  ipcMain.on('panel', (e, open) => {
    if (!banner || e.sender !== banner.webContents) return;
    panelOpen = !!open;
    placePanel();
    banner.webContents.send('panel', panelOpen);
  });
  ipcMain.on('stop-hosting', (e) => { if (banner && e.sender === banner.webContents) home.webContents.send('stop-hosting'); });

  // este PC acessando outro
  handle('viewer-info', (e) => !!viewerOf(e), (e) => {
    const v = viewerOf(e);
    watchClipboard();
    return { ...network(), code: v.code, title: v.name || null };
  });
  handle('device-sign', (e) => !!viewerOf(e), (_e, text) => {
    // Assina só pedidos de acesso do Nearhand, nunca um texto qualquer.
    if (!String(text).startsWith('nearhand-acesso|')) throw new Error('texto');
    return signAs(unseal(store.device), String(text));
  });
  handle('viewer-connected', (e) => !!viewerOf(e), (e, hostName) => {
    const v = viewerOf(e);
    if (v.save && !v.machineId) {
      v.machineId = crypto.randomUUID();
      v.name = String(hostName).slice(0, 60) || 'Computador';
      store.machines.push({ id: v.machineId, name: v.name, code: seal(v.code) });
      saveStore(); refresh();
    }
    const name = v.name || String(hostName).slice(0, 60);
    v.win.setTitle(name);
    return name;
  });

  // comum
  handle('clip-write', any, (_e, s) => { lastClip = String(s); clip.writeText(lastClip); });
  handle('file-begin', any, async (e, name) => {
    const id = crypto.randomUUID();
    fs.mkdirSync(downloads(), { recursive: true });
    const final = safeName(name);
    const part = path.join(downloads(), `${final}.${id.slice(0, 8)}.parcial`);
    incoming.set(id, { owner: e.sender.id, final, part, fh: await fs.promises.open(part, 'wx') });
    return id;
  });
  const mine = (map, e, id) => { const f = map.get(id); if (f?.owner !== e.sender.id) throw new Error('arquivo'); return f; };
  handle('file-write', any, (e, id, buf) => mine(incoming, e, id).fh.write(Buffer.from(buf)).then(() => {}));
  handle('file-end', any, async (e, id) => {
    const f = mine(incoming, e, id);
    incoming.delete(id);
    await f.fh.close();
    const p = freePath(f.final);
    fs.renameSync(f.part, p);
    return path.basename(p);
  });
  handle('file-abort', any, async (e, id) => {
    const f = mine(incoming, e, id);
    incoming.delete(id);
    await f.fh.close();
    fs.rmSync(f.part, { force: true });
  });
  // "Receber arquivo": a janela de escolha abre no PC acessado e quem controla escolhe por ela.
  handle('file-pick', isHome, async (e) => {
    const files = process.env.NEARHAND_TEST_FILE ? [process.env.NEARHAND_TEST_FILE]
      : (await dialog.showOpenDialog({ title: 'Escolha o que enviar para quem está acessando', properties: ['openFile', 'multiSelections'] })).filePaths;
    return Promise.all(files.map(async (p) => {
      const id = crypto.randomUUID();
      const fh = await fs.promises.open(p, 'r');
      outgoing.set(id, { owner: e.sender.id, fh });
      return { id, name: path.basename(p), size: (await fh.stat()).size };
    }));
  });
  handle('file-read', isHome, async (e, id, off, len) => {
    const b = Buffer.alloc(Math.min(len, 1 << 20));
    const { bytesRead } = await mine(outgoing, e, id).fh.read(b, 0, b.length, off);
    return b.subarray(0, bytesRead);
  });
  handle('file-close', isHome, async (e, id) => { const f = mine(outgoing, e, id); outgoing.delete(id); await f.fh.close(); });
}

/* Escuro por padrão. O CSS de todas as janelas segue esta escolha, não a do Windows. */
function applyTheme() { nativeTheme.themeSource = store.light ? 'light' : 'dark'; }

/* ---------- sempre disponível ---------- */
function applyAlways() {
  const on = store.always && store.enabled;
  if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-app-suspension');
  if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
  if (app.isPackaged && !TEST) {
    app.setLoginItemSettings({
      openAtLogin: store.always, args: ['--oculto'],
      path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    });
  }
}

if (!TEST && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => home && reveal(home));
  app.on('before-quit', () => { quitting = true; input?.hosting(false); });
  app.on('window-all-closed', () => {});
  app.whenReady().then(() => {
    const allowed = ['media', 'display-capture', 'fullscreen', 'keyboardLock'];
    session.defaultSession.setPermissionRequestHandler((_w, p, cb) => cb(allowed.includes(p)));
    session.defaultSession.setPermissionCheckHandler((_w, p) => allowed.includes(p));
    loadStore();
    applyTheme();
    input = startInput();
    if (TEST) global.__nearhand = { input, fake };
    registerIpc();
    createHome();
    applyAlways();
    if (!TEST) {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 16, height: 16 }));
      tray.setToolTip(`Nearhand ${app.getVersion()}`);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Abrir', click: () => reveal(home) },
        { label: 'Sair (este PC deixa de ser acessível)', click: () => app.quit() },
      ]));
      tray.on('click', () => reveal(home));
    }
  });
}
