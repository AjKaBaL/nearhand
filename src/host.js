// Lado que é acessado: espera um pedido com o código certo e envia a tela.
import { Signal, deriveKeys, gathered, fitsMessage } from './signal.js';
import { FileLink } from './files.js';

const { call, send, on } = window.nearhand;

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
      if (pc.connectionState === 'disconnected') send('input', { t: 'up' });
    };
    pc.ondatachannel = ({ channel }) => {
      if (channel.label === 'ctl') {
        s.ctl = channel;
        channel.onmessage = (e) => this.#control(s, e.data);
        channel.onclose = () => this.#end(s);
        if (channel.readyState === 'open') this.#start(s); else channel.onopen = () => this.#start(s);
      } else if (channel.label === 'file') {
        s.files = new FileLink(channel, { accept: () => this.active === s, store: fileStore, onProgress() {} });
      }
    };
    await pc.setRemoteDescription({ type: 'offer', sdp });
    s.screens = await call('screens');
    s.current = Math.max(0, s.screens.findIndex((x) => x.primary));
    const tr = pc.getTransceivers().find((t) => t.receiver.track.kind === 'video');
    s.sender = tr.sender;
    s.track = await this.#capture(s.screens[s.current]);
    await s.sender.replaceTrack(s.track);
    tr.direction = 'sendonly';
    const codecs = RTCRtpReceiver.getCapabilities('video').codecs;
    tr.setCodecPreferences([...codecs].sort((a, b) => (b.mimeType === 'video/VP9') - (a.mimeType === 'video/VP9')));
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    const p = s.sender.getParameters();
    p.degradationPreference = 'maintain-resolution';
    for (const e of p.encodings) { e.maxBitrate = 8000000; e.maxFramerate = 30; }
    await s.sender.setParameters(p).catch(() => {});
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

  async #start(s) {
    if (this.active && this.active !== s) this.#end(this.active);
    this.active = s;
    await call('use-display', s.screens[s.current].display);
    await call('hosting', s.name);
    this.#hello(s);
    this.onStatus('busy', s.name);
  }

  #hello(s) {
    s.ctl.send(JSON.stringify({ t: 'hello', name: this.state.name, screens: s.screens.length, current: s.current }));
  }

  async #control(s, data) {
    if (this.active !== s) return;
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (['m', 'b', 'w', 'k', 'up'].includes(m.t)) send('input', m);
    else if (m.t === 'clip' && typeof m.s === 'string') call('clip-write', m.s);
    else if (m.t === 'screen' && s.screens[m.i]) {
      const next = await this.#capture(s.screens[m.i]);
      await s.sender.replaceTrack(next);
      s.track.stop();
      s.track = next;
      s.current = m.i;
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
    clearTimeout(s.timer);
    s.track?.stop();
    s.pc?.close();
    if (this.active === s) {
      this.active = null;
      call('hosting', null);
      this.onStatus(this.signal ? (this.signal.online ? 'ready' : 'connecting') : 'off');
    }
  }
}
