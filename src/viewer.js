// Lado que acessa: mostra a tela do outro PC e envia mouse, teclado, texto copiado e arquivos.
import { Signal, accessText, deriveKeys, gathered, fitsMessage } from './signal.js';
import { FileLink } from './files.js';
import { FastSender } from './order.js';
import { ClipLink } from './clips.js';
import { applyCopied } from './copied.js';

const { call, on, send, tr } = window.nearhand;
const $ = (id) => document.getElementById(id);
const video = $('video');
const store = {
  begin: (n) => call('file-begin', n), write: (i, b) => call('file-write', i, b),
  end: (i) => call('file-end', i), abort: (i) => call('file-abort', i),
};

let info; let keys; let cur = null; let ended = false; let wantFiles = 0; let everConnected = false;

function overlay(title, detail = '', button = null) {
  $('overlay').hidden = !title;
  $('o-title').textContent = tr(title || '');
  $('o-detail').textContent = tr(detail);
  $('retry').hidden = !button;
  $('pin').hidden = true;
  if (button) $('retry').textContent = tr(button);
}
let toastTimer;
function toast(text, ms = 5000) {
  $('toast').textContent = tr(text);
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, ms);
}
/** Clique, tecla, rolagem ou texto: vai em ordem e, se o outro PC entende, também em cópias rápidas. */
function command(m) { if (cur?.fast) cur.fast.push(m, m.t !== 'clip'); else tell(m); }
const tell = (m) => { if (cur?.ctl.readyState === 'open') cur.ctl.send(JSON.stringify(m)); };

function drop(s) {
  s.dead = true;
  clearInterval(s.stats); clearInterval(s.resend); clearTimeout(s.limit); clearTimeout(s.lost);
  s.fast?.stop();
  s.signal?.close();
  s.pc.close();
  if (cur === s) { cur = null; send('in-use', false); }
  $('tools').hidden = true;
  $('stuck').hidden = true;
}

async function connect() {
  if (cur) drop(cur);
  ended = false;
  overlay(everConnected ? 'Reconectando' : info.title ? tr('Conectando a {0}', info.title) : 'Conectando',
    everConnected ? ($('o-detail').textContent || 'A conexão caiu. Estou tentando de novo sozinho.') : 'Procurando o outro computador.');
  const pc = new RTCPeerConnection({ iceServers: info.ice });
  const s = { pc, sid: crypto.randomUUID(), up: false };
  cur = s;
  pc.addTransceiver('video', { direction: 'recvonly' });
  s.ctl = pc.createDataChannel('ctl');
  // Só a posição mais nova do mouse importa: neste canal nada fica na fila esperando reenvio.
  s.move = pc.createDataChannel('move', { ordered: false, maxRetransmits: 0 });
  s.clips = new ClipLink(pc.createDataChannel('clip'), {
    accept: () => s.up,
    apply: async (kind, bytes) => {
      const ok = await applyCopied(kind, bytes);
      if (ok && kind === 'image') toast('Imagem do outro PC pronta para colar aqui');
      return ok;
    },
    onDone: (kind) => { if (kind === 'image') toast('Imagem pronta para colar no outro PC'); },
  });
  s.files = new FileLink(pc.createDataChannel('file'), {
    accept: () => wantFiles > 0, store, onProgress: toast,
  });
  pc.ontrack = ({ track, receiver }) => {
    if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 0;
    video.srcObject = new MediaStream([track]);
  };
  s.ctl.onmessage = (e) => control(s, JSON.parse(e.data));
  s.ctl.onclose = () => lost(s);
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed') lost(s);
    if (pc.connectionState === 'disconnected') s.lost = setTimeout(() => lost(s), 6000);
    if (pc.connectionState === 'connected') clearTimeout(s.lost);
  };
  await pc.setLocalDescription(await pc.createOffer());
  await gathered(pc);
  if (s.dead) return;
  const sdp = pc.localDescription.sdp;
  s.direct = / typ (srflx|relay) /.test(sdp);
  const offer = { t: 'offer', sid: s.sid, name: info.name, sdp };
  s.signal = new Signal({
    keys, role: 'viewer', relays: info.relays,
    onMessage: (m) => reply(s, m),
  });
  s.signal.announce(offer);
  s.resend = setInterval(() => { if (!s.answered) s.signal.announce(offer); }, 5000);
  s.limit = setTimeout(() => giveUp(s), 25000);
}

