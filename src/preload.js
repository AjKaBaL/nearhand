const { contextBridge, ipcRenderer } = require('electron');

const CALLS = ['state', 'set', 'set-turn', 'new-code', 'copy', 'connect', 'open-machine', 'rename-machine',
  'remove-machine', 'screens', 'use-display', 'hosting', 'ask', 'viewer-info', 'viewer-connected',
  'gate-check', 'gate-pin', 'gate-forget', 'remove-trusted', 'device-sign',
  'clip-write', 'file-begin', 'file-write', 'file-end', 'file-abort', 'file-pick', 'file-read', 'file-close'];
const SENDS = ['stop-hosting', 'diag', 'panel', 'pin-refuse'];
const EVENTS = ['state', 'clip', 'banner', 'panel', 'pin', 'pin-refused', 'stop-hosting'];

// Mouse e teclado vão direto ao processo deles, mesmo com o processo principal ocupado.
let inputPort = null;
ipcRenderer.on('input-port', (e) => { inputPort = e.ports[0]; });

contextBridge.exposeInMainWorld('nearhand', {
  call: (name, ...args) => {
    if (!CALLS.includes(name)) throw new Error(name);
    return ipcRenderer.invoke(name, ...args);
  },
  input: (m) => inputPort?.postMessage(m),
  send: (name, arg) => { if (SENDS.includes(name)) ipcRenderer.send(name, arg); },
  on: (name, fn) => { if (EVENTS.includes(name)) ipcRenderer.on(name, (_e, v) => fn(v)); },
});
