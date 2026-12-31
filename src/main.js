const { app, BrowserWindow, Menu, Tray, desktopCapturer, dialog, ipcMain,
  MessageChannelMain, nativeImage, nativeTheme, powerSaveBlocker, safeStorage, screen, session, shell, utilityProcess } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { newDevice, signAs, createGate, newSecret, newBackup, useCode } = require('./trust');
const { createLogs } = require('./log');
const { folderAt } = require('./where');
const { windowsClipboard, createWatcher } = require('./clipboard');
const i18n = require('./i18n');

// Só para os testes: janelas fora da tela, sem mexer no mouse, no teclado nem no clipboard reais.
const TEST = process.env.NEARHAND_TEST_DIR || null;
if (TEST) app.setPath('userData', TEST);

app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

const RELAYS = process.env.NEARHAND_RELAYS ? process.env.NEARHAND_RELAYS.split(',') : [
  'wss://relay.damus.io', 'wss://nos.lol', 'wss://relay.primal.net', 'wss://nostr.mom',
  'wss://relay.snort.social', 'wss://offchain.pub', 'wss://relay.nostr.net', 'wss://purplerelay.com',
];
const STUN = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478', 'stun:stun.nextcloud.com:443'];

const REPO = 'https://github.com/AjKaBaL/nearhand';
const IDLE = [0, 15, 30, 60, 120]; // minutos
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 letras sem I, O, 0, 1
const newCode = () => Array.from(crypto.randomBytes(12), (b) => ALPHABET[b & 31]).join('');
const cleanCode = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const validCode = (s) => s.length === 12 && [...s].every((c) => ALPHABET.includes(c));

let home; let banner; let tray; let input; let store; let logs; let words; let blocker = null; let quitting = false;
let hosting = false; let displayId = null;
const viewers = new Map(); // webContents.id -> { win, code, save, machineId, name }

/* ---------- dados salvos (códigos cifrados pelo Windows) ---------- */
const storeFile = () => path.join(app.getPath('userData'), 'nearhand.json');
const seal = (s) => safeStorage.encryptString(s).toString('base64');
const unseal = (s) => safeStorage.decryptString(Buffer.from(s, 'base64'));

function loadStore() {
  const base = { code: null, enabled: true, ask: false, always: false, light: false, turn: null, machines: [], device: null, trusted: [],
    lang: 'auto', clip: true, idle: 60, phone: null, thanks: true };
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
/* ---------- idioma: escolhido no app, senão no instalador, senão o do Windows ---------- */
function pickLanguage() {
  if (i18n.LANGS.includes(store.lang)) return store.lang;
  let chosen = null;
  try { chosen = i18n.fromLcid(fs.readFileSync(path.join(path.dirname(process.execPath), 'language.txt'), 'utf8')); } catch { /* portátil */ }
  if (TEST) return process.env.NEARHAND_TEST_LANG || 'pt';
  return chosen || i18n.fromLocales(app.getPreferredSystemLanguages());
}
const t = (text, ...v) => i18n.translate(words.dict, text, ...v);
function applyLanguage() {
  words = i18n.pack(pickLanguage());
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('words', words);
  if (tray) {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: t('Abrir'), click: () => reveal(home) },
      { label: t('Sair (este PC deixa de ser acessível)'), click: () => app.quit() },
    ]));
  }
}

/* ---------- código do celular ---------- */
let pendingPhone = null; // chave mostrada no QR, ainda não confirmada
function phone() {
  if (!store.phone) return null;
  // Se não der para ler, continua ligado e recusa tudo: nunca abre por engano.
  try { return JSON.parse(unseal(store.phone)); } catch { return { secret: null, backup: [] }; }
}
function checkPhone(typed) {
  const p = phone();
  if (!p?.secret || !useCode(p, typed)) return false;
  store.phone = seal(JSON.stringify(p)); saveStore(); refresh();
  return true;
}

