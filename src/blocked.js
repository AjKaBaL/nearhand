// O Windows descarta, sem avisar, o mouse e o teclado de um programa comum quando a janela da frente é
// protegida: pedido de senha, programa aberto como administrador, tela de bloqueio. O SendInput responde
// "aceito" do mesmo jeito. O que denuncia é a hora da última entrada que valeu: ela para de andar.
const FOLGA = 16; // o relógio do Windows anda de 16 em 16 ms

/** O que está na frente: pedido de senha, tela protegida (bloqueio, permissão) ou outro programa. */
function describe(exe) {
  const app = String(exe || '').replace(/\.exe$/i, '').slice(0, 60);
  if (/^CredentialUIBroker$/i.test(app)) return { why: 'password', app: '' };
  if (!app || /^(consent|LogonUI|LockApp)$/i.test(app)) return { why: 'secure', app: '' };
  return { why: 'app', app };
}

/** now e lastInput em ms do Windows (32 bits, dão a volta); front devolve o programa da frente. */
function createWatch({ now, lastInput, front, wait = 500, least = 3 }) {
  let first = null; let n = 0; let state = null;
  return {
    sent() { if (!n++) first = now(); },
    /** Devolve o bloqueio atual ou null. */
    check() {
      if (n && ((lastInput() - first) | 0) >= -FOLGA) { n = 0; state = null; }
      else if (n >= least && ((now() - first) | 0) >= wait) state = describe(front());
      return state;
    },
    reset() { n = 0; state = null; },
  };
}

/** As três leituras no Windows de verdade. Só leem: nada é enviado nem alterado. */
function windowsSenses() {
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll'); const kernel32 = koffi.load('kernel32.dll');
  const LastInput = user32.func('int __stdcall GetLastInputInfo(void *p)');
  const Tick = kernel32.func('uint32 __stdcall GetTickCount()');
  const Foreground = user32.func('intptr_t __stdcall GetForegroundWindow()');
  const Owner = user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t hwnd, void *pid)');
  const Open = kernel32.func('void * __stdcall OpenProcess(uint32 access, int inherit, uint32 pid)');
  const Name = kernel32.func('int __stdcall QueryFullProcessImageNameW(void *h, uint32 flags, void *name, void *size)');
  const Close = kernel32.func('int __stdcall CloseHandle(void *h)');
  return {
    now: () => Tick(),
    lastInput() {
      const b = Buffer.alloc(8);
      b.writeUInt32LE(8, 0);
      return LastInput(b) ? b.readUInt32LE(4) : Tick(); // sem leitura, não acusa bloqueio
    },
    front() {
      const hwnd = Foreground();
      if (!Number(hwnd)) return '';
      const pid = Buffer.alloc(4);
      Owner(hwnd, pid);
      const h = Open(0x1000, 0, pid.readUInt32LE(0)); // só consulta limitada
      if (!h) return '';
      const name = Buffer.alloc(1040); const size = Buffer.alloc(4);
      size.writeUInt32LE(520, 0);
      const ok = Name(h, 0, name, size);
      Close(h);
      return ok ? name.toString('utf16le', 0, size.readUInt32LE(0) * 2).split('\\').pop() : '';
    },
  };
}

module.exports = { createWatch, describe, windowsSenses };
