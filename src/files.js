// Envio e recebimento de arquivos pelo canal de dados "file".
const CHUNK = 64 * 1024;
const HIGH = 4 * 1024 * 1024;
const { tr } = window.nearhand;

export class FileLink {
  /**
   * accept(): se pode receber agora. store: { begin(name,size)->id, write(id,buf), end(id)->nome, abort(id) }
   * onProgress(texto) mostra o andamento.
   */
  constructor(channel, { accept, store, onProgress }) {
    Object.assign(this, { ch: channel, accept, store, onProgress });
    this.queue = Promise.resolve();
    this.inbox = Promise.resolve();
    this.cur = null;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = HIGH / 2;
    channel.onmessage = (e) => {
      this.inbox = this.inbox.then(() => this.#receive(e.data)).catch((err) => this.#fail(err));
    };
    channel.addEventListener('close', () => { this.inbox = this.inbox.then(() => this.#fail()); });
  }

  /** src: { name, size, read(offset, length) -> ArrayBuffer } */
  send(src) {
    this.queue = this.queue.then(() => this.#send(src)).catch(() => {
      this.onProgress(tr('Não foi possível enviar {0}', src.name));
    });
    return this.queue;
  }

  async #send(src) {
    this.ch.send(JSON.stringify({ f: 'start', name: src.name, size: src.size }));
    for (let off = 0; off < src.size; off += CHUNK) {
      if (this.ch.bufferedAmount > HIGH) await this.#drain();
      if (this.ch.readyState !== 'open') throw new Error('desconectado');
      this.ch.send(await src.read(off, Math.min(CHUNK, src.size - off)));
      this.onProgress(tr('Enviando {0}: {1}%', src.name, Math.floor((off / src.size) * 100)));
    }
    this.ch.send(JSON.stringify({ f: 'end' }));
  }

  #drain() {
    return new Promise((resolve) => {
      const done = () => {
        this.ch.removeEventListener('bufferedamountlow', done);
        this.ch.removeEventListener('close', done);
        resolve();
      };
      this.ch.addEventListener('bufferedamountlow', done);
      this.ch.addEventListener('close', done);
    });
  }

  async #receive(data) {
    if (typeof data !== 'string') {
      if (!this.cur) return;
      this.cur.got += data.byteLength;
      if (this.cur.got > this.cur.size) throw new Error('tamanho inválido');
      await this.store.write(this.cur.id, data);
      this.onProgress(tr('Recebendo {0}: {1}%', this.cur.name, Math.floor((this.cur.got / this.cur.size) * 100)));
      return;
    }
    const m = JSON.parse(data);
    if (m.f === 'start') {
      if (!this.accept()) return this.ch.send(JSON.stringify({ f: 'no' }));
      const name = String(m.name).slice(0, 200);
      this.cur = { name, size: Number(m.size) || 0, got: 0, id: await this.store.begin(name) };
    } else if (m.f === 'end' && this.cur) {
      const c = this.cur;
      if (c.got !== c.size) throw new Error('arquivo incompleto');
      this.cur = null;
      const saved = await this.store.end(c.id);
      this.onProgress(tr('{0} salvo em Downloads', saved));
      this.ch.send(JSON.stringify({ f: 'ok', name: saved }));
    } else if (m.f === 'ok') {
      this.onProgress(tr('{0} entregue na pasta Downloads do outro PC', String(m.name).slice(0, 200)));
    } else if (m.f === 'no') {
      this.onProgress(tr('O outro PC não aceitou o arquivo'));
    }
  }

  async #fail(err) {
    const c = this.cur;
    this.cur = null;
    if (c) await this.store.abort(c.id);
    if (err && this.ch.readyState === 'open') this.ch.send(JSON.stringify({ f: 'no' }));
  }
}