function turnServer() {
  if (!store.turn) return null;
  try { return JSON.parse(unseal(store.turn)); } catch { return null; }
}
function network() {
  const ice = [{ urls: STUN }];
  const t = turnServer();
  if (t?.urls) ice.push(t);
  return { relays: RELAYS, ice, name: (TEST && process.env.NEARHAND_TEST_NAME) || os.hostname() };
}
function publicState() {
  return {
    ...network(), code: unseal(store.code), enabled: store.enabled, ask: store.ask, always: store.always, light: store.light,
    turn: turnServer(), machines: store.machines.map(({ id, name }) => ({ id, name })),
    trusted: store.trusted, version: app.getVersion(),
    lang: store.lang, clip: store.clip, thanks: store.thanks, idle: store.idle, idleMs: global.__nearhand?.idleMs ?? store.idle * 60000,
    phone: store.phone ? { left: phone().backup.length } : null,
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
  home.webContents.on('did-finish-load', () => { input.link(); if (live) { endLive('lost'); setHosting(null); } });
  home.once('ready-to-show', () => { if (!process.argv.includes('--oculto')) reveal(home); });
  // Fechar ou minimizar deixa o PC acessível pela bandeja; "Sair" encerra de verdade.
  home.on('minimize', () => home.hide());
  home.on('close', (e) => { if (!quitting) { e.preventDefault(); home.hide(); } });
}

function openViewer({ code, name, machineId, save }) {
  const title = name || t('Conectando');
  const win = makeWindow({ width: 1280, height: 800, minWidth: 480, minHeight: 320, title }, 'viewer.html');
  const id = win.webContents.id;
  const v = { win, code, name, machineId, save, connected: false };
  viewers.set(id, v);
  win.once('ready-to-show', () => reveal(win));
  win.on('focus', holdShortcuts); win.on('blur', holdShortcuts);
  // Avisa o outro PC que foi de propósito, para ele não tratar como queda de rede.
  win.on('close', (e) => {
    if (quitting || v.leaving) return;
    e.preventDefault();
    v.leaving = true;
    win.hide();
    win.webContents.send('leave');
    setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 300);
  });
  win.on('closed', () => { viewers.delete(id); holdShortcuts(); watchClipboard(); sayThanks(v); });
}

/* Agradecimento no canto da tela de quem acessou, quando a sessão termina. */
let thanksWin = null;
function sayThanks(v) {
  if (!v.connected || quitting) return;
  v.connected = false;
  if (!store.thanks) return;
  thanksWin?.destroy();
  const a = screen.getPrimaryDisplay().workArea;
  const [width, height] = [380, 212];
  const win = makeWindow({
    width, height, x: a.x + a.width - width - 16, y: a.y + a.height - height - 16, frame: false, thickFrame: false,
    resizable: false, minimizable: false, maximizable: false, alwaysOnTop: true, skipTaskbar: true, focusable: false,
  }, 'thanks.html');
  thanksWin = win;
  win.once('ready-to-show', () => win.showInactive());
  const timer = setTimeout(() => win.destroy(), 30000);
  win.on('closed', () => { clearTimeout(timer); if (thanksWin === win) thanksWin = null; });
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
    const since = new Date().toLocaleTimeString(words.locale, { hour: '2-digit', minute: '2-digit' });
    banner.once('ready-to-show', () => { banner?.webContents.send('banner', { name, since, open: panelOpen }); banner?.showInactive(); });
  }
  tray?.setToolTip(hosting ? t('Nearhand: {0} está neste PC', name) : `Nearhand ${app.getVersion()}`);
  watchClipboard();
  return input.hosting(hosting);
}

