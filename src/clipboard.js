// Vigia a área de transferência deste PC e coloca nela o que foi copiado no outro.
const crypto = require('node:crypto');

const MAX_SIDE = 16384; const MAX_AREA = 100e6;

/** Confere o cabeçalho antes de abrir: um PNG pequeno pode esconder uma imagem gigante. */
function safePng(b) {
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47 || b.readUInt32BE(4) !== 0x0d0a1a0a) return false;
  const w = b.readUInt32BE(16); const h = b.readUInt32BE(20);
  return w > 0 && h > 0 && w <= MAX_SIDE && h <= MAX_SIDE && w * h <= MAX_AREA;
}

/** Área de transferência de verdade. seq() muda a cada cópia, sem precisar ler o conteúdo. */
function windowsClipboard() {
  const { clipboard, ClipboardItem, nativeImage } = require('electron');
  const seq = require('koffi').load('user32.dll').func('uint32 __stdcall GetClipboardSequenceNumber()');
  return {
    seq,
    async read() {
      const text = await clipboard.readText();
      if (text) return { key: 't' + text, text };
      for (const item of await clipboard.read()) {
        if (!item.types.includes('image/png')) continue;
        const png = Buffer.from(await (await item.getType('image/png')).arrayBuffer());
        if (png.length) return { key: 'i' + crypto.createHash('sha1').update(png).digest('hex'), png };
      }
      return null;
    },
    writeText: (s) => clipboard.writeText(s),
    async writePng(b) {
      if (nativeImage.createFromBuffer(b).isEmpty()) return false;
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([b], { type: 'image/png' }) })]);
      return true;
    },
  };
}

function createWatcher(clip, onCopy) {
  let timer = null; let seq; let key; let tries = 0; let busy = false;
  let line = Promise.resolve();
  // Ler e escrever levam um instante: um de cada vez, senão o que chegou de fora pareceria cópia nova.
  const inLine = (fn) => { const r = line.then(fn); line = r.catch(() => {}); return r; };
  const mark = async () => { seq = clip.seq(); key = (await clip.read().catch(() => null))?.key; };
  const look = async () => {
    const s = clip.seq();
    if (s === seq) return;
    const now = await clip.read().catch(() => null);
    // Outro programa pode estar com ela aberta: tenta mais algumas vezes antes de desistir desta cópia.
    if (!now && ++tries < 8) return;
    tries = 0; seq = s;
    if (!now || now.key === key || !timer) return;
    key = now.key;
    onCopy(now.png ? { png: now.png } : { text: now.text });
  };
  return {
    run(on) {
      if (on && !timer) {
        inLine(mark);
        timer = setInterval(() => {
          if (busy) return;
          busy = true;
          inLine(look).catch((e) => console.error(e)).finally(() => { busy = false; });
        }, 200);
      }
      if (!on && timer) { clearInterval(timer); timer = null; }
    },
    // O que veio do outro PC fica marcado como já visto, para não voltar.
    writeText: (s) => inLine(async () => { await clip.writeText(s); await mark(); return true; }),
    writePng: (b) => inLine(async () => { if (!safePng(b) || !await clip.writePng(b)) return false; await mark(); return true; }),
  };
}

module.exports = { windowsClipboard, createWatcher, safePng };
