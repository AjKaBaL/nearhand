// Lado que acessa: mostra a tela do outro PC e envia mouse, teclado, texto copiado e arquivos.
import { Signal, deriveKeys, gathered, fitsMessage } from './signal.js';
import { FileLink } from './files.js';

const { call, on } = window.nearhand;
const $ = (id) => document.getElementById(id);
const video = $('video');
const store = {
  begin: (n) => call('file-begin', n), write: (i, b) => call('file-write', i, b),
  end: (i) => call('file-end', i), abort: (i) => call('file-abort', i),
};

let info; let keys; let cur = null; let ended = false; let wantFiles = 0; let everConnected = false;

function overlay(title, detail = '', button = null) {
  $('overlay').hidden = !title;
  $('o-title').textContent = title || '';
  $('o-detail').textContent = detail;
  $('retry').hidden = !button;
  if (button) $('retry').textContent = button;
}
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}
const tell = (m) => { if (cur?.ctl.readyState === 'open') cur.ctl.send(JSON.stringify(m)); };

function drop(s) {
  s.dead = true;
  clearInterval(s.resend); clearTimeout(s.limit); clearTimeout(s.lost);
  s.signal?.close();
  s.pc.close();
  if (cur === s) cur = null;
  $('tools').hidden = true;
}

async function connect() {
  if (cur) drop(cur);
  ended = false;
  overlay(everConnected ? 'Reconectando' : `Conectando${info.title ? ' a ' + info.title : ''}`,
    everConnected ? ($('o-detail').textContent || 'A conexão caiu. Estou tentando de novo sozinho.') : 'Procurando o outro computador.');
  const pc = new RTCPeerConnection({ iceServers: info.ice });
  const s = { pc, sid: crypto.randomUUID(), up: false };
  cur = s;
  pc.addTransceiver('video', { direction: 'recvonly' });
  s.ctl = pc.createDataChannel('ctl');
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
    onStatus: (n) => { if (n && !s.answered) s.signal.send(offer); },
    onMessage: (m) => reply(s, m),
  });
  s.resend = setInterval(() => { if (!s.answered) s.signal.send(offer); }, 4000);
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
    clearInterval(s.resend); clearTimeout(s.limit);
    s.limit = setTimeout(() => giveUp(s), 25000);
    if (!everConnected) overlay('Computador encontrado', 'Abrindo a conexão direta.');
    await s.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
  }
}

function giveUp(s) {
  if (s.dead || s.up) return;
  const { found, direct } = s;
  const net = s.signal.online;
  drop(s);
  if (everConnected) {
    $('o-detail').textContent = found ? 'O outro PC respondeu, mas a conexão não abriu. Continuo tentando.'
      : 'O outro PC não respondeu: pode estar desligado, sem internet ou com o código trocado. Continuo tentando.';
    return setTimeout(() => { if (!ended && !cur) connect(); }, 3000);
  }
  ended = true;
  if (!net) overlay('Sem acesso à internet', 'Não consegui falar com nenhum ponto de encontro. Confira a rede.', 'Tentar de novo');
  else if (!found) overlay('Computador não encontrado', 'Veja se ele está ligado, com o Nearhand aberto e o acesso ativado, e se o código não mudou.', 'Tentar de novo');
  else {
    overlay('A rede impediu a conexão direta', direct
      ? 'Os dois PCs se encontraram, mas um firewall ou roteador bloqueou o caminho. Um servidor TURN em Ajustes de rede resolve.'
      : 'Esta rede parece bloquear conexões UDP, comum em empresas. Um servidor TURN em Ajustes de rede resolve.', 'Tentar de novo');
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
    }
    const n = Math.min(Number(m.screens) || 1, 16);
    $('screen').hidden = n < 2;
    $('screen').replaceChildren(...Array.from({ length: n }, (_, i) => new Option(`Monitor ${i + 1}`, i, false, i === m.current)));
  } else if (m.t === 'clip' && typeof m.s === 'string') call('clip-write', m.s);
  else if (m.t === 'bye') {
    ended = true; drop(s);
    overlay('Acesso encerrado', 'O outro computador encerrou a conexão.', 'Conectar de novo');
  }
}

/* ---------- mouse e teclado ---------- */
function point(e) {
  const r = video.getBoundingClientRect();
  const k = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
  const w = video.videoWidth * k; const h = video.videoHeight * k;
  const c = (v) => Math.min(Math.max(v, 0), 1);
  return { x: c((e.clientX - r.left - (r.width - w) / 2) / w), y: c((e.clientY - r.top - (r.height - h) / 2) / h) };
}
let pending = null;
video.addEventListener('pointermove', (e) => {
  if (!video.videoWidth) return;
  if (!pending) requestAnimationFrame(() => { if (pending) tell({ t: 'm', ...pending }); pending = null; });
  pending = point(e);
});
const press = (d) => (e) => {
  if (!video.videoWidth) return;
  e.preventDefault();
  pending = null;
  video.focus();
  tell({ t: 'b', b: e.button, d, ...point(e) });
};
video.addEventListener('pointerdown', (e) => video.setPointerCapture(e.pointerId));
video.addEventListener('mousedown', press(true));
video.addEventListener('mouseup', press(false));
video.addEventListener('contextmenu', (e) => e.preventDefault());
video.addEventListener('wheel', (e) => {
  e.preventDefault();
  const k = e.deltaMode ? 40 : 1.2;
  tell({ t: 'w', dx: e.deltaX * k, dy: e.deltaY * k });
}, { passive: false });
const key = (d) => (e) => {
  if (document.activeElement !== video || !cur?.up) return;
  e.preventDefault();
  tell({ t: 'k', c: e.code, d });
};
window.addEventListener('keydown', key(true));
window.addEventListener('keyup', key(false));
video.addEventListener('blur', () => tell({ t: 'up' }));
window.addEventListener('blur', () => tell({ t: 'up' }));

/* ---------- barra ---------- */
on('clip', (text) => { if (fitsMessage(text)) tell({ t: 'clip', s: text }); });
$('screen').onchange = (e) => { tell({ t: 'screen', i: Number(e.target.value) }); video.focus(); };
function sendFiles(list) {
  for (const f of list) {
    cur?.files.send({ name: f.name, size: f.size, read: (o, n) => f.slice(o, o + n).arrayBuffer() });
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
  $('full').textContent = document.fullscreenElement ? 'Sair da tela cheia' : 'Tela cheia';
});
document.addEventListener('pointermove', (e) => {
  document.body.classList.toggle('peek', e.clientY < 4 || (e.clientY < 48 && document.body.classList.contains('peek')));
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); sendFiles([...e.dataTransfer.files]); });
$('close').onclick = () => { ended = true; if (cur) drop(cur); window.close(); };
$('retry').onclick = () => { everConnected = false; connect(); };
window.addEventListener('beforeunload', () => { ended = true; if (cur) drop(cur); });

(async () => {
  info = await call('viewer-info');
  $('name').textContent = info.title || 'Conectando';
  keys = await deriveKeys(info.code);
  connect();
})();
