// Atalhos que o Windows deste PC pegaria para si (Alt+Tab, Win, Print Screen...). Com a janela de
// acesso em uso, eles são segurados antes de o Windows agir e vão para o outro PC. Nenhuma outra
// tecla é olhada, e fora daquela janela nada é segurado.
// Roda numa thread própria, parada em GetMessage: o Windows só espera por ela durante a tecla.
const { isMainThread, parentPort, workerData, Worker } = require('node:worker_threads');

const ALWAYS = { 0x5b: 'MetaLeft', 0x5c: 'MetaRight', 0x2c: 'PrintScreen' };
const WITH_ALT = { 0x09: 'Tab', 0x1b: 'Escape', 0x73: 'F4' };

/** Decide quais teclas segurar. Quem teve o "apertar" segurado tem também o "soltar". */
function createFilter(only = null) {
  const held = new Map();
  return (vk, down, { alt, ctrl, mine }) => {
    if (!down) {
      const c = held.get(vk);
      held.delete(vk);
      return c || null;
    }
    if (!mine) return null;
    const c = only ? only[vk] : ALWAYS[vk] || (alt && WITH_ALT[vk]) || (ctrl && vk === 0x1b && 'Escape');
    if (!c) return null;
    held.set(vk, c);
    return c;
  };
}

function hookThread() {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll'); const kernel32 = koffi.load('kernel32.dll');
  const Key = koffi.struct('KBDLLHOOKSTRUCT', { vk: 'uint32', scan: 'uint32', flags: 'uint32', time: 'uint32', extra: 'uintptr_t' });
  const Proc = koffi.proto('intptr_t __stdcall HookProc(int code, uintptr_t w, void *l)');
  const SetHook = user32.func('__stdcall', 'SetWindowsHookExW', 'void *', ['int', koffi.pointer(Proc), 'void *', 'uint32']);
  const Unhook = user32.func('int __stdcall UnhookWindowsHookEx(void *h)');
  const Next = user32.func('intptr_t __stdcall CallNextHookEx(void *h, int code, uintptr_t w, void *l)');
  const GetMessage = user32.func('int __stdcall GetMessageW(void *msg, void *hwnd, uint32 a, uint32 b)');
  const Foreground = user32.func('intptr_t __stdcall GetForegroundWindow()');
  const KeyState = user32.func('int16 __stdcall GetAsyncKeyState(int vk)');
  const Module = kernel32.func('void * __stdcall GetModuleHandleW(void *name)');
  const Thread = kernel32.func('uint32 __stdcall GetCurrentThreadId()');

  const { hwnd, only } = workerData;
  const filter = createFilter(only);
  const proc = koffi.register((code, w, l) => {
    if (code === 0) {
      const k = koffi.decode(l, Key);
      const alt = !!(k.flags & 0x20); const ctrl = KeyState(0x11) < 0; const down = !(k.flags & 0x80);
      const c = filter(k.vk, down, { alt, ctrl, mine: !!only || String(Foreground()) === hwnd });
      if (c) { parentPort.postMessage({ key: { c, d: down, alt, ctrl } }); return 1; }
    }
    return Next(null, code, w, l);
  }, koffi.pointer(Proc));
  const hook = SetHook(13, proc, Module(null), 0); // WH_KEYBOARD_LL
  parentPort.postMessage({ ready: !!hook, thread: Thread() });
  if (hook) {
    const msg = Buffer.alloc(48);
    while (GetMessage(msg, null, 0, 0) > 0) { /* só mantém o gancho vivo até o WM_QUIT */ }
    Unhook(hook);
  }
  koffi.unregister(proc);
}

/** Segura os atalhos enquanto a janela hwnd estiver na frente. Devolve a função que desliga. */
function holdKeys(hwnd, { only = null, onKey, onReady = () => {} }) {
  const worker = new Worker(__filename, { workerData: { hwnd, only } });
  let thread = 0; let off = false;
  const quit = () => require('koffi').load('user32.dll').func('int __stdcall PostThreadMessageW(uint32 t, uint32 m, uintptr_t w, intptr_t l)')(thread, 0x12, 0, 0);
  worker.on('message', (m) => {
    if (m.key) return onKey(m.key);
    thread = m.thread;
    onReady(m.ready);
    if (off) quit();
  });
  worker.on('error', (e) => console.error(e));
  return () => { if (off) return; off = true; if (thread) quit(); };
}

if (!isMainThread && workerData?.hwnd !== undefined) hookThread();

module.exports = { createFilter, holdKeys };
