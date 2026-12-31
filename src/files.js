// Envio e recebimento de arquivos pelo canal de dados "file".
const CHUNK = 64 * 1024;
const HIGH = 4 * 1024 * 1024;
const { tr } = window.nearhand;

export class FileLink {
  /**
   * accept(): se pode receber agora. store: { begin(name,lugar)->id, write(id,buf), end(id)->{name,desktop,folder}, abort(id) }
   * Quem é acessado tem também store.place(x,y)->lugar: a pasta que está naquele ponto da tela.
   * onProgress(texto) mostra o andamento.
   */
  constructor(channel, { accept, store, onProgress }) {
    Object.assign(this, { ch: channel, accept, store, onProgress });
    this.queue = Promise.resolve();
    this.inbox = Promise.resolve();
    this.cur = null;
    this.places = new Map(); // arquivos soltos juntos vão para o mesmo lugar
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = HIGH / 2;
    channel.onmessage = (e) => {
      this.inbox = this.inbox.then(() => this.#receive(e.data)).catch((err) => this.#fail(err));
    };
    channel.addEventListener('close', () => { this.inbox = this.inbox.then(() => this.#fail()); });
  }

  /** Avisa já onde os próximos arquivos foram soltos: até chegar a vez deles, a tela pode ter mudado. */
  place(x, y) {
    const drop = crypto.randomUUID();
    if (this.ch.readyState === 'open') this.ch.send(JSON.stringify({ f: 'place', drop, x, y }));
    return drop;
  }

  /** src: { name, size, drop?, read(offset, length) -> ArrayBuffer } */
  send(src) {
    this.queue = this.queue.then(() => this.#send(src)).catch(() => {
      this.onProgress(tr('Não foi possível enviar {0}', src.name));
    });
    return this.queue;
  }

  async #send(src) {
    this.ch.send(JSON.stringify({ f: 'start', name: src.name, size: src.size, drop: src.drop }));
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
    if (m.f === 'place') {
      if (!this.store.place || !this.accept() || typeof m.drop !== 'string') return;
      if (this.places.size >= 50) this.places.delete(this.places.keys().next().value);
      this.places.set(m.drop, this.store.place(Number(m.x), Number(m.y)).catch(() => null)); // sem lugar, vai para Downloads
    } else if (m.f === 'start') {
      if (!this.accept()) return this.ch.send(JSON.stringify({ f: 'no' }));
      const name = String(m.name).slice(0, 200);
      this.cur = { name, size: Number(m.size) || 0, got: 0, id: await this.store.begin(name, await this.places.get(m.drop)) };
    } else if (m.f === 'end' && this.cur) {
      const c = this.cur;
      if (c.got !== c.size) throw new Error('arquivo incompleto');
      this.cur = null;
      const saved = await this.store.end(c.id);
      this.onProgress(tr('{0} salvo em Downloads', saved.name));
      this.ch.send(JSON.stringify({ f: 'ok', ...saved }));
    } else if (m.f === 'ok') {
      const name = String(m.name).slice(0, 200);
      if (m.desktop) this.onProgress(tr('{0} entregue na Área de Trabalho do outro PC', name));
      else if (m.folder) this.onProgress(tr('{0} entregue na pasta {1} do outro PC', name, String(m.folder).slice(0, 100)));
      else this.onProgress(tr('{0} entregue na pasta Downloads do outro PC', name));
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