async function reply(s, m) {
  if (m.sid !== s.sid || s.dead) return;
  if (m.t === 'wait') {
    clearTimeout(s.limit);
    s.limit = setTimeout(() => giveUp(s), 75000);
    s.found = true;
    overlay('Aguardando permissão', 'Alguém precisa clicar em Permitir no outro computador.');
  } else if (m.t === 'denied') {
    drop(s); ended = true;
    overlay('Acesso recusado', 'A pessoa no outro computador não permitiu.', 'Pedir de novo');
  } else if (m.t === 'failed') {
    drop(s); ended = true;
    overlay('O outro PC não conseguiu mostrar a tela', 'Isso acontece quando ele está bloqueado ou sem monitor.', 'Tentar de novo');
  } else if (m.t === 'answer' && !s.answered) {
    s.answered = s.found = true;
    s.signal.hush();
    clearInterval(s.resend); clearTimeout(s.limit);
    s.limit = setTimeout(() => giveUp(s), 25000);
    if (!everConnected) overlay('Computador encontrado', 'Abrindo a conexão direta.');
    s.ready = s.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
    await s.ready;
  }
}

const REFUSED = {
  refused: ['Acesso recusado', 'A pessoa no outro computador recusou.'],
  tries: ['Senha errada', 'As tentativas acabaram. PCs novos ficam bloqueados por 10 minutos.'],
  codetries: ['Código errado', 'As tentativas acabaram. Espere 5 minutos e confira se a hora do celular está certa.'],
  late: ['O tempo acabou', 'A senha vale por 2 minutos. Tente de novo.'],
  blocked: ['Acesso bloqueado por enquanto', 'Houve senha errada ou recusa há pouco. Espere alguns minutos.'],
  busy: ['Outro PC está sendo aprovado', 'Espere um instante e tente de novo.'],
  bad: ['Este PC não foi reconhecido', 'A identificação dele não conferiu.'],
  screen: ['O outro PC não conseguiu mostrar a tela', 'Isso acontece quando ele está bloqueado ou sem monitor.'],
};

/** O Windows de lá não deixa mexer (ver blocked.js). Fica na tela até voltar: não é travamento. */
const WHY = {
  password: 'O Windows do outro PC está pedindo uma senha e, por segurança, não aceita mouse nem teclado à distância. Só dá para responder ou fechar essa janela lá.',
  secure: 'O outro PC está numa tela protegida do Windows, que não aceita mouse nem teclado à distância. Só dá para continuar lá.',
  app: 'A janela na frente no outro PC ({0}) foi aberta como administrador, e o Windows não deixa mexer nela à distância. Ela precisa ser fechada lá.',
};
function stuck(m) {
  const text = Object.hasOwn(WHY, m.why) ? WHY[m.why] : null;
  $('stuck').hidden = !text;
  if (text) $('stuck').textContent = tr(text, String(m.app || '').slice(0, 60));
}

function giveUp(s) {
  if (s.dead || s.up) return;
  if (s.auth && !everConnected) {
    drop(s); ended = true;
    return overlay('A conexão caiu', 'Ela foi interrompida antes de o acesso ser liberado.', 'Tentar de novo');
  }
  const { found, direct } = s;
  const net = s.signal.online;
  drop(s);
  if (everConnected) {
    $('o-detail').textContent = tr(found ? 'O outro PC respondeu, mas a conexão não abriu. Continuo tentando.'
      : 'O outro PC não respondeu: pode estar desligado, sem internet ou com o código trocado. Continuo tentando.');
    return setTimeout(() => { if (!ended && !cur) connect(); }, 3000);
  }
  ended = true;
  if (!net) overlay('Sem acesso à internet', 'Não consegui falar com nenhum ponto de encontro. Confira a rede.', 'Tentar de novo');
  else if (!found) overlay('Computador não encontrado', 'Veja se ele está ligado, com o Nearhand aberto e o acesso ativado, e se o código não mudou.', 'Tentar de novo');
  else {
    overlay('A rede impediu a conexão direta', direct
      ? 'Os dois PCs se encontraram, mas um firewall ou roteador bloqueou o caminho. Um servidor TURN resolve: veja Rede, em Configurações.'
      : 'Esta rede parece bloquear conexões UDP, comum em empresas. Um servidor TURN resolve: veja Rede, em Configurações.', 'Tentar de novo');
  }
}

function lost(s) {
  if (s.dead) return;
  if (!s.up) return giveUp(s);
  drop(s);
  if (!ended) setTimeout(() => { if (!ended && !cur) connect(); }, 1000);
}

