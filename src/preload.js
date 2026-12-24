const { contextBridge, ipcRenderer } = require('electron');

const CALLS = ['state', 'set', 'set-turn', 'new-code', 'copy', 'connect', 'open-machine', 'rename-machine',
  'remove-machine', 'screens', 'use-display', 'hosting', 'ask', 'viewer-info', 'viewer-connected',
  'clip-write', 'file-begin', 'file-write', 'file-end', 'file-abort', 'file-pick', 'file-read', 'file-close'];
const SENDS = ['input', 'stop-hosting', 'diag'];
const EVENTS = ['state', 'clip', 'banner', 'stop-hosting'];

contextBridge.exposeInMainWorld('nearhand', {
  call: (name, ...args) => {
    if (!CALLS.includes(name)) throw new Error(name);
    return ipcRenderer.invoke(name, ...args);
  },
  send: (name, arg) => { if (SENDS.includes(name)) ipcRenderer.send(name, arg); },
  on: (name, fn) => { if (EVENTS.includes(name)) ipcRenderer.on(name, (_e, v) => fn(v)); },
});
