const { contextBridge, ipcRenderer } = require('electron');

const CALLS = ['state', 'set', 'set-turn', 'new-code', 'copy', 'connect', 'open-machine', 'rename-machine',
  'remove-machine', 'screens', 'use-display', 'hosting', 'ask', 'viewer-info', 'viewer-connected',
  'gate-check', 'gate-pin', 'gate-forget', 'remove-trusted', 'device-sign', 'history', 'phone-begin', 'phone-confirm', 'phone-off',
  'clip-write', 'clip-image', 'file-place', 'file-begin', 'file-write', 'file-end', 'file-abort', 'file-pick', 'file-read', 'file-close'];
const SENDS = ['stop-hosting', 'diag', 'panel', 'pin-refuse', 'denied', 'viewer-ended', 'viewer-close', 'thanks', 'in-use'];
const EVENTS = ['state', 'clip', 'banner', 'panel', 'pin', 'pin-refused', 'stop-hosting', 'leave', 'hotkey', 'blocked'];

// Mouse e teclado vão direto ao processo deles, mesmo com o processo principal ocupado.
let inputPort = null;
ipcRenderer.on('input-port', (e) => { inputPort = e.ports[0]; });

/* ---------- idioma: o texto em português é a própria chave ---------- */
let words = ipcRenderer.sendSync('words');
const tr = (text, ...v) => (words.dict[text] || text).replace(/\{(\d)\}/g, (_, i) => v[i] ?? '');
function translate() {
  document.documentElement.lang = words.locale;
  for (const el of document.querySelectorAll('[data-t]')) {
    el.dataset.t ||= el.textContent.trim();
    el.textContent = tr(el.dataset.t);
  }
  for (const el of document.querySelectorAll('[data-ta]')) {
    for (const name of el.dataset.ta.split(' ')) {
      const key = 'ta' + name.replace(/-/g, '');
      el.dataset[key] ||= el.getAttribute(name);
      el.setAttribute(name, tr(el.dataset[key]));
    }
  }
}
window.addEventListener('DOMContentLoaded', translate);
ipcRenderer.on('words', (_e, w) => { words = w; translate(); });

contextBridge.exposeInMainWorld('nearhand', {
  call: (name, ...args) => {
    if (!CALLS.includes(name)) throw new Error(name);
    return ipcRenderer.invoke(name, ...args);
  },
  input: (m) => inputPort?.postMessage(m),
  send: (name, arg) => { if (SENDS.includes(name)) ipcRenderer.send(name, arg); },
  on: (name, fn) => { if (EVENTS.includes(name)) ipcRenderer.on(name, (_e, v) => fn(v)); },
  tr,
  locale: () => words.locale,
});