/* ---------- PCs novos: senha de uso único na tela deste PC ---------- */
let pinWin = null; let live = null; // sessão em andamento: { sid, device, name, at }
const gate = createGate({
  list: () => store.trusted,
  add: (pc) => { store.trusted.push(pc); saveStore(); refresh(); },
  code: () => (store.phone ? checkPhone : null),
  current: () => live?.device,
  show: (request) => {
    pinWin?.destroy(); pinWin = null;
    if (!request) return;
    const a = screen.getPrimaryDisplay().workArea;
    pinWin = makeWindow({
      width: 300, height: 246, x: a.x + a.width - 300, y: a.y + a.height - 246 - 24 - 138 - 12, frame: false, thickFrame: false,
      roundedCorners: false, resizable: false, minimizable: false, maximizable: false, alwaysOnTop: true, skipTaskbar: true, focusable: false,
    }, 'pin.html');
    pinWin.setAlwaysOnTop(true, 'screen-saver');
    pinWin.once('ready-to-show', () => { pinWin?.webContents.send('pin', request); pinWin?.showInactive(); });
  },
});

/** Fecha a conta da sessão no histórico. Só uma queda deixa o mesmo PC voltar sem novo código. */
function endLive(why) {
  if (!live) return;
  const { device, name, at } = live;
  live = null;
  if (why === 'lost') gate.dropped(device); else gate.ended();
  logs.access({ kind: 'session', name, seconds: Math.round((Date.now() - at) / 1000), why });
  logs.speed(`fim da sessão com ${name}: ${why}`);
}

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
  /** Ponto da imagem (0 a 1) em pixels da tela, a mesma conta do mouse em input.js. */
  me.pixel = (x, y) => {
    const r = rect(); const c = (v) => Math.min(Math.max(v, 0), 1);
    return [Math.round(r.x + c(x) * (r.width - 1)), Math.round(r.y + c(y) * (r.height - 1))];
  };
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
  /** Janela de acesso em uso: Alt+Tab e companhia vão para o outro PC. null solta tudo. */
  let held = null;
  me.hold = (hwnd) => {
    if (hwnd === held) return;
    held = hwnd;
    if (hwnd === null) me.held = false;
    child.postMessage({ hold: hwnd, only: TEST ? { 0x87: 'F24' } : null });
  };
  if (TEST) me.pretend = (exe) => child.postMessage({ pretend: exe });
  const start = () => {
    held = null;
    child = utilityProcess.fork(path.join(__dirname, 'input-process.js'), simulated ? ['--simulado'] : [], { serviceName: 'Nearhand Input' });
    child.on('message', (m) => {
      if (m.ack) { waiting.get(m.ack)?.(); waiting.delete(m.ack); return; }
      if (m.hotkey) { me.onHotkey(m.hotkey); return; }
      if ('held' in m) { me.held = m.held; if (!m.held) logs.speed('o Windows não deixou segurar os atalhos'); return; }
      if ('blocked' in m) {
        logs.speed(m.blocked ? `o Windows bloqueou mouse e teclado: ${m.blocked.why} ${m.blocked.app}`.trim() : 'mouse e teclado voltaram');
        if (home && !home.isDestroyed()) home.webContents.send('blocked', m.blocked);
        return;
      }
      me.count = m.count; if (TEST) me.log.push(...m.log);
    });
    child.once('exit', () => { if (!quitting) setTimeout(() => { start(); me.link(); me.hosting(hosting); holdShortcuts(); }, 300); });
  };
  start();
  for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, () => { me.setDisplay(); placePanel(); });
  return me;
}

/* ---------- atalhos do Windows para o outro PC (ver hotkeys.js) ---------- */
let holder = null;
function holdShortcuts() {
  // Nos testes a janela nunca tem o foco: só a tecla F24, que ninguém usa, é segurada, e só se pedido.
  holder = [...viewers.values()].find((v) => v.inUse && !v.leaving && (TEST ? process.env.NEARHAND_TEST_HOLD : v.win.isFocused())) || null;
  input.hold(holder ? String(holder.win.getNativeWindowHandle().readBigInt64LE()) : null);
}

