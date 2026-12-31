// Processo só do mouse e do teclado. Quando alguém clica na barra de título de uma janela do
// Nearhand, o Windows segura o processo dela até o botão ser solto. Se fosse ele a soltar o
// botão, os comandos travariam para sempre. Aqui os comandos chegam direto da conexão.
const { createInput } = require('./input');
const { holdKeys } = require('./hotkeys');
const { createWatch, windowsSenses } = require('./blocked');

const simulated = process.argv.includes('--simulado');
let pretend = null; // nos testes: programa que estaria na frente, bloqueando
let since = 0; // e desde quando
const tick = () => Date.now() % 2 ** 32;
const watch = createWatch(simulated
  ? { now: tick, lastInput: () => (pretend === null ? tick() : since), front: () => pretend }
  : windowsSenses());
const input = createInput({ dryRun: simulated, onSent: watch.sent });
let port = null;
let on = false;
let sent = '';
let blocked = 'null';
let letGo = null; // desliga a captura de atalhos (ver hotkeys.js)

function report() {
  const now = JSON.stringify(input.count);
  if (now === sent && !input.log.length) return;
  sent = now;
  process.parentPort.postMessage({ count: input.count, log: input.log.splice(0) });
}
setInterval(report, 100);
setInterval(() => {
  const state = on ? watch.check() : null;
  if (JSON.stringify(state) === blocked) return;
  blocked = JSON.stringify(state);
  process.parentPort.postMessage({ blocked: state });
}, 200);

process.parentPort.on('message', ({ data, ports }) => {
  if (ports.length) {
    port?.close();
    [port] = ports;
    port.on('message', (e) => { if (on) input.handle(e.data); });
    port.start();
  }
  if ('hold' in data) {
    letGo?.();
    letGo = data.hold === null ? null : holdKeys(data.hold, {
      only: data.only, onKey: (key) => process.parentPort.postMessage({ hotkey: key }),
      onReady: (ok) => process.parentPort.postMessage({ held: ok }),
    });
  }
  if (simulated && 'pretend' in data) { pretend = data.pretend; since = tick() - 100; }
  if (data.display) input.setDisplay(data.display);
  if ('on' in data) { on = data.on; if (!on) { input.release(); watch.reset(); } process.parentPort.postMessage({ ack: data.id }); }
});
