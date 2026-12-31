// Mouse e teclado no Windows via SendInput. Tudo que chega da rede é validado aqui.

// KeyboardEvent.code -> scancode (0xE0xx = tecla estendida). Usar a posição física faz o
// layout do PC controlado valer, incluindo acentos e ABNT2.
const SC = {
  Escape: 0x01, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f, BracketLeft: 0x1a,
  BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d, Semicolon: 0x27, Quote: 0x28,
  Backquote: 0x29, ShiftLeft: 0x2a, Backslash: 0x2b, Comma: 0x33, Period: 0x34, Slash: 0x35,
  ShiftRight: 0x36, NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39, CapsLock: 0x3a,
  ScrollLock: 0x46, Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a,
  Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d, NumpadAdd: 0x4e, Numpad1: 0x4f, Numpad2: 0x50,
  Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53, IntlBackslash: 0x56, F11: 0x57, F12: 0x58,
  IntlRo: 0x73, NumpadComma: 0x7e, F24: 0x76,
  NumpadEnter: 0xe01c, ControlRight: 0xe01d, NumpadDivide: 0xe035, PrintScreen: 0xe037,
  AltRight: 0xe038, NumLock: 0xe045, Home: 0xe047, ArrowUp: 0xe048, PageUp: 0xe049,
  ArrowLeft: 0xe04b, ArrowRight: 0xe04d, End: 0xe04f, ArrowDown: 0xe050, PageDown: 0xe051,
  Insert: 0xe052, Delete: 0xe053, MetaLeft: 0xe05b, MetaRight: 0xe05c, ContextMenu: 0xe05d,
};
'1234567890'.split('').forEach((c, i) => { SC['Digit' + c] = 0x02 + i; });
'QWERTYUIOP'.split('').forEach((c, i) => { SC['Key' + c] = 0x10 + i; });
'ASDFGHJKL'.split('').forEach((c, i) => { SC['Key' + c] = 0x1e + i; });
'ZXCVBNM'.split('').forEach((c, i) => { SC['Key' + c] = 0x2c + i; });
for (let i = 1; i <= 10; i++) SC['F' + i] = 0x3a + i;

const MOVE = 0x8001 | 0x4000; // absoluto, na área de trabalho inteira (todos os monitores)
const BUTTONS = [[0x02, 0x04], [0x20, 0x40], [0x08, 0x10], [0x80, 0x100, 1], [0x80, 0x100, 2]];
const SIZE = 40; // sizeof(INPUT) em 64 bits

function createInput({ dryRun, onSent = () => {} }) {
  const log = [];
  let SendInput = null;
  let metrics = null;
  const count = { ok: 0, recusado: 0 };
  const inject = (b) => { if (SendInput(1, b, SIZE)) count.ok++; else count.recusado++; };
  if (!dryRun) {
    const user32 = require('koffi').load('user32.dll');
    SendInput = user32.func('uint32 __stdcall SendInput(uint32 n, void *inputs, int size)');
    metrics = user32.func('int __stdcall GetSystemMetrics(int i)');
  }
  const keys = new Set();
  const buttons = new Set();
  let area = null; // retângulo do monitor em pixels reais
  let place = ''; // última posição enviada: repetir a mesma não conta como movimento

  function mouse(dx, dy, data, flags) {
    const b = Buffer.alloc(SIZE); // type 0 = INPUT_MOUSE
    b.writeInt32LE(dx, 8); b.writeInt32LE(dy, 12);
    b.writeInt32LE(data, 16); b.writeUInt32LE(flags, 20);
    if (SendInput) inject(b); else log.push({ mouse: [dx, dy, data, flags], at: Date.now() });
    const to = flags === MOVE ? `${dx},${dy}` : '';
    if (!to || to !== place) onSent();
    if (to) place = to;
  }

  function key(code, down) {
    const sc = Object.hasOwn(SC, code) ? SC[code] : 0;
    if (!sc) return;
    if (down) keys.add(code); else keys.delete(code);
    const b = Buffer.alloc(SIZE);
    b.writeUInt32LE(1, 0); // INPUT_KEYBOARD
    b.writeUInt16LE(sc & 0xff, 10);
    b.writeUInt32LE(0x08 | (sc > 0xff ? 0x01 : 0) | (down ? 0 : 0x02), 12);
    if (SendInput) inject(b); else log.push({ key: [code, down] });
    onSent();
  }

  function moveTo(x, y) {
    if (!area || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const r = area;
    const v = metrics
      ? { x: metrics(76), y: metrics(77), w: metrics(78), h: metrics(79) }
      : { x: r.x, y: r.y, w: r.width, h: r.height };
    const px = r.x + Math.min(Math.max(x, 0), 1) * (r.width - 1);
    const py = r.y + Math.min(Math.max(y, 0), 1) * (r.height - 1);
    mouse(Math.round(((px - v.x + 0.5) * 65536) / v.w), Math.round(((py - v.y + 0.5) * 65536) / v.h), 0, MOVE);
  }

  function button(i, down) {
    const f = Object.hasOwn(BUTTONS, i) ? BUTTONS[i] : null;
    if (!f) return;
    if (down) buttons.add(i); else buttons.delete(i);
    mouse(0, 0, f[2] || 0, down ? f[0] : f[1]);
  }

  const wheel = (v) => Math.max(-2400, Math.min(2400, Math.round(Number(v) || 0)));

  return {
    log,
    count,
    setDisplay(rect) { area = rect; },
    /** Solta tudo o que ficou pressionado (queda de conexão, troca de janela). */
    release() {
      for (const c of [...keys]) key(c, false);
      for (const b of [...buttons]) button(b, false);
    },
    handle(m) {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'm') moveTo(m.x, m.y);
      else if (m.t === 'b') { moveTo(m.x, m.y); button(m.b, !!m.d); }
      else if (m.t === 'w') {
        if (wheel(m.dy)) mouse(0, 0, -wheel(m.dy), 0x0800);
        if (wheel(m.dx)) mouse(0, 0, wheel(m.dx), 0x1000);
      } else if (m.t === 'k') key(m.c, !!m.d);
      else if (m.t === 'up') this.release();
    },
  };
}

module.exports = { createInput };
