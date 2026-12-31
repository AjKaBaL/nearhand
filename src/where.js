// Que pasta está num ponto da tela? Serve para o arquivo arrastado cair onde foi solto: na Área de
// Trabalho, na pasta aberta no Explorador (na aba da frente) ou na pasta cujo ícone está no ponto.
// Só pergunta ao Windows, por COM, sem clicar em nada. Roda numa thread própria: um Explorador
// travado não pode segurar o app.
const { isMainThread, parentPort, workerData, Worker } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');

const DESKTOP = ['Progman', 'WorkerW'];
const TAB = 'ShellTabWindowClass';

function look({ x, y, desktop, hwnd = null }) {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll'); const ole32 = koffi.load('ole32.dll');
  const shell32 = koffi.load('shell32.dll'); const oleaut32 = koffi.load('oleaut32.dll');
  const At = user32.func('intptr_t __stdcall WindowFromPoint(int64 pt)');
  const Class = user32.func('int __stdcall GetClassNameW(intptr_t h, void *s, int n)');
  const Up = user32.func('intptr_t __stdcall GetAncestor(intptr_t h, uint32 f)');
  const Child = user32.func('__stdcall', 'FindWindowExW', 'intptr_t', ['intptr_t', 'intptr_t', 'str16', 'str16']);
  const Init = ole32.func('int __stdcall CoInitializeEx(void *r, uint32 f)');
  const Uninit = ole32.func('void __stdcall CoUninitialize()');
  const Create = ole32.func('int __stdcall CoCreateInstance(void *clsid, void *outer, uint32 ctx, void *iid, void *out)');
  const FreeMem = ole32.func('void __stdcall CoTaskMemFree(intptr_t p)');
  const PathOf = shell32.func('int __stdcall SHGetPathFromIDListEx(intptr_t pidl, void *s, uint32 n, uint32 f)');
  const StrLen = oleaut32.func('uint32 __stdcall SysStringLen(intptr_t s)');
  const FreeStr = oleaut32.func('void __stdcall SysFreeString(intptr_t s)');

  const point = (BigInt(y | 0) << 32n) | BigInt.asUintN(32, BigInt(x | 0)); // POINT vai num registrador só
  const text = (b) => { const s = b.toString('utf16le'); return s.slice(0, s.indexOf('\0')); };
  const className = (h) => { const b = Buffer.alloc(512); Class(h, b, 256); return text(b); };
  const guid = (s) => {
    const h = s.replace(/-/g, ''); const b = Buffer.from(h, 'hex');
    b.subarray(0, 4).reverse(); b.subarray(4, 6).reverse(); b.subarray(6, 8).reverse();
    return b;
  };
  // Objetos COM: a função n da tabela do objeto. Tudo o que é aberto é solto no fim.
  const open = [];
  const protos = new Map();
  const method = (obj, n, types, args) => {
    const key = types.join();
    if (!protos.has(key)) protos.set(key, koffi.proto(`Com${protos.size}`, 'int', ['intptr_t', ...types]));
    const table = koffi.decode(obj, 'intptr_t');
    return koffi.call(koffi.decode(table, n * 8, 'intptr_t'), protos.get(key), obj, ...args);
  };
  const out = (call) => { const b = Buffer.alloc(8); return call(b) >= 0 ? b.readBigInt64LE() : 0n; };
  const keep = (p) => { if (p) open.push(p); return p; };
  const get = (obj, n, types = [], args = []) => (obj ? keep(out((b) => method(obj, n, [...types, 'void *'], [...args, b]))) : 0n);
  const as = (obj, iid) => get(obj, 0, ['void *'], [guid(iid)]);
  const make = (clsid, iid) => keep(out((b) => Create(guid(clsid), null, 0x17, guid(iid), b)));

  /** Pasta mostrada por uma janela (ou aba) do Explorador. */
  function folderOf(browser) {
    const view = get(browser, 15); // QueryActiveShellView
    const folder = get(as(view, 'cde725b0-ccc9-4519-917e-325d72fab4ce'), 5, ['void *'], [guid('1ac3d9f0-175c-11d1-95be-00609797ea4f')]);
    const pidl = folder ? out((b) => method(folder, 5, ['void *'], [b])) : 0n;
    if (!pidl) return null;
    const b = Buffer.alloc(65536);
    const ok = PathOf(pidl, b, 32767, 0);
    FreeMem(pidl);
    return ok ? text(b) : null; // Este Computador, Lixeira etc. não têm caminho
  }
  function explorer(chain, root) {
    const tab = chain.find((h) => className(h) === TAB) || Child(root, 0, TAB, null); // a primeira é a da frente
    const list = make('9ba05972-f6a8-11cf-a442-00a0c90a8f39', '85cb6900-4d95-11cf-960c-0080c7f4ee85');
    if (!list) return null;
    const count = Buffer.alloc(4);
    method(list, 7, ['void *'], [count]);
    for (let i = 0; i < count.readInt32LE(); i++) {
      const v = Buffer.alloc(24); v.writeUInt16LE(3, 0); v.writeInt32LE(i, 8); // VARIANT com o número da janela
      const win = get(list, 8, ['void *'], [v]);
      const browser = get(as(win, '6d5140c1-7436-11ce-8034-00aa006009fa'), 3, ['void *', 'void *'],
        [guid('4c96be40-915c-11cf-99d3-00aa004ae837'), guid('000214e2-0000-0000-c000-000000000046')]);
      const hwnd = browser ? out((b) => method(browser, 3, ['void *'], [b])) : 0n;
      if (hwnd && (String(hwnd) === String(tab) || String(hwnd) === String(root))) return folderOf(browser);
    }
    return null;
  }
  /** Nome do ícone que está no ponto, se houver um. */
  function itemName() {
    const ui = make('ff48dba4-60ef-4201-aa87-54103eef594e', '30cbe57d-d9d0-452a-ab13-7ac5ac4825ee');
    const walker = get(ui, 14);
    let el = get(ui, 7, ['int64'], [point]);
    for (let i = 0; el && i < 5; i++) {
      const type = Buffer.alloc(4);
      method(el, 21, ['void *'], [type]);
      if (type.readInt32LE() === 50007) { // ListItem
        const s = out((b) => method(el, 23, ['void *'], [b]));
        if (!s) return null;
        const n = StrLen(s);
        const name = n ? Buffer.from(koffi.decode(s, koffi.array('uint8', n * 2, 'Typed'))).toString('utf16le') : null;
        FreeStr(s);
        return name;
      }
      el = get(walker, 3, ['intptr_t'], [el]);
    }
    return null;
  }

  Init(null, 2);
  try {
    const chain = [];
    for (let h = hwnd ? BigInt(hwnd) : At(point); Number(h) && chain.length < 30; h = Up(h, 1)) chain.push(h);
    if (!chain.length) return null;
    const root = Up(chain[0], 2);
    const kind = className(root);
    const dir = DESKTOP.includes(kind) ? desktop : kind === 'CabinetWClass' ? explorer(chain, root) : null;
    if (!dir) return null;
    return hwnd ? dir : inside(dir, itemName()); // com hwnd (só nos testes) não há ponto para olhar
  } finally {
    for (const p of open.reverse()) method(p, 2, [], []);
    Uninit();
  }
}

/** Solto em cima do ícone de uma pasta, vai para dentro dela. */
function inside(dir, name) {
  if (!name || /[\\/:*?"<>|]/.test(name) || /^\.+$/.test(name)) return dir;
  const sub = path.join(dir, name);
  try { return fs.statSync(sub).isDirectory() ? sub : dir; } catch { return dir; }
}

/** Pasta no ponto (em pixels da tela) ou null, também se o Windows demorar demais para responder. */
function folderAt(x, y, desktop, { ms = 4000, hwnd } = {}) {
  return new Promise((done) => {
    const worker = new Worker(__filename, { workerData: { where: { x, y, desktop, hwnd } } });
    const end = (v) => { clearTimeout(timer); done(v); worker.terminate(); };
    const timer = setTimeout(() => end(null), ms);
    worker.once('message', end);
    worker.once('error', (e) => { console.error(e); end(null); });
  });
}

if (!isMainThread && workerData?.where) parentPort.postMessage(look(workerData.where));

module.exports = { folderAt, inside };
