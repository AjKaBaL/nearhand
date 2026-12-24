// Lado que é acessado: espera um pedido com o código certo e envia a tela.
import { Signal, accessText, deriveKeys, gathered, fitsMessage } from './signal.js';
import { FileLink } from './files.js';

const { call, send, input, on } = window.nearhand;

// alta, média, leve
const QUALITY = [{ w: 1920, fps: 30, rate: 6000000 }, { w: 1280, fps: 15, rate: 2000000 }, { w: 960, fps: 10, rate: 900000 }];

export const fileStore = {
  begin: (name) => call('file-begin', name),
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
    on('pin-refused', (sid) => { const s = this.sessions.get(sid); if (s) this.#refuse(s, 'refused'); });
    on('clip', (text) => { if (fitsMessage(text)) this.#tell({ t: 'clip', s: text }); });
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

  kick() {
    this.#tell({ t: 'bye' });
    const s = [...this.sessions.values()];
    setTimeout(() => s.forEach((x) => this.#end(x)), 150);
  }

  #tell(m) { const c = this.active?.ctl; if (c?.readyState === 'open') c.send(JSON.stringify(m)); }

  async #message(m) {
    if (m.t !== 'offer' || typeof m.sid !== 'string') return;
    const old = this.sessions.get(m.sid);
    if (old) { if (old.reply) this.signal.send(old.reply); return; }
    if (this.sessions.size > 5) return;
    const signal = this.signal;
    const s = { sid: m.sid, name: String(m.name || 'Alguém').slice(0, 60) };
    this.sessions.set(m.sid, s);
    try {
      if (this.state.ask) {
        s.reply = { t: 'wait', sid: s.sid };
        signal.send(s.reply);
        if (!(await call('ask', s.name))) {
          s.reply = { t: 'denied', sid: s.sid };
          signal.send(s.reply);
          setTimeout(() => this.#end(s), 30000);
          return;
        }
      }
      await this.#answer(s, m.sdp);
      s.reply = { t: 'answer', sid: s.sid, sdp: s.pc.localDescription.sdp };
      signal.send(s.reply);
    } catch (err) {
      console.error(err);
      s.reply = { t: 'failed', sid: s.sid };
      signal.send(s.reply);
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

  async #quality(s) {
    const q = QUALITY[s.level ?? 1];
    const p = s.sender.getParameters();
    p.degradationPreference = 'maintain-resolution';
    for (const e of p.encodings) {
      e.maxBitrate = q.rate; e.maxFramerate = q.fps;
      e.scaleResolutionDownBy = Math.max(1, (s.track?.getSettings().width || q.w) / q.w);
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
      if (r !== 'new') return this.#refuse(s, r);
      s.asking = true;
      s.ctl.send(JSON.stringify({ t: 'pin' }));
      s.wait = setTimeout(() => this.#refuse(s, 'late'), 120000);
    } else if (m.t === 'pin' && s.asking) {
      const r = await call('gate-pin', s.sid, String(m.pin).slice(0, 20));
      if (s.ended) return;
      if (r === 'wrong') return s.ctl.send(JSON.stringify({ t: 'pin', wrong: true }));
      s.asking = false;
      clearTimeout(s.wait);
      if (r === 'ok') this.#start(s); else this.#refuse(s, 'tries');
    }
  }

  #refuse(s, why) {
    if (s.ended || this.active === s) return;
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
    if (this.active && this.active !== s) this.#end(this.active);
    this.active = s;
    await call('use-display', s.screens[s.current].display);
    await call('hosting', s.name, s.sid);
    this.#hello(s);
    this.onStatus('busy', s.name);
  }

  #hello(s) {
    s.ctl.send(JSON.stringify({ t: 'hello', v: 2, name: this.state.name, screens: s.screens.length, current: s.current }));
  }

  async #control(s, data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (this.active !== s) return this.#gate(s, m); // antes da aprovação só a identificação é ouvida
    if (m.t === 'm') {
      if (m.n && m.n < s.seq) return; // posição velha que chegou depois
      s.seq = m.n || 0;
      s.moves = (s.moves || 0) + 1;
      input(m);
    } else if (['b', 'w', 'k', 'up'].includes(m.t)) {
      if (m.n) s.seq = m.n;
      s.keys = (s.keys || 0) + 1;
      input(m);
    } else if (m.t === 'ping') s.ctl.send(JSON.stringify({ t: 'pong', at: m.at }));
    else if (m.t === 'quality' && QUALITY[m.level]) { s.level = m.level; await this.#quality(s); }
    else if (m.t === 'stat') {
      const nums = Object.entries(m).filter(([, v]) => Number.isFinite(v)).slice(0, 20).map(([k, v]) => `${k.slice(0, 8)}=${v}`);
      const o = [...(await s.sender.getStats()).values()].find((x) => x.type === 'outbound-rtp');
      const cap = s.track.getSettings();
      const want = Math.min(cap.width || 0, QUALITY[s.level ?? 1].w);
      if (m.via === 1) s.small = o?.frameWidth && o.frameWidth < want * 0.7 ? (s.small || 0) + 1 : 0;
      if (s.small >= 2 && (s.fixes = (s.fixes || 0) + 1) <= 3) { // ficou presa em resolução baixa: recomeçar a captura zera o ajuste
        s.small = 0;
        send('diag', `imagem presa em ${o.frameWidth}, recomeçando`);
        await this.#show(s);
        await this.#quality(s);
      }
      nums.push(`captura=${cap.width}x${cap.height}`, `envio=${o?.frameWidth}`, `limite=${o?.qualityLimitationReason}`, `escala=${s.sender.getParameters().encodings[0]?.scaleResolutionDownBy}`);
      send('diag', `${nums.join(' ')} | chegaram mouse=${s.moves || 0} outros=${s.keys || 0}`);
    }
    else if (m.t === 'clip' && typeof m.s === 'string') call('clip-write', m.s);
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

  #end(s) {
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
      call('hosting', null);
      this.onStatus(this.signal ? (this.signal.online ? 'ready' : 'connecting') : 'off');
    }
  }
}
