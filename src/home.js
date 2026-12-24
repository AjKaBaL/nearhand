import qrcode from 'qrcode-generator';
import { Host } from './host.js';

const { call, on, tr, locale } = window.nearhand;
const $ = (id) => document.getElementById(id);
const pretty = (c) => c.match(/.{1,4}/g).join('-');
let state;

const STATUS = {
  off: 'Acesso desativado',
  connecting: 'Preparando a conexão',
  ready: 'Pronto para ser acessado',
};
let status = ['connecting'];
function showStatus() {
  const [k, name] = status;
  $('status').textContent = k === 'busy' ? tr('{0} está usando este PC', name) : tr(STATUS[k]);
  $('status').dataset.s = k;
}
const host = new Host((k, name) => {
  status = [k, name]; showStatus();
  if (!$('settings').hidden) showHistory();
});

function machineRow(m) {
  const li = document.createElement('li');
  const go = document.createElement('button');
  go.className = 'machine';
  go.textContent = m.name;
  go.title = tr('Conectar a {0}', m.name);
  go.onclick = async () => fail(await call('open-machine', m.id));
  const ren = document.createElement('button');
  ren.className = 'quiet';
  ren.textContent = tr('Renomear');
  ren.onclick = () => {
    const f = document.createElement('input');
    f.value = m.name; f.maxLength = 60; f.setAttribute('aria-label', tr('Novo nome'));
    let done = false;
    const save = (ok) => { if (!done) { done = true; call('rename-machine', m.id, ok ? f.value : m.name); } };
    f.onkeydown = (e) => { if (e.key === 'Enter') save(true); if (e.key === 'Escape') save(false); };
    f.onblur = () => save(true);
    go.replaceWith(f); f.focus(); f.select();
  };
  const del = document.createElement('button');
  del.className = 'quiet';
  del.textContent = tr('Remover');
  del.onclick = () => {
    if (del.dataset.sure) return call('remove-machine', m.id);
    del.dataset.sure = '1'; del.textContent = tr('Confirmar');
    setTimeout(() => { delete del.dataset.sure; del.textContent = tr('Remover'); }, 3000);
  };
  li.append(go, ren, del);
  return li;
}

function trustedRow(d) {
  const li = document.createElement('li');
  const name = document.createElement('span');
  name.textContent = d.name;
  name.title = tr('Aprovado em {0}', new Date(d.added).toLocaleString(locale()));
  const del = document.createElement('button');
  del.className = 'quiet';
  del.textContent = tr('Remover');
  del.onclick = () => call('remove-trusted', d.id);
  li.append(name, del);
  return li;
}

const fail = (text) => { $('error').textContent = text || ''; };