async function control(s, m) {
  if (m.t === 'hello') {
    if (!s.up) {
      s.up = everConnected = true;
      clearTimeout(s.limit);
      s.signal.close();
      $('name').textContent = await call('viewer-connected', String(m.name));
      $('tools').hidden = false;
      overlay(null);
      video.focus();
      inUse();
      s.v = Number(m.v) || 1;
      if (s.v >= 3) {
        s.fast = new FastSender(tell, (m) => { if (s.move.readyState === 'open') s.move.send(JSON.stringify(m)); });
      }
      if (s.v >= 2) { setQuality(s); watchSpeed(s); }
      $('quality').hidden = s.v < 2;
    }
    const n = Math.min(Number(m.screens) || 1, 16);
    $('screen').hidden = n < 2;
    $('screen').replaceChildren(...Array.from({ length: n }, (_, i) => new Option(tr('Monitor {0}', i + 1), i, false, i === m.current)));
  } else if (m.t === 'pong') { s.ctlMs = Math.round(performance.now() - m.at); s.pingAt = 0; }
  else if (m.t === 'clip' && typeof m.s === 'string') { if (m.i === undefined || s.clips.fresh(m.i)) call('clip-write', m.s); }
  else if (m.t === 'idle') {
    if (m.left) toast(tr('Sem uso há um tempo. A sessão vai ser encerrada em {0} segundos. Mexa o mouse para continuar.', Number(m.left)), m.left * 1000);
    else $('toast').hidden = true;
  }
  else if (m.t === 'blocked') stuck(m);
  else if (m.t === 'auth' && !s.up) {
    s.auth = true;
    clearTimeout(s.limit);
    await s.ready; // numa rede rápida, este pedido chega antes de a resposta terminar de ser registrada
    const text = accessText(String(m.nonce), s.sid, s.pc.remoteDescription.sdp, s.pc.localDescription.sdp);
    const proof = await call('device-sign', text);
    if (!s.dead) tell({ t: 'id', ...proof });
  } else if (m.t === 'pin' && !s.up) {
    s.code = !!m.code;
    if (s.code) {
      overlay(m.wrong ? 'Código errado, tente de novo' : 'Digite o código do celular',
        'Abra o app autenticador e digite os 6 números do Nearhand. Um código de reserva também serve.');
    } else {
      overlay(m.wrong ? 'Senha errada, tente de novo' : 'Este PC ainda não foi aprovado',
        'Digite a senha de 6 números que apareceu na tela do outro computador. É só na primeira vez.');
    }
    $('pin-in').maxLength = s.code ? 12 : 7;
    $('pin').hidden = false;
    $('pin-in').value = '';
    $('pin-in').focus();
  } else if (m.t === 'no') {
    ended = true; drop(s);
    const why = m.why === 'tries' && s.code ? 'codetries' : m.why;
    overlay(...(REFUSED[why] || REFUSED.refused), 'Tentar de novo');
  } else if (m.t === 'bye') {
    ended = true; drop(s);
    if (m.why === 'idle') overlay('Encerrado por falta de uso', 'Ninguém mexeu no mouse nem no teclado por um tempo.', 'Conectar de novo');
    else overlay('Acesso encerrado', 'O outro computador encerrou a conexão.', 'Conectar de novo');
    if (everConnected) send('viewer-ended');
  }
}

