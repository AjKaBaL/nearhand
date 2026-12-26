// Processo só do mouse e do teclado. Quando alguém clica na barra de título de uma janela do
// Nearhand, o Windows segura o processo dela até o botão ser solto. Se fosse ele a soltar o
// botão, os comandos travariam para sempre. Aqui os comandos chegam direto da conexão.
const { createInput } = require('./input');
const { holdKeys } = require('./hotkeys');

const input = createInput({ dryRun: process.argv.includes('--simulado') });
let port = null;
let on = false;
let sent = '';
let letGo = null; // desliga a captura de atalhos (ver hotkeys.js)

function report() {
  const now = JSON.stringify(input.count);
  if (now === sent && !input.log.length) return;
  sent = now;
  process.parentPort.postMessage({ count: input.count, log: input.log.splice(0) });
}
setInterval(report, 100);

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
  if (data.display) input.setDisplay(data.display);
  if ('on' in data) { on = data.on; if (!on) input.release(); process.parentPort.postMessage({ ack: data.id }); }
});
