// Imagens e textos grandes copiados, pelo canal "clip". Os textos comuns vão junto dos comandos, na
// mesma ordem das teclas, para o Ctrl+V nunca chegar antes do que foi copiado.
const CHUNK = 32 * 1024;
const HIGH = 512 * 1024; // pouco na fila: mouse, teclado e tela não esperam a imagem passar
const MAX = 40 * 1024 * 1024;

export class ClipLink {
  /** accept(): se pode receber agora. apply(tipo, bytes): coloca na área de transferência. onDone(): o outro PC já pode colar. */
  constructor(channel, { accept, apply, onDone = () => {} }) {
    Object.assign(this, { ch: channel, accept, apply, onDone, n: 0, newest: 0, cur: null });
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = HIGH / 2;
    channel.onmessage = (e) => { try { this.#receive(e.data); } catch { this.cur = null; } };
  }

  /** Número desta cópia. Só a mais nova vale: a anterior para de ser enviada. */
  next() { return ++this.n; }
  /** Se a cópia que chegou é a mais nova que este PC já viu. */
  fresh(n) { if (!(n >= this.newest)) return false; this.newest = n; return true; }

  async send(kind, bytes) {
    const n = this.next();
    if (!bytes.byteLength || bytes.byteLength > MAX || this.ch.readyState !== 'open') return false;
    this.ch.send(JSON.stringify({ c: 'start', n, kind, size: bytes.byteLength }));
    for (let off = 0; off < bytes.byteLength; off += CHUNK) {
      while (this.ch.bufferedAmount > HIGH && this.ch.readyState === 'open') await this.#drain();
      if (n !== this.n || this.ch.readyState !== 'open') return false;
      this.ch.send(bytes.slice(off, off + CHUNK));
    }
    this.ch.send(JSON.stringify({ c: 'end', n }));
    return true;
  }

  #drain() {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); this.ch.removeEventListener('bufferedamountlow', done); resolve(); };
      const t = setTimeout(done, 500);
      this.ch.addEventListener('bufferedamountlow', done);
    });
  }

  #receive(data) {
    if (typeof data !== 'string') {
      const c = this.cur;
      if (!c) return;
      if (c.got + data.byteLength > c.size) { this.cur = null; return; }
      c.bytes.set(new Uint8Array(data), c.got);
      c.got += data.byteLength;
      return;
    }
    const m = JSON.parse(data);
    if (m.c === 'start') {
      this.cur = null;
      if (!this.accept() || !['image', 'text'].includes(m.kind) || !(m.size > 0 && m.size <= MAX) || !this.fresh(m.n)) return;
      this.cur = { n: m.n, kind: m.kind, size: m.size, got: 0, bytes: new Uint8Array(m.size) };
    } else if (m.c === 'end') {
      const c = this.cur;
      this.cur = null;
      if (!c || c.n !== m.n || c.got !== c.size || !this.fresh(c.n) || !this.accept()) return;
      Promise.resolve(this.apply(c.kind, c.bytes))
        .then((ok) => { if (ok && this.ch.readyState === 'open') this.ch.send(JSON.stringify({ c: 'ok', n: c.n, kind: c.kind })); })
        .catch((e) => console.error(e));
    } else if (m.c === 'ok' && m.n === this.n) this.onDone(m.kind);
  }
}