/* ---------- histórico ---------- */
const WHY = {
  viewer: 'encerrado por quem acessava', host: 'encerrado neste PC', idle: 'encerrado por falta de uso',
  lost: 'a conexão caiu', replaced: 'outro acesso assumiu',
  tries: 'errou a senha ou o código', refused: 'recusado neste PC', blocked: 'bloqueado por erros anteriores',
  busy: 'outro PC estava sendo aprovado', late: 'não digitou a tempo', old: 'versão antiga do Nearhand',
  bad: 'identificação inválida', screen: 'a tela não pôde ser mostrada',
};
function howLong(sec) {
  if (sec < 60) return tr('{0} s', sec);
  const min = Math.round(sec / 60);
  return min < 60 ? tr('{0} min', min) : tr('{0} h {1} min', Math.floor(min / 60), min % 60);
}
async function showHistory() {
  const all = await call('history');
  $('h-empty').hidden = all.length > 0;
  $('h-list').replaceChildren(...all.map((e) => {
    const li = document.createElement('li');
    const when = document.createElement('time');
    when.textContent = new Date(e.at).toLocaleString(locale(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const what = document.createElement('span');
    const why = tr(WHY[e.why] || String(e.why));
    what.textContent = e.kind === 'denied' ? tr('{0} não entrou: {1}', e.name, why) : tr('{0}, {1}: {2}', e.name, howLong(e.seconds), why);
    what.title = what.textContent;
    if (e.kind === 'denied') what.className = 'bad';
    li.append(when, what);
    return li;
  }));
}

/* ---------- código do celular ---------- */
let setup = null; // null, 'qr' ou 'codes'
function showPhone() {
  $('phone-off-view').hidden = !!setup || !!state.phone;
  $('phone-setup').hidden = setup !== 'qr';
  $('phone-codes').hidden = setup !== 'codes';
  $('phone-on-view').hidden = !!setup || !state.phone;
  if (state.phone) $('phone-left').textContent = tr('Códigos de reserva restantes: {0}', state.phone.left);
}
function drawQr(text) {
  const q = qrcode(0, 'M');
  q.addData(text); q.make();
  const c = $('qr'); const g = c.getContext('2d'); const n = q.getModuleCount() + 4; const k = Math.floor(296 / n);
  c.width = c.height = n * k;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#000';
  for (let y = 0; y < n - 4; y++) for (let x = 0; x < n - 4; x++) if (q.isDark(y, x)) g.fillRect((x + 2) * k, (y + 2) * k, k, k);
}
$('phone-start').onclick = async () => {
  const p = await call('phone-begin');
  drawQr(p.uri);
  $('phone-key').textContent = p.secret.match(/.{4}/g).join(' ');
  $('phone-in').value = ''; $('phone-error').textContent = '';
  setup = 'qr'; showPhone(); $('phone-in').focus();
};
$('phone-cancel').onclick = () => { setup = null; showPhone(); };
let spare = [];
$('phone-form').onsubmit = async (e) => {
  e.preventDefault();
  setup = 'codes'; // evita piscar a tela "ligado" antes dos códigos
  spare = await call('phone-confirm', $('phone-in').value);
  if (!spare) {
    setup = 'qr'; showPhone();
    $('phone-error').textContent = tr('Esse número não confere. Espere o próximo e veja se a hora do celular está certa.');
    return $('phone-in').select();
  }
  spare = spare.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
  $('spare').replaceChildren(...spare.map((c) => Object.assign(document.createElement('li'), { textContent: c })));
  $('phone-key').textContent = '';
  showPhone();
};
$('spare-copy').onclick = async () => {
  await call('copy', spare.join('\n'));
  $('spare-copy').textContent = tr('Copiado');
  setTimeout(() => { $('spare-copy').textContent = tr('Copiar códigos'); }, 1500);
};
$('spare-done').onclick = () => { setup = null; spare = []; $('spare').replaceChildren(); showPhone(); };
$('phone-stop').onclick = async () => {
  const ok = await call('phone-off');
  $('phone-msg').textContent = ok ? '' : tr('Só dá para desligar quando ninguém está conectado a este PC.');
};

/* ---------- abas ---------- */
function openTab(name) {
  for (const x of ['connect', 'settings']) {
    $(x).hidden = x !== name;
    $('tab-' + x).setAttribute('aria-selected', x === name);
  }
  if (name === 'settings') showHistory();
}
for (const x of ['connect', 'settings']) $('tab-' + x).onclick = () => openTab(x);

const SWITCHES = ['enabled', 'ask', 'always', 'light', 'clip', 'thanks'];
function render(s) {
  state = s;
  $('code').textContent = pretty(s.code);
  $('mine').classList.toggle('disabled', !s.enabled);
  for (const k of SWITCHES) $(k).checked = s[k];
  $('lang').value = s.lang;
  $('idle').value = s.idle;
  showStatus();
  showPhone();
  $('list').replaceChildren(...s.machines.map(machineRow));
  $('empty').hidden = s.machines.length > 0;
  document.title = `Nearhand ${s.version}`;
  $('version').textContent = tr('Versão {0}', s.version);
  $('t-count').textContent = tr('PCs aprovados ({0})', s.trusted.length);
  $('t-list').replaceChildren(...s.trusted.map(trustedRow));
  if (!$('net-form').contains(document.activeElement)) {
    $('t-url').value = s.turn?.urls || '';
    $('t-user').value = s.turn?.username || '';
    $('t-pass').value = s.turn?.credential || '';
  }
  host.configure(s);
}

for (const k of SWITCHES) $(k).onchange = (e) => call('set', k, e.target.checked);
$('lang').onchange = async (e) => { await call('set', 'lang', e.target.value); showHistory(); };
$('idle').onchange = (e) => call('set', 'idle', Number(e.target.value));
$('copy').onclick = async () => {
  await call('copy', pretty(state.code));
  $('copy').textContent = tr('Copiado');
  setTimeout(() => { $('copy').textContent = tr('Copiar'); }, 1500);
};
$('renew').onclick = () => {
  const b = $('renew');
  if (b.dataset.sure) { delete b.dataset.sure; b.textContent = tr('Trocar código'); return call('new-code'); }
  b.dataset.sure = '1'; b.textContent = tr('Trocar mesmo?');
  setTimeout(() => { delete b.dataset.sure; b.textContent = tr('Trocar código'); }, 3000);
};
$('target').oninput = (e) => {
  const c = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  if (e.target.selectionStart === e.target.value.length) e.target.value = c ? pretty(c) : '';
  fail('');
};
$('form').onsubmit = async (e) => {
  e.preventDefault();
  const err = await call('connect', { code: $('target').value, save: $('save').checked });
  fail(err);
  if (!err) $('target').value = '';
};
$('net-form').onsubmit = async (e) => {
  e.preventDefault();
  const ok = await call('set-turn', { urls: $('t-url').value, username: $('t-user').value, credential: $('t-pass').value });
  $('t-msg').textContent = tr(ok ? 'Salvo' : 'O endereço começa com turn: ou turns:');
};

on('state', render);
call('state').then(render);
