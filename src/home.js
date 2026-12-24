import { Host } from './host.js';

const { call, on } = window.nearhand;
const $ = (id) => document.getElementById(id);
const pretty = (c) => c.match(/.{1,4}/g).join('-');
let state;

const STATUS = {
  off: 'Acesso desativado',
  connecting: 'Preparando a conexão',
  ready: 'Pronto para ser acessado',
};
const host = new Host((s, name) => {
  $('status').textContent = s === 'busy' ? `${name} está usando este PC` : STATUS[s];
  $('status').dataset.s = s;
});

function machineRow(m) {
  const li = document.createElement('li');
  const go = document.createElement('button');
  go.className = 'machine';
  go.textContent = m.name;
  go.title = `Conectar a ${m.name}`;
  go.onclick = async () => fail(await call('open-machine', m.id));
  const ren = document.createElement('button');
  ren.className = 'quiet';
  ren.textContent = 'Renomear';
  ren.onclick = () => {
    const f = document.createElement('input');
    f.value = m.name; f.maxLength = 60; f.setAttribute('aria-label', 'Novo nome');
    let done = false;
    const save = (ok) => { if (!done) { done = true; call('rename-machine', m.id, ok ? f.value : m.name); } };
    f.onkeydown = (e) => { if (e.key === 'Enter') save(true); if (e.key === 'Escape') save(false); };
    f.onblur = () => save(true);
    go.replaceWith(f); f.focus(); f.select();
  };
  const del = document.createElement('button');
  del.className = 'quiet';
  del.textContent = 'Remover';
  del.onclick = () => {
    if (del.dataset.sure) return call('remove-machine', m.id);
    del.dataset.sure = '1'; del.textContent = 'Confirmar';
    setTimeout(() => { delete del.dataset.sure; del.textContent = 'Remover'; }, 3000);
  };
  li.append(go, ren, del);
  return li;
}

function trustedRow(d) {
  const li = document.createElement('li');
  const name = document.createElement('span');
  name.textContent = d.name;
  name.title = `Aprovado em ${new Date(d.added).toLocaleString('pt-BR')}`;
  const del = document.createElement('button');
  del.className = 'quiet';
  del.textContent = 'Remover';
  del.onclick = () => call('remove-trusted', d.id);
  li.append(name, del);
  return li;
}

const fail = (text) => { $('error').textContent = text || ''; };

function render(s) {
  state = s;
  $('code').textContent = pretty(s.code);
  $('mine').classList.toggle('disabled', !s.enabled);
  for (const k of ['enabled', 'ask', 'always', 'light']) $(k).checked = s[k];
  $('list').replaceChildren(...s.machines.map(machineRow));
  $('empty').hidden = s.machines.length > 0;
  document.title = `Nearhand ${s.version}`;
  $('version').textContent = `Versão ${s.version}`;
  $('t-count').textContent = `PCs aprovados (${s.trusted.length})`;
  $('t-list').replaceChildren(...s.trusted.map(trustedRow));
  if (!$('net').open) {
    $('t-url').value = s.turn?.urls || '';
    $('t-user').value = s.turn?.username || '';
    $('t-pass').value = s.turn?.credential || '';
  }
  host.configure(s);
}

for (const k of ['enabled', 'ask', 'always', 'light']) $(k).onchange = (e) => call('set', k, e.target.checked);
$('copy').onclick = async () => {
  await call('copy', pretty(state.code));
  $('copy').textContent = 'Copiado';
  setTimeout(() => { $('copy').textContent = 'Copiar'; }, 1500);
};
$('renew').onclick = () => {
  const b = $('renew');
  if (b.dataset.sure) { delete b.dataset.sure; b.textContent = 'Trocar código'; return call('new-code'); }
  b.dataset.sure = '1'; b.textContent = 'Trocar mesmo?';
  setTimeout(() => { delete b.dataset.sure; b.textContent = 'Trocar código'; }, 3000);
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
  $('t-msg').textContent = ok ? 'Salvo' : 'O endereço começa com turn: ou turns:';
};

on('state', render);
call('state').then(render);
