// Pasta debaixo de um ponto da tela. A janela do Explorador do teste fica invisível o tempo todo.
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { folderAt, inside } = require('../src/where');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nearhand-pasta ção '));
fs.mkdirSync(path.join(tmp, 'Fotos')); fs.writeFileSync(path.join(tmp, 'nota.txt'), '');
assert.strictEqual(inside(tmp, 'Fotos'), path.join(tmp, 'Fotos'));
for (const n of ['nota.txt', 'não existe', '..', '.', 'a/b', '..\\x', '', null]) assert.strictEqual(inside(tmp, n), tmp);

if (process.argv[2]) {
  folderAt(0, 0, 'mesa', { hwnd: process.argv[2] }).then(async (dir) => {
    const user32 = require('koffi').load('user32.dll');
    const desk = user32.func('__stdcall', 'FindWindowW', 'intptr_t', ['str16', 'void *'])('Progman', null);
    console.log(JSON.stringify([dir, await folderAt(0, 0, 'mesa', { hwnd: String(desk) })]));
  });
} else {
  const script = `$w=[Activator]::CreateInstance([Type]::GetTypeFromCLSID('c08afd90-f2a1-11d1-8455-00a0c91f3880'))
    try { $w.Navigate2($env:PASTA); for ($i=0; $i -lt 40 -and $w.LocationURL -eq ''; $i++) { Start-Sleep -Milliseconds 200 }
    & $env:NODE $env:TESTE $w.HWND } finally { $w.Quit() }`;
  const got = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    env: { ...process.env, PASTA: tmp, NODE: process.execPath, TESTE: __filename }, encoding: 'utf8', windowsHide: true, timeout: 40000,
  });
  const [dir, desk] = JSON.parse(got.trim().split('\n').pop());
  assert.strictEqual(path.basename(dir), path.basename(tmp)); // o caminho pode vir na forma curta ou longa
  assert.strictEqual(desk, 'mesa');
  console.log('ok  acha a pasta aberta no Explorador e a Área de Trabalho');
}
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