/* ---------- qualidade: alivia sozinha quando este PC ou a rede não acompanha ---------- */
let level = navigator.hardwareConcurrency <= 4 ? 1 : 0; // 0 alta, 1 média, 2 leve
function setQuality(s) {
  const pick = $('quality').value;
  s.level = pick === 'auto' ? level : Number(pick);
  tell({ t: 'quality', level: s.level });
}
function watchSpeed(s) {
  let old = null; let slow = 0; let last = performance.now();
  s.stats = setInterval(async () => {
    const now = performance.now();
    const lag = Math.max(0, now - last - 2000); // quanto a janela atrasou para rodar este relógio
    last = now;
    // Comando sem resposta por muito tempo com a janela viva: a fila travou, abre outra conexão.
    if (s.pingAt && now - s.pingAt > 9000 && lag < 1000) return lost(s);
    if (!s.pingAt) { s.pingAt = now; tell({ t: 'ping', at: now }); }
    const all = [...(await s.pc.getStats()).values()];
    const v = all.find((x) => x.type === 'inbound-rtp' && x.kind === 'video');
    const net = all.find((x) => x.type === 'candidate-pair' && x.nominated && x.state === 'succeeded');
    if (!v || s.dead) return;
    const d = (k) => (v[k] || 0) - (old?.[k] || 0);
    const frames = d('framesDecoded');
    const st = {
      lag: Math.round(lag), fps: Math.round(frames / 2),
      dec: frames ? Math.round((d('totalDecodeTime') / frames) * 1000) : 0,
      drop: d('framesDropped'), lost: d('packetsLost'), kbps: Math.round((d('bytesReceived') * 8) / 2000),
      rtt: Math.round((net?.currentRoundTripTime || 0) * 1000), ctl: s.ctlMs ?? -1, fila: s.ctl.bufferedAmount,
      w: v.frameWidth || 0, level: s.level, viu: seen, foco: document.activeElement === video ? 1 : 0, cores: navigator.hardwareConcurrency,
    };
    old = v;
    // Vai pelos dois canais: se só um chegar, o registro mostra qual está preso.
    if (s.move.readyState === 'open') s.move.send(JSON.stringify({ t: 'stat', via: 1, ...st }));
    tell({ t: 'stat', via: 2, ...st });
    $('stat').textContent = `${st.fps} fps, ${st.rtt} ms`;
    const heavy = st.lag > 200 || st.dec > 50 || st.ctl > 1500 || (frames > 6 && st.drop > frames * 0.4);
    slow = heavy ? slow + 1 : 0;
    if (slow >= 2 && $('quality').value === 'auto' && level < 2) {
      level++; slow = 0; setQuality(s);
      toast('Imagem mais leve, para este PC acompanhar melhor');
    }
  }, 2000);
}
$('quality').onchange = () => { if (cur?.up) setQuality(cur); video.focus(); };

/* ---------- mouse e teclado ---------- */
function point(e) {
  const r = video.getBoundingClientRect();
  const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  const w = video.videoWidth * k; const h = video.videoHeight * k;
  const c = (v) => Math.min(Math.max(v, 0), 1);
  return { x: c((e.clientX - r.left - (r.width - w) / 2) / w), y: c((e.clientY - r.top - (r.height - h) / 2) / h) };
}
// Não depende do desenho da tela: num PC lento o vídeo atrasa, mas o mouse continua indo.
let pending = null; let resting = null; let moveTimer = null; let seq = 0;
let seen = 0; // eventos que este PC captou sobre a janela, antes de qualquer envio
for (const t of ['pointermove', 'mousedown', 'keydown']) window.addEventListener(t, () => { seen++; }, true);

function flushMove() {
  moveTimer = null;
  if (!cur?.up) return;
  if (!pending) { // o mouse parou: a posição final vai pelo canal que garante a entrega
    if (resting) tell({ t: 'm', n: ++seq, ...resting });
    resting = null;
    return;
  }
  const m = { t: 'm', n: ++seq, ...pending };
  resting = pending;
  pending = null;
  if (cur.v >= 2 && cur.move.readyState === 'open') cur.move.send(JSON.stringify(m)); else tell(m);
  moveTimer = setTimeout(flushMove, 16);
}
video.addEventListener('pointermove', (e) => {
  if (!video.videoWidth) return;
  pending = point(e);
  if (!moveTimer) flushMove();
});
const press = (d) => (e) => {
  if (!video.videoWidth) return;
  e.preventDefault();
  pending = resting = null;
  video.focus();
  command({ t: 'b', n: ++seq, b: e.button, d, ...point(e) });
};
video.addEventListener('pointerdown', (e) => video.setPointerCapture(e.pointerId));
video.addEventListener('mousedown', press(true));
video.addEventListener('mouseup', press(false));
video.addEventListener('contextmenu', (e) => e.preventDefault());
video.addEventListener('wheel', (e) => {
  e.preventDefault();
  const k = e.deltaMode ? 40 : 1.2;
  command({ t: 'w', dx: e.deltaX * k, dy: e.deltaY * k });
}, { passive: false });
// Só com a tela do outro PC em uso os atalhos do Windows vão para lá (ver hotkeys.js).
const inUse = () => send('in-use', !!cur?.up && document.activeElement === video);
video.addEventListener('focus', inUse);
video.addEventListener('blur', inUse);
const down = new Set();
function sendKey(c, d) { if (d) down.add(c); else down.delete(c); command({ t: 'k', c, d }); }
on('hotkey', ({ c, d, alt, ctrl }) => {
  if (!cur?.up) return;
  seen++;
  // O Alt vem por outro caminho: se o Tab chegar primeiro, ele vai junto.
  if (d && alt && !down.has('AltLeft') && !down.has('AltRight')) sendKey('AltLeft', true);
  if (d && ctrl && !alt && !down.has('ControlLeft') && !down.has('ControlRight')) sendKey('ControlLeft', true);
  sendKey(c, d);
});
const key = (d) => (e) => {
  if (document.activeElement !== video || !cur?.up) return;
  e.preventDefault();
  // O Windows só avisa quando o Print Screen é solto: o "apertar" precisa ser enviado junto.
  if (e.code === 'PrintScreen') { if (!d) combo('PrintScreen'); return; }
  sendKey(e.code, d);
};
function combo(keys) {
  const list = keys.split('+');
  for (const c of list) command({ t: 'k', c, d: true });
  for (const c of list.reverse()) command({ t: 'k', c, d: false });
}
// Atalhos que o Windows deste PC não deixa passar.
$('keys').onchange = (e) => { const k = e.target.value; e.target.value = ''; video.focus(); combo(k); };
window.addEventListener('keydown', key(true));
window.addEventListener('keyup', key(false));
const letGo = () => { down.clear(); command({ t: 'up' }); };
video.addEventListener('blur', letGo);
window.addEventListener('blur', letGo);