/* ---------- área de transferência ---------- */
const fake = { text: '', image: null };
const clip = TEST ? {
  seq: () => `${fake.text}|${fake.image}`,
  read: async () => (fake.text ? { key: 't' + fake.text, text: fake.text }
    : fake.image ? { key: 'i' + fake.image, png: Buffer.from(fake.image, 'base64') } : null),
  writeText: async (s) => { fake.text = s; fake.image = null; },
  writePng: async (b) => { fake.text = ''; fake.image = b.toString('base64'); return true; },
} : windowsClipboard();
const watcher = createWatcher(clip, (copied) => {
  if (hosting) home.webContents.send('clip', copied);
  for (const v of viewers.values()) if (v.connected) v.win.webContents.send('clip', copied);
});
const watchClipboard = () => watcher.run(store.clip && (hosting || viewers.size > 0));

/* ---------- arquivos ---------- */
const incoming = new Map();
const outgoing = new Map();
const places = new Map(); // onde foi solto -> pasta; a página só conhece o número
const downloads = () => (TEST ? path.join(TEST, 'Downloads') : app.getPath('downloads'));
function safeName(name) {
  let n = path.win32.basename(String(name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 150);
  if (!n || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n;
  return n;
}
function freePath(dir, name) {
  const { name: base, ext } = path.parse(name);
  let p = path.join(dir, name);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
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
    if (['enabled', 'ask', 'always', 'light', 'clip', 'thanks'].includes(k)) store[k] = !!v;
    else if (k === 'idle' && IDLE.includes(v)) store.idle = v;
    else if (k === 'lang' && (v === 'auto' || i18n.LANGS.includes(v))) store.lang = v;
    else return;
    saveStore(); applyAlways(); applyTheme(); watchClipboard();
    if (k === 'lang') applyLanguage();
    refresh();
  });
  handle('set-turn', isHome, (_e, s) => {
    const urls = String(s?.urls || '').trim();
    if (urls && !/^turns?:[^\s]+$/.test(urls)) return false;
    store.turn = urls ? seal(JSON.stringify({ urls, username: String(s.username || ''), credential: String(s.credential || '') })) : null;
    saveStore(); refresh(); return true;
  });
  handle('history', isHome, () => logs.recent());
  handle('phone-begin', isHome, () => {
    pendingPhone = newSecret();
    const label = encodeURIComponent(`Nearhand:${os.hostname()}`);
    return { secret: pendingPhone, uri: `otpauth://totp/${label}?secret=${pendingPhone}&issuer=Nearhand` };
  });
  // Só liga depois que o celular mostrou um número certo; devolve os códigos de reserva uma única vez.
  handle('phone-confirm', isHome, (_e, typed) => {
    if (!pendingPhone) return null;
    const p = { secret: pendingPhone, backup: [] };
    if (!useCode(p, typed)) return null;
    const { codes, hashes } = newBackup();
    store.phone = seal(JSON.stringify({ ...p, backup: hashes }));
    pendingPhone = null;
    saveStore(); refresh();
    return codes;
  });
  // Quem está controlando de longe não pode desligar a proteção.
  handle('phone-off', isHome, () => {
    if (live) return false;
    store.phone = null; saveStore(); refresh(); return true;
  });
  handle('new-code', isHome, () => { store.code = seal(newCode()); saveStore(); refresh(); });
  handle('copy', isHome, (_e, s) => clip.writeText(String(s)));
  handle('connect', isHome, (_e, { code, save }) => {
    const c = cleanCode(code);
    if (!validCode(c)) return t('O código tem 12 letras e números. Confira se não faltou nada.');
    if (!TEST && c === unseal(store.code)) return t('Esse é o código deste próprio computador.');
    const known = store.machines.find((m) => { try { return unseal(m.code) === c; } catch { return false; } });
    openViewer({ code: c, save: !!save, name: known?.name, machineId: known?.id });
    return null;
  });
  handle('open-machine', isHome, (_e, id) => {
    const m = store.machines.find((x) => x.id === id);
    if (!m) return null;
    const open = [...viewers.values()].find((v) => v.machineId === id && !v.leaving);
    if (open) { reveal(open.win); return null; }
    try { openViewer({ code: unseal(m.code), name: m.name, machineId: id }); return null; } catch {
      return t('Não consegui ler o código salvo. Remova este computador e conecte de novo.');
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
    const width = (id) => {
      const d = screen.getAllDisplays().find((x) => String(x.id) === id);
      return d ? screen.dipToScreenRect(null, d.bounds).width : 0;
    };
    return sources.map((s) => ({ source: s.id, display: s.display_id, primary: s.display_id === primary, width: width(s.display_id) }));
  });
  handle('use-display', isHome, (_e, id) => { displayId = String(id); input.setDisplay(); });
  handle('hosting', isHome, (_e, name, sid, why) => {
    // Última barreira: sem autorização registrada aqui, nenhum comando é aceito.
    if (name && !gate.deviceOf(sid)) throw new Error('não autorizado');
    endLive(name ? 'replaced' : String(why));
    if (name) {
      live = { sid, device: gate.deviceOf(sid), name: String(name).slice(0, 60), at: Date.now() };
      logs.speed(`início da sessão com ${live.name}`);
    }
    return setHosting(live?.name || null);
  });
  handle('gate-check', isHome, (_e, p) => gate.check({ ...p, sid: String(p.sid), name: String(p.name).slice(0, 60) }));
  handle('gate-pin', isHome, (_e, sid, typed) => gate.enter(String(sid), typed));
  handle('gate-forget', isHome, (_e, sid) => gate.forget(String(sid)));
  handle('remove-trusted', isHome, (_e, id) => {
    const inUse = live?.device === id;
    store.trusted = store.trusted.filter((d) => d.id !== id);
    saveStore(); refresh();
    if (inUse) home.webContents.send('stop-hosting');
  });
  ipcMain.on('pin-refuse', (e) => {
    if (!pinWin || e.sender !== pinWin.webContents) return;
    const sid = gate.refuse();
    if (sid) home.webContents.send('pin-refused', sid);
  });
  handle('ask', isHome, async (_e, name) => {
    if (TEST) return process.env.NEARHAND_TEST_ACCEPT !== '0';
    const r = await dialog.showMessageBox({
      type: 'question', title: 'Nearhand', buttons: [t('Permitir'), t('Recusar')], defaultId: 1, cancelId: 1, noLink: true,
      message: t('{0} quer acessar este computador', String(name).slice(0, 60)),
      detail: t('A pessoa vai ver a sua tela e usar o mouse e o teclado. Permita só se você conhece quem está pedindo.'),
      signal: AbortSignal.timeout(60000),
    });
    return r.response === 0;
  });
  ipcMain.on('denied', (e, d) => {
    if (isHome(e)) logs.access({ kind: 'denied', name: String(d?.name).slice(0, 60), why: String(d?.why).slice(0, 20) });
  });
  // Só números de desempenho da sessão, guardados neste PC, para descobrir a causa de lentidão.
  ipcMain.on('diag', (e, line) => {
    if (isHome(e)) logs.speed(`${String(line).slice(0, 400)} | windows aceitou=${input.count.ok} recusou=${input.count.recusado}`);
  });
  ipcMain.on('in-use', (e, on) => { const v = viewerOf(e); if (v) { v.inUse = !!on; holdShortcuts(); } });
  ipcMain.on('viewer-close', (e) => viewerOf(e)?.win.close());
  ipcMain.on('viewer-ended', (e) => { const v = viewerOf(e); if (v) sayThanks(v); });
  ipcMain.on('thanks', (e, what) => {
    if (!thanksWin || e.sender !== thanksWin.webContents) return;
    if (what === 'open') shell.openExternal(REPO);
    if (what === 'never') { store.thanks = false; saveStore(); refresh(); }
    thanksWin.destroy();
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
    v.connected = true;
    if (v.save && !v.machineId) {
      v.machineId = crypto.randomUUID();
      v.name = String(hostName).slice(0, 60) || t('Computador');
      store.machines.push({ id: v.machineId, name: v.name, code: seal(v.code) });
      saveStore(); refresh();
    }
    const name = v.name || String(hostName).slice(0, 60);
    v.win.setTitle(name);
    return name;
  });

  // comum
  handle('clip-write', any, (_e, s) => store.clip && watcher.writeText(String(s)));
  handle('clip-image', any, (_e, b) => store.clip && watcher.writePng(Buffer.from(b)));
  // Só o PC acessado olha a própria tela: quem acessa recebe sempre em Downloads.
  handle('file-place', isHome, async (_e, x, y) => {
    if (!hosting || !Number.isFinite(x) || !Number.isFinite(y)) return null;
    const dir = TEST ? await fake.place?.(x, y) : await folderAt(...input.pixel(x, y), app.getPath('desktop'));
    if (!dir) return null;
    if (places.size >= 50) places.delete(places.keys().next().value);
    const id = crypto.randomUUID();
    places.set(id, dir);
    return id;
  });
  handle('file-begin', any, async (e, name, place) => {
    const id = crypto.randomUUID();
    const final = safeName(name);
    const open = async (dir) => {
      const part = path.join(dir, `${final}.${id.slice(0, 8)}.parcial`);
      incoming.set(id, { owner: e.sender.id, final, dir, part, fh: await fs.promises.open(part, 'wx') });
    };
    const dir = isHome(e) && places.get(place);
    // Pasta protegida ou que sumiu: o arquivo não se perde, vai para Downloads.
    if (dir && await open(dir).then(() => true, () => false)) return id;
    fs.mkdirSync(downloads(), { recursive: true });
    await open(downloads());
    return id;
  });
  const mine = (map, e, id) => { const f = map.get(id); if (f?.owner !== e.sender.id) throw new Error('arquivo'); return f; };
  handle('file-write', any, (e, id, buf) => mine(incoming, e, id).fh.write(Buffer.from(buf)).then(() => {}));
  handle('file-end', any, async (e, id) => {
    const f = mine(incoming, e, id);
    incoming.delete(id);
    await f.fh.close();
    const p = freePath(f.dir, f.final);
    fs.renameSync(f.part, p);
    const desktop = f.dir === app.getPath('desktop');
    return { name: path.basename(p), desktop, folder: desktop || f.dir === downloads() ? null : path.basename(f.dir) || f.dir };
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
      : (await dialog.showOpenDialog({ title: t('Escolha o que enviar para quem está acessando'), properties: ['openFile', 'multiSelections'] })).filePaths;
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
  app.on('before-quit', () => { quitting = true; endLive('host'); input?.hosting(false); });
  app.on('window-all-closed', () => {});
  app.whenReady().then(() => {
    const allowed = ['media', 'display-capture', 'fullscreen', 'keyboardLock'];
    session.defaultSession.setPermissionRequestHandler((_w, p, cb) => cb(allowed.includes(p)));
    session.defaultSession.setPermissionCheckHandler((_w, p) => allowed.includes(p));
    loadStore();
    logs = createLogs(app.getPath('userData'));
    ipcMain.on('words', (e) => { e.returnValue = words; });
    applyLanguage();
    applyTheme();
    input = startInput();
    input.onHotkey = (key) => { if (holder && !holder.win.isDestroyed()) holder.win.webContents.send('hotkey', key); };
    if (TEST) global.__nearhand = { input, fake, idleMs: null, realClip: windowsClipboard, folderAt };
    registerIpc();
    createHome();
    applyAlways();
    if (!TEST) {
      tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 16, height: 16 }));
      tray.setToolTip(`Nearhand ${app.getVersion()}`);
      applyLanguage();
      tray.on('click', () => reveal(home));
    }
  });
}
