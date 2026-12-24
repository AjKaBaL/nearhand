const { on, send, tr } = window.nearhand;
const $ = (id) => document.getElementById(id);
function show(open) { $('panel').hidden = !open; $('tab').hidden = open; }
on('banner', ({ name, since, open }) => {
  $('who').textContent = name;
  $('since').textContent = tr('Conectado desde {0}', since);
  show(open);
});
on('panel', show);
$('hide').onclick = () => send('panel', false);
$('tab').onclick = () => send('panel', true);
$('stop').onclick = () => send('stop-hosting');
