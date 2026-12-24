// Registros guardados só neste PC, com tamanho limitado. Nunca entram aqui: imagem da tela, teclas,
// textos copiados, senhas ou códigos.
const fs = require('node:fs');
const path = require('node:path');

function append(file, line, max) {
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > max) fs.renameSync(file, file + '.antigo');
    fs.appendFileSync(file, line + '\n');
  } catch { /* o registro nunca pode atrapalhar a sessão */ }
}

function createLogs(dir) {
  const access = path.join(dir, 'acessos.log');
  const speed = path.join(dir, 'desempenho.log');
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${d.toTimeString().slice(0, 8)}`;
  return {
    /** kind: session (com duração e motivo) ou denied (com motivo). */
    access: (e) => append(access, JSON.stringify({ at: new Date().toISOString(), ...e }), 500000),
    speed: (line) => append(speed, `${stamp()} ${line}`, 2000000),
    /** Os acessos mais recentes primeiro. */
    recent(n = 100) {
      const out = [];
      for (const f of [access + '.antigo', access]) {
        try { for (const l of fs.readFileSync(f, 'utf8').split('\n')) { try { out.push(JSON.parse(l)); } catch { /* linha cortada */ } } } catch { /* ainda não existe */ }
      }
      return out.slice(-n).reverse();
    },
  };
}
module.exports = { createLogs };
