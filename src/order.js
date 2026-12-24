// Cliques e teclas vão por dois caminhos: o garantido e cópias rápidas, sem reenvio. Se um pacote se
// perde, a cópia chega em centésimos de segundo em vez de esperar o reenvio da rede (uns 0,4 s).
// Quem recebe aplica cada comando uma vez só e sempre na ordem.
const REPEAT_AT = [20, 60, 140]; // ms depois do comando
const KEEP_MS = 250;
const MAX_BYTES = 1100; // cabe num pacote só

export class FastSender {
  constructor(sendSure, sendFast) { Object.assign(this, { sendSure, sendFast, n: 0, recent: [], timers: new Set() }); }

  /** repeat=false numera sem copiar (textos grandes): os próximos esperam por ele. */
  push(m, repeat = true) {
    const x = { ...m, q: ++this.n };
    this.sendSure(x);
    if (!repeat) return;
    this.recent.push({ x, at: performance.now() });
    for (const ms of REPEAT_AT) {
      const t = setTimeout(() => { this.timers.delete(t); this.#again(); }, ms);
      this.timers.add(t);
    }
  }

  #again() {
    const from = performance.now() - KEEP_MS;
    this.recent = this.recent.filter((r) => r.at >= from);
    const l = []; let size = 0;
    for (const { x } of [...this.recent].reverse()) {
      size += JSON.stringify(x).length + 1;
      if (size > MAX_BYTES) break;
      l.unshift(x);
    }
    if (l.length) this.sendFast({ t: 'r', l });
  }

  stop() { for (const t of this.timers) clearTimeout(t); this.timers.clear(); }
}

export class InOrder {
  constructor(apply) { Object.assign(this, { apply, done: 0, hold: new Map(), fast: 0 }); }

  push(m, viaFast = false) {
    if (!Number.isSafeInteger(m?.q) || m.q <= this.done || this.hold.has(m.q) || m.q > this.done + 5000) return;
    if (viaFast) this.fast++;
    this.hold.set(m.q, m);
    for (let x; (x = this.hold.get(this.done + 1)); ) { this.hold.delete(++this.done); this.apply(x); }
  }
}
