// Lado que é acessado: espera um pedido com o código certo e envia a tela.
import { Signal, accessText, deriveKeys, gathered, fitsMessage } from './signal.js';
import { FileLink } from './files.js';
import { InOrder } from './order.js';
import { ClipLink } from './clips.js';
import { applyCopied } from './copied.js';

const { call, send, input, on } = window.nearhand;

// alta, média, leve
const QUALITY = [{ w: 1920, fps: 30, rate: 6000000 }, { w: 1280, fps: 15, rate: 2000000 }, { w: 960, fps: 10, rate: 900000 }];

const REPEATABLE = ['b', 'w', 'k', 'up'];
const ORDERED = [...REPEATABLE, 'clip'];

export const fileStore = {
  begin: (name, place) => call('file-begin', name, place),
  place: (x, y) => call('file-place', x, y),
  write: (id, buf) => call('file-write', id, buf),
  end: (id) => call('file-end', id),
  abort: (id) => call('file-abort', id),
};

export class Host {
  constructor(onStatus) {
    this.onStatus = onStatus;
    this.sessions = new Map(); // sid -> { pc, reply, ... }
    this.active = null;
    this.code = null;
    on('stop-hosting', () => this.kick());
    on('blocked', (b) => this.setBlocked(b));
    setInterval(() => this.#watchIdle(), 1000);
    on('pin-refused', (sid) => { const s = this.sessions.get(sid); if (s) this.#refuse(s, 'refused'); });
    on('clip', ({ text, png }) => {
      const s = this.active;
      if (!s || !this.state?.clip) return;
      if (png) s.clips?.send('image', png);
      else if (fitsMessage(text)) this.#tell({ t: 'clip', s: text, i: s.clips?.next() });
      else s.clips?.send('text', new TextEncoder().encode(text));
    });
  }

  async configure(state) {
    this.state = state;
    const want = state.enabled ? state.code : null;
    if (want === this.code) return;
    this.code = want;
    this.signal?.close();
    this.signal = null;
    this.kick();
    if (!want) return this.onStatus('off');
    this.onStatus('connecting');
    const keys = await deriveKeys(want);
    if (this.code !== want) return;
    this.signal = new Signal({
      keys, role: 'host', relays: state.relays,
      onStatus: (n) => { if (this.code === want) this.onStatus(n ? 'ready' : 'connecting'); },
      onMessage: (m) => this.#message(m),
    });
  }

  kick(why = 'host') {
    this.#tell({ t: 'bye', why });
    const s = [...this.sessions.values()];
    for (const x of s) x.why = why; // o outro lado pode fechar antes: não é queda
    setTimeout(() => s.forEach((x) => this.#end(x, why)), 150);
  }

  /** Encerra a sessão esquecida aberta, com aviso um minuto antes. */
  #watchIdle() {
    const s = this.active; const max = this.state?.idleMs;
    if (!s || !max) return;
    const left = max - (Date.now() - s.touched);
    if (left <= 0) { if (!s.idle) { s.idle = true; this.kick('idle'); } }
    else if (left <= Math.min(60000, max / 2) && !s.warned) { s.warned = true; this.#tell({ t: 'idle', left: Math.ceil(left / 1000) }); }
  }

  /** O Windows parou de aceitar mouse e teclado (ver blocked.js); null quando volta. */
  setBlocked(b) { this.blocked = b; this.#tell({ t: 'blocked', ...b }); }

  #tell(m) { const c = this.active?.ctl; if (c?.readyState === 'open') c.send(JSON.stringify(m)); }

  async #message(m) {
    if (m.t !== 'offer' || typeof m.sid !== 'string') return;
    const old = this.sessions.get(m.sid);
    if (old) { // o mesmo pedido chega por vários relays: uma resposta basta, e só repete se ele insistir
      if (old.reply && Date.now() - (old.told || 0) > 3000) { old.told = Date.now(); this.signal.send(old.reply); }
      return;
    }
    if (this.sessions.size > 5) return;
    const signal = this.signal;
    const s = { sid: m.sid, name: String(m.name || 'Alguém').slice(0, 60) };
    this.sessions.set(m.sid, s);
    try {
      if (this.state.ask) {
        s.reply = { t: 'wait', sid: s.sid };
        s.told = Date.now(); signal.send(s.reply);
        if (!(await call('ask', s.name))) {
          s.reply = { t: 'denied', sid: s.sid };
          s.told = Date.now(); signal.send(s.reply);
          setTimeout(() => this.#end(s), 30000);
          return;
        }
      }
      await this.#answer(s, m.sdp);
      s.reply = { t: 'answer', sid: s.sid, sdp: s.pc.localDescription.sdp };
      s.told = Date.now(); signal.send(s.reply);
    } catch (err) {
      console.error(err);
      s.reply = { t: 'failed', sid: s.sid };
      s.told = Date.now(); signal.send(s.reply);
      setTimeout(() => this.#end(s), 15000);
    }
  }

  async #answer(s, sdp) {
    const pc = new RTCPeerConnection({ iceServers: this.state.ice });
    s.pc = pc;
    s.timer = setTimeout(() => this.#end(s), 40000);
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') clearTimeout(s.timer);
      if (['failed', 'closed'].includes(pc.connectionState)) this.#end(s);
      if (pc.connectionState === 'disconnected') input({ t: 'up' });
    };
    pc.ondatachannel = ({ channel }) => {
      if (channel.label === 'ctl') {
        s.ctl = channel;
        channel.onmessage = (e) => this.#control(s, e.data);
        channel.onclose = () => this.#end(s);
        if (channel.readyState === 'open') this.#greet(s); else channel.onopen = () => this.#greet(s);
      } else if (channel.label === 'move') {
        channel.onmessage = (e) => this.#control(s, e.data);
      } else if (channel.label === 'clip') {
        s.clips = new ClipLink(channel, { accept: () => this.active === s && this.state.clip, apply: applyCopied });
      } else if (channel.label === 'file') {
        s.files = new FileLink(channel, { accept: () => this.active === s, store: fileStore, onProgress() {} });
      }
    };
    await pc.setRemoteDescription({ type: 'offer', sdp });
    s.screens = await call('screens');
    s.current = Math.max(0, s.screens.findIndex((x) => x.primary));
    const tr = pc.getTransceivers().find((t) => t.receiver.track.kind === 'video');
    s.sender = tr.sender;
    tr.direction = 'sendonly'; // a captura só começa depois da aprovação, em #start
    const codecs = RTCRtpReceiver.getCapabilities('video').codecs;
    tr.setCodecPreferences([...codecs].sort((a, b) => (b.mimeType === 'video/VP9') - (a.mimeType === 'video/VP9'))); // H264 derrubava a resolução
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
  }

  /** Largura real da imagem. Até o primeiro quadro, a captura informa o limite pedido, não o tamanho da tela. */
  #width(s) {
    const known = [s.track?.getSettings().width, s.screens[s.current]?.width].filter((w) => w > 0);
    return known.length ? Math.min(...known) : 0;
  }

  async #quality(s) {
    const q = QUALITY[s.level ?? 1];
    const p = s.sender.getParameters();
    p.degradationPreference = 'maintain-resolution';
    for (const e of p.encodings) {
      e.maxBitrate = q.rate; e.maxFramerate = q.fps;
      e.scaleResolutionDownBy = Math.max(1, this.#width(s) / q.w);
    }
    await s.sender.setParameters(p).catch((err) => console.error(err));
  }

  /** Passa a enviar o monitor atual. Se o Windows encerrar a captura, começa outra. */
  async #show(s) {
    const next = await this.#capture(s.screens[s.current]);
    if (s.ended) return next.stop();
    await s.sender.replaceTrack(next);
    s.track?.stop();
    s.track = next;
    next.onended = () => setTimeout(() => {
      if (s.track === next && !s.ended) { send('diag', 'captura reiniciada'); this.#show(s).catch((e) => console.error(e)); }
    }, 1000);
  }

  async #capture(scr) {
    if (!scr) throw new Error('nenhuma tela para capturar');
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { mandatory: {
        chromeMediaSource: 'desktop', chromeMediaSourceId: scr.source,
        maxWidth: 7680, maxHeight: 4320, maxFrameRate: 30,
      } },
    });
    const track = stream.getVideoTracks()[0];
    track.contentHint = 'detail'; // texto nítido em vez de movimento suave
    return track;
  }

  /** Primeira coisa ao conectar: provar qual PC é. Quem não responde (versão antiga) não entra. */
  #greet(s) {
    s.nonce = [...crypto.getRandomValues(new Uint8Array(24))].map((x) => x.toString(16).padStart(2, '0')).join('');
    s.ctl.send(JSON.stringify({ t: 'auth', v: 3, nonce: s.nonce }));
    s.wait = setTimeout(() => this.#refuse(s, 'old'), 20000);
  }

  async #gate(s, m) {
    if (m.t === 'id' && s.nonce) {
      const text = accessText(s.nonce, s.sid, s.pc.localDescription.sdp, s.pc.remoteDescription.sdp);
      s.nonce = null; // cada desafio vale uma resposta
      const r = await call('gate-check', { sid: s.sid, name: s.name, pub: m.pub, sig: m.sig, text });
      if (s.ended) return call('gate-forget', s.sid);
      clearTimeout(s.wait);
      if (r === 'trusted') return this.#start(s);
      if (r !== 'new' && r !== 'code') return this.#refuse(s, r);
      s.asking = r;
      s.ctl.send(JSON.stringify({ t: 'pin', code: r === 'code' }));
      s.wait = setTimeout(() => this.#refuse(s, 'late'), 120000);
    } else if (m.t === 'pin' && s.asking) {
      const r = await call('gate-pin', s.sid, String(m.pin).slice(0, 20));
      if (s.ended) return;
      if (r === 'wrong') return s.ctl.send(JSON.stringify({ t: 'pin', wrong: true, code: s.asking === 'code' }));
      s.asking = false;
      clearTimeout(s.wait);
      if (r === 'ok') this.#start(s); else this.#refuse(s, 'tries');
    }
  }

  #refuse(s, why) {
    if (s.ended || s.refused || this.active === s) return;
    s.refused = true;
    send('denied', { name: s.name, why });
    if (s.ctl?.readyState === 'open') s.ctl.send(JSON.stringify(why === 'old' ? { t: 'bye' } : { t: 'no', why }));
    setTimeout(() => this.#end(s), 400);
  }

  async #start(s) {
    try {
      await this.#quality(s); // antes do primeiro quadro, senão o navegador já começa reduzindo a imagem
      await this.#show(s);
      await this.#quality(s);
    } catch (err) {
      console.error(err);
      return this.#refuse(s, 'screen');
    }
    if (s.ended) return;
    if (this.active && this.active !== s) this.#end(this.active, 'replaced');
    this.active = s;
    s.touched = Date.now();
    s.order = new InOrder((m) => this.#command(s, m));
    await call('use-display', s.screens[s.current].display);
    await call('hosting', s.name, s.sid);
    this.#hello(s);
    if (this.blocked) this.#tell({ t: 'blocked', ...this.blocked });
    this.onStatus('busy', s.name);
  }

  #hello(s) {
    s.ctl.send(JSON.stringify({ t: 'hello', v: 4, name: this.state.name, screens: s.screens.length, current: s.current }));
  }

  async #control(s, data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (this.active !== s) return this.#gate(s, m); // antes da aprovação só a identificação é ouvida
    if (m.t === 'r') { // cópias rápidas dos últimos comandos, ver order.js
      if (Array.isArray(m.l)) for (const x of m.l.slice(0, 50)) if (REPEATABLE.includes(x?.t)) s.order.push(x, true);
      return;
    }
    if (m.q !== undefined && ORDERED.includes(m.t)) return s.order.push(m);
    if (m.t !== 'm') return this.#command(s, m);
    this.#touch(s);
    if (m.n && m.n < s.seq) return; // posição velha que chegou depois
    s.seq = m.n || 0;
    s.moves = (s.moves || 0) + 1;
    input(m);
  }