/* ---------- barra ---------- */
on('clip', ({ text, png }) => {
  if (!cur?.up) return;
  const modern = cur.v >= 4;
  if (text && fitsMessage(text)) command({ t: 'clip', s: text, i: modern ? cur.clips.next() : undefined });
  else if (!modern) toast('O outro PC precisa da versão nova do Nearhand para receber imagens copiadas');
  else if (text) cur.clips.send('text', new TextEncoder().encode(text));
  else { toast('Enviando a imagem copiada'); cur.clips.send('image', png); }
});
$('screen').onchange = (e) => { tell({ t: 'screen', i: Number(e.target.value) }); video.focus(); };
function sendFiles(list, drop) {
  for (const f of list) {
    cur?.files.send({ name: f.name, size: f.size, drop, read: (o, n) => f.slice(o, o + n).arrayBuffer() });
  }
}
$('send').onclick = () => $('picker').click();
$('picker').onchange = (e) => { sendFiles([...e.target.files]); e.target.value = ''; video.focus(); };
$('receive').onclick = () => {
  wantFiles++;
  tell({ t: 'getfile' });
  toast('Escolha o arquivo na janela que abriu no outro computador');
  video.focus();
};
$('full').onclick = async () => {
  if (document.fullscreenElement) return document.exitFullscreen();
  await document.documentElement.requestFullscreen();
  await navigator.keyboard?.lock?.().catch(() => {}); // Win e Alt+Tab passam a ir para o outro PC
  video.focus();
};
document.addEventListener('fullscreenchange', () => {
  $('full').textContent = tr(document.fullscreenElement ? 'Sair da tela cheia' : 'Tela cheia');
});
document.addEventListener('pointermove', (e) => {
  document.body.classList.toggle('peek', e.clientY < 4 || (e.clientY < 48 && document.body.classList.contains('peek')));
});
document.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (cur?.up && e.dataTransfer.types.includes('Files')) toast('Solte na pasta ou na área de trabalho do outro PC', 1200);
});
document.addEventListener('drop', (e) => {
  e.preventDefault();
  if (!cur?.up) return;
  const items = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
  const files = items.filter((i) => !i.webkitGetAsEntry()?.isDirectory).map((i) => i.getAsFile()).filter(Boolean);
  if (files.length < items.length) toast('Pastas não vão inteiras: compacte em ZIP ou arraste os arquivos de dentro dela');
  if (!files.length) return;
  const { x, y } = e.target === video && video.videoWidth ? point(e) : {};
  sendFiles(files, x === undefined ? undefined : cur.files.place(x, y));
  video.focus();
});
$('close').onclick = () => send('viewer-close'); // window.close() cortaria a conexão antes do aviso
on('leave', () => {
  ended = true;
  tell({ t: 'bye' });
  setTimeout(() => { if (cur) drop(cur); }, 150);
});
$('pin').onsubmit = (e) => {
  e.preventDefault();
  const pin = $('pin-in').value.replace(/[^a-z0-9]/gi, '');
  if (/^\d{6}$/.test(pin) || (cur?.code && pin.length === 10)) { tell({ t: 'pin', pin }); overlay('Conferindo'); }
};
$('retry').onclick = () => { everConnected = false; connect(); };
window.addEventListener('beforeunload', () => { ended = true; if (cur) drop(cur); });

(async () => {
  info = await call('viewer-info');
  $('name').textContent = info.title || tr('Conectando');
  keys = await deriveKeys(info.code);
  connect();
})();
