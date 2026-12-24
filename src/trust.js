// Quem pode entrar neste PC. O código de acesso só leva até a porta; depois dele é preciso ser um PC
// aprovado (chave própria) e, se o código do celular estiver ligado, digitar também o número da vez.
const crypto = require('node:crypto');

const PIN_MS = 120000;
const BLOCK_MS = 600000;
const CODE_BLOCK_MS = 300000;
const GRACE_MS = 120000;
const TRIES = 3;
const CODE_TRIES = 5;

/* ---------- identidade deste PC, quando ele acessa outro ---------- */
function newDevice() {
  return crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64');
}
function signAs(device, text) {
  const key = crypto.createPrivateKey({ key: Buffer.from(device, 'base64'), type: 'pkcs8', format: 'der' });
  return {
    pub: crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64'),
    sig: crypto.sign(null, Buffer.from(text), key).toString('base64'),
  };
}
function verify({ pub, sig, text }) {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(String(pub), 'base64'), type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ed25519') return null;
    if (!crypto.verify(null, Buffer.from(String(text)), key, Buffer.from(String(sig), 'base64'))) return null;
    return crypto.createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  } catch { return null; }
}

/* ---------- código do celular (TOTP, RFC 6238) e códigos de reserva ---------- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const newSecret = () => Array.from(crypto.randomBytes(32), (b) => B32[b & 31]).join('');
function unbase32(s) {
  let bits = 0; let acc = 0; const out = [];
  for (const c of s) {
    acc = ((acc << 5) | B32.indexOf(c)) & 0xffff; bits += 5;
    if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); }
  }
  return Buffer.from(out);
}
function totp(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
const spare = (s) => crypto.createHash('sha256').update('nearhand/reserva|' + s).digest('hex');
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Oito códigos de reserva. O PC guarda só o resumo deles: os códigos aparecem uma vez. */
function newBackup() {
  const codes = Array.from({ length: 8 }, () => Array.from(crypto.randomBytes(10), (b) => ALPHABET[b & 31]).join(''));
  return { codes, hashes: codes.map(spare) };
}
/** Confere e gasta: cada número e cada código de reserva valem uma vez. Altera `t`. */
function useCode(t, typed, now = Date.now()) {
  const s = String(typed).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^\d{6}$/.test(s)) {
    const step = Math.floor(now / 30000);
    for (const k of [step, step - 1, step + 1]) {
      if (k > (t.last || 0) && same(totp(t.secret, k), s)) { t.last = k; return true; }
    }
    return false;
  }
  if (s.length !== 10) return false;
  const i = (t.backup || []).indexOf(spare(s));
  if (i < 0) return false;
  t.backup.splice(i, 1);
  return true;
}

/* ---------- porteiro, quando este PC é acessado ---------- */
/**
 * list(): PCs aprovados; add(pc): aprova; show(pedido|null): mostra ou fecha a senha na tela.
 * current(): PC conectado agora, que pode voltar antes de a queda ser percebida.
 * code(): função que confere o código do celular, ou null se ele estiver desligado.
 */
function createGate({ list, add, show, code = () => null, current = () => null, now = Date.now }) {
  const allowed = new Map(); // sid -> id do PC autorizado nesta conexão
  const codes = new Map(); // sid -> { id, name, fresh } esperando o código do celular
  let ask = null; // { sid, id, name, pin, left, until }
  let blockedUntil = 0;
  let grace = { id: null, until: 0 }; // queda de rede: o mesmo PC volta sem digitar de novo
  // PCs aprovados e novos têm contas separadas: um estranho errando não tranca quem já é de casa.
  const wrong = { known: { n: 0, until: 0 }, fresh: { n: 0, until: 0 } };

  const close = () => { ask = null; show(null); };
  const approve = (id, name) => add({ id, name, added: new Date(now()).toISOString() });

  return {
    /** trusted, new (senha na tela), code (código do celular), bad, busy ou blocked. */
    check({ sid, name, ...proof }) {
      const id = verify(proof);
      if (!id) return 'bad';
      const known = list().some((d) => d.id === id);
      if (code()) {
        if (known && (current() === id || (grace.id === id && now() < grace.until))) { allowed.set(sid, id); return 'trusted'; }
        if (now() < wrong[known ? 'known' : 'fresh'].until) return 'blocked';
        codes.set(sid, { id, name, known });
        return 'code';
      }
      if (known) { allowed.set(sid, id); return 'trusted'; }
      if (now() < blockedUntil) return 'blocked';
      if (ask && now() < ask.until) return 'busy';
      ask = { sid, id, name, left: TRIES, until: now() + PIN_MS, pin: String(crypto.randomInt(1000000)).padStart(6, '0') };
      show({ name, pin: ask.pin });
      return 'new';
    },
    /** ok, wrong ou dead. A comparação leva o mesmo tempo acertando ou errando. */
    enter(sid, typed) {
      const c = codes.get(sid);
      if (c) {
        const w = wrong[c.known ? 'known' : 'fresh'];
        const test = code();
        if (!test || now() < w.until) { codes.delete(sid); return 'dead'; }
        if (test(typed)) {
          codes.delete(sid);
          w.n = 0;
          allowed.set(sid, c.id);
          if (!list().some((d) => d.id === c.id)) approve(c.id, c.name);
          return 'ok';
        }
        if (++w.n < CODE_TRIES) return 'wrong';
        w.n = 0; w.until = now() + CODE_BLOCK_MS;
        codes.delete(sid);
        return 'dead';
      }
      if (!ask || ask.sid !== sid || now() > ask.until) return 'dead';
      const t = Buffer.from(String(typed).replace(/\D/g, '').padEnd(6, 'x').slice(0, 7).padEnd(7, ' '));
      if (crypto.timingSafeEqual(t, Buffer.from(ask.pin + ' '))) {
        const { id, name } = ask;
        close();
        allowed.set(sid, id);
        approve(id, name);
        return 'ok';
      }
      if (--ask.left > 0) return 'wrong';
      blockedUntil = now() + BLOCK_MS;
      close();
      return 'dead';
    },
    refuse() {
      const sid = ask?.sid;
      if (ask) { blockedUntil = now() + 60000; close(); }
      return sid;
    },
    /** A sessão deste PC caiu sem ninguém encerrar. */
    dropped(id) { grace = { id, until: now() + GRACE_MS }; },
    ended() { grace = { id: null, until: 0 }; },
    /** A conexão acabou: esquece a autorização dela e o que estava pendente. */
    forget(sid) { allowed.delete(sid); codes.delete(sid); if (ask?.sid === sid) close(); },
    deviceOf: (sid) => allowed.get(sid) || null,
  };
}

module.exports = { newDevice, signAs, verify, createGate, newSecret, totp, newBackup, useCode };
