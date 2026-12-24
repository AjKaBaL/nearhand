// Aprovação de PCs novos. O código de acesso leva até a porta; só entra quem tem a chave de um
// PC já aprovado, ou quem digitar a senha de uso único mostrada na tela deste PC.
const crypto = require('node:crypto');

const PIN_MS = 120000;
const BLOCK_MS = 600000;
const TRIES = 3;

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

/* ---------- porteiro, quando este PC é acessado ---------- */
/** list(): PCs aprovados; add(pc): aprova; show(pedido|null): mostra ou fecha a senha na tela. */
function createGate({ list, add, show, now = Date.now }) {
  const allowed = new Map(); // sid -> id do PC autorizado nesta conexão
  let ask = null; // { sid, id, name, pin, left, until }
  let blockedUntil = 0;

  const close = () => { ask = null; show(null); };

  return {
    /** Confere a assinatura e diz o que fazer: trusted, new, bad, busy ou blocked. */
    check({ sid, name, ...proof }) {
      const id = verify(proof);
      if (!id) return 'bad';
      if (list().some((d) => d.id === id)) { allowed.set(sid, id); return 'trusted'; }
      if (now() < blockedUntil) return 'blocked';
      if (ask && now() < ask.until) return 'busy';
      ask = { sid, id, name, left: TRIES, until: now() + PIN_MS, pin: String(crypto.randomInt(1000000)).padStart(6, '0') };
      show({ name, pin: ask.pin });
      return 'new';
    },
    /** ok, wrong ou dead. A comparação leva o mesmo tempo acertando ou errando. */
    enter(sid, typed) {
      if (!ask || ask.sid !== sid || now() > ask.until) return 'dead';
      const t = Buffer.from(String(typed).replace(/\D/g, '').padEnd(6, 'x').slice(0, 7).padEnd(7, ' '));
      if (crypto.timingSafeEqual(t, Buffer.from(ask.pin + ' '))) {
        const { id, name } = ask;
        close();
        allowed.set(sid, id);
        add({ id, name, added: new Date(now()).toISOString() });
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
    /** A conexão acabou: esquece a autorização dela e a senha pendente. */
    forget(sid) { allowed.delete(sid); if (ask?.sid === sid) close(); },
    deviceOf: (sid) => allowed.get(sid) || null,
  };
}

module.exports = { newDevice, signAs, verify, createGate };
