// Apresenta dois PCs um ao outro sem servidor próprio e sem conta.
// As mensagens passam por relays Nostr públicos (wss, porta 443), sempre cifradas com
// uma chave derivada do código de acesso. O relay só enxerga bytes aleatórios.
import { finalizeEvent, generateSecretKey, verifyEvent } from 'nostr-tools/pure';

const KIND = 27235 - 1200; // faixa efêmera (20000-29999): o relay repassa e não guarda
const enc = new TextEncoder();
const dec = new TextDecoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const b64 = (b) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export async function deriveKeys(code) {
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('nearhand/v1'), iterations: 600000 }, base, 512);
  return {
    key: await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']),
    topic: hex(bits.slice(32)),
  };
}

export class Signal {
  /** role: 'host' ou 'viewer'. onMessage recebe só o que veio do outro papel. */
  constructor({ keys, role, relays, onMessage, onStatus }) {
    Object.assign(this, { keys, role, relays, onMessage, onStatus });
    this.sk = generateSecretKey();
    this.seen = new Set();
    this.sockets = new Map();
    this.closed = false;
    for (const url of relays) this.#open(url, 1000);
  }

  get online() { return [...this.sockets.values()].filter((s) => s.readyState === 1).length; }

  #open(url, delay) {
    if (this.closed) return;
    let ws;
    try { ws = new WebSocket(url); } catch { return; }
    this.sockets.set(url, ws);
    let alive = true;
    let beat;
    const subscribe = () => ws.send(JSON.stringify(
      ['REQ', 'nearhand', { kinds: [KIND], '#x': [this.keys.topic], limit: 0 }]));
    ws.onopen = () => {
      delay = 1000;
      subscribe();
      if (this.pending) ws.send(this.pending);
      this.onStatus?.(this.online);
      // Depois de o PC dormir, o socket pode parecer aberto e estar morto.
      beat = setInterval(() => {
        if (!alive) return ws.close();
        alive = false;
        subscribe();
      }, 45000);
    };
    ws.onmessage = (e) => { alive = true; this.#receive(e.data); };
    ws.onclose = () => {
      clearInterval(beat);
      this.onStatus?.(this.online);
      if (!this.closed) setTimeout(() => this.#open(url, Math.min(delay * 2, 60000)), delay);
    };
  }

  async #receive(data) {
    try {
      const [type, , ev] = JSON.parse(data);
      if (type !== 'EVENT' || ev.kind !== KIND || this.seen.has(ev.id)) return;
      if (ev.content.length > 100000 || !verifyEvent(ev)) return;
      this.seen.add(ev.id);
      if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value);
      const raw = unb64(ev.content);
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: raw.slice(0, 12) }, this.keys.key, raw.slice(12));
      const msg = JSON.parse(dec.decode(plain));
      if (msg.from !== this.role && !this.closed) this.onMessage(msg);
    } catch { /* mensagem que não é nossa ou foi adulterada */ }
  }

  /** Pedido que cada relay recebe uma vez, assim que conecta. Mandar a todos a cada conexão faz os relays bloquearem por excesso. */
  async announce(msg) {
    this.pending = await this.#pack(msg);
    this.#spread(this.pending);
  }
  /** Já houve resposta: quem conectar daqui em diante não precisa do pedido. */
  hush() { this.pending = null; }

  async send(msg) { this.#spread(await this.#pack(msg)); }

  #spread(text) { for (const ws of this.sockets.values()) if (ws.readyState === 1) ws.send(text); }

  async #pack(msg) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const body = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv }, this.keys.key, enc.encode(JSON.stringify({ ...msg, from: this.role }))));
    const raw = new Uint8Array(12 + body.length);
    raw.set(iv); raw.set(body, 12);
    const ev = finalizeEvent({
      kind: KIND, created_at: Math.floor(Date.now() / 1000),
      tags: [['x', this.keys.topic]], content: b64(raw),
    }, this.sk);
    return JSON.stringify(['EVENT', ev]);
  }

  close() {
    this.closed = true;
    for (const ws of this.sockets.values()) ws.close();
  }
}

/** Texto que o PC assina ao pedir acesso: amarra a assinatura a esta conexão, para não servir em outra. */
export function accessText(nonce, sid, hostSdp, viewerSdp) {
  const print = (sdp) => /a=fingerprint:(\S+ \S+)/.exec(sdp)?.[1] || '';
  return ['nearhand-acesso', nonce, sid, print(hostSdp), print(viewerSdp)].join('|');
}

/** Espera os endereços de rede ficarem prontos, para mandar tudo numa mensagem só. */
export function gathered(pc, ms = 3000) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const t = setTimeout(resolve, ms);
    pc.addEventListener('icegatheringstatechange', () => {
      if (pc.iceGatheringState === 'complete') { clearTimeout(t); resolve(); }
    });
  });
}

/** Clipboard: uma mensagem do canal de dados tem limite de 256 KB. */
export const fitsMessage = (text) => enc.encode(text).length < 200000;