  #touch(s) {
    s.touched = Date.now();
    if (s.warned) { s.warned = false; this.#tell({ t: 'idle', left: 0 }); }
  }

  async #command(s, m) {
    if (this.active !== s) return;
    if (REPEATABLE.includes(m.t)) {
      if (m.t !== 'up') this.#touch(s);
      if (m.n) s.seq = m.n;
      s.keys = (s.keys || 0) + 1;
      input(m);
    } else if (m.t === 'ping') s.ctl.send(JSON.stringify({ t: 'pong', at: m.at }));
    else if (m.t === 'quality' && QUALITY[m.level]) { s.level = m.level; await this.#quality(s); }
    else if (m.t === 'bye') this.#end(s, 'viewer');
    else if (m.t === 'stat') {
      const nums = Object.entries(m).filter(([, v]) => Number.isFinite(v)).slice(0, 20).map(([k, v]) => `${k.slice(0, 8)}=${v}`);
      const o = [...(await s.sender.getStats()).values()].find((x) => x.type === 'outbound-rtp');
      const cap = s.track.getSettings();
      const want = Math.min(this.#width(s), QUALITY[s.level ?? 1].w);
      const scale = s.sender.getParameters().encodings[0]?.scaleResolutionDownBy;
      if (Math.abs(scale - Math.max(1, this.#width(s) / QUALITY[s.level ?? 1].w)) > 0.01) await this.#quality(s); // o tamanho da tela mudou
      if (m.via === 1) s.small = o?.frameWidth && o.frameWidth < want * 0.7 ? (s.small || 0) + 1 : 0;
      if (s.small >= 2 && (s.fixes = (s.fixes || 0) + 1) <= 3) { // ficou presa em resolução baixa: recomeçar a captura zera o ajuste
        s.small = 0;
        send('diag', `imagem presa em ${o.frameWidth}, recomeçando`);
        await this.#show(s);
        await this.#quality(s);
      }
      nums.push(`captura=${cap.width}x${cap.height}`, `envio=${o?.frameWidth}`, `limite=${o?.qualityLimitationReason}`, `escala=${s.sender.getParameters().encodings[0]?.scaleResolutionDownBy}`);
      // Parado, uma linha por minuto basta; em uso ou com lentidão, tudo.
      const busy = `${s.moves}/${s.keys}` !== s.seenWork; const slow = m.ctl > 200 || m.lag > 200;
      if (!busy && !slow && Date.now() - (s.noted || 0) < 60000) return;
      if (m.via === 2 && !slow) return;
      s.seenWork = `${s.moves}/${s.keys}`; s.noted = Date.now();
      send('diag', `${nums.join(' ')} | chegaram mouse=${s.moves || 0} outros=${s.keys || 0} rapidos=${s.order.fast}`);
    }
    else if (m.t === 'clip' && typeof m.s === 'string' && this.state.clip) { if (!s.clips || s.clips.fresh(m.i)) call('clip-write', m.s); }
    else if (m.t === 'screen' && s.screens[m.i]) {
      s.current = m.i;
      await this.#show(s);
      await this.#quality(s);
      await call('use-display', s.screens[m.i].display);
      this.#hello(s);
    } else if (m.t === 'getfile' && !s.picking) {
      s.picking = true;
      try {
        for (const f of await call('file-pick')) {
          await s.files.send({ name: f.name, size: f.size, read: async (o, n) => (await call('file-read', f.id, o, n)).slice().buffer });
          await call('file-close', f.id);
        }
      } finally { s.picking = false; }
    }
  }

  #end(s, why = 'lost') {
    if (!this.sessions.delete(s.sid)) return;
    s.ended = true;
    clearTimeout(s.timer);
    clearTimeout(s.wait);
    call('gate-forget', s.sid);
    s.track?.stop();
    s.pc?.close();
    if (this.active === s) {
      this.active = null;
      input({ t: 'up' });
      call('hosting', null, null, s.why || why);
      this.onStatus(this.signal ? (this.signal.online ? 'ready' : 'connecting') : 'off');
    }
  }
}
