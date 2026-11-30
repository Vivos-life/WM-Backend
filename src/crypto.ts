// Encryption at rest (../AGENTS.md, Encryption): AES-256-GCM from Node's crypto. Each account has its own data key, kept in
// users.data_key wrapped by the one master key, which is read from a file (MASTER_KEY_FILE) and never stored in the database.
// Every sealed value is bound to its account and its place (aad), so a value copied to another account or column won't open.
import crypto from 'node:crypto';
import fs from 'node:fs';

// The format byte: a new algorithm takes the next number, and values sealed before still open.
const V = 1;
export type Keys = { master: Buffer; id: Buffer; emailKey: Buffer };

/** The master key: 32 random bytes, base64, alone in the file. */
export function loadKeys(file: string): Keys {
  const master = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
  if (master.length !== 32) throw new Error('MASTER_KEY_FILE must hold 32 random bytes in base64 (see .env.example)');
  return {
    master,
    // Which master key wrapped a data key, so the wrong key file says so instead of failing on every value.
    // ponytail: one master key; rotating means a keyring here, found by this id, and rewrapping each data_key.
    id: crypto.createHash('sha256').update(master).digest().subarray(0, 8),
    emailKey: Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), 'what matters email lookup', 32)),
  };
}

/** [V][12 byte nonce][ciphertext][16 byte tag]. */
export function seal(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = crypto.randomBytes(12),
    c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.of(V), iv, ct, c.getAuthTag()]);
}

/** Throws if the value was changed, or sealed with another key or for another place. */
export function open(key: Buffer, sealed: Buffer, aad: string): Buffer {
  if (sealed[0] !== V) throw new Error('Not a sealed value');
  const d = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(1, 13));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([d.update(sealed.subarray(13, sealed.length - 16)), d.final()]);
}

/** A new account's data key, and how it is stored: [master key id][the key sealed by the master key]. */
export function newDataKey(k: Keys, userId: string) {
  const key = crypto.randomBytes(32);
  return { key, wrapped: Buffer.concat([k.id, seal(k.master, key, 'data key:' + userId)]) };
}

export function unwrapDataKey(k: Keys, wrapped: Buffer, userId: string): Buffer {
  if (!wrapped.subarray(0, 8).equals(k.id)) throw new Error('This account was sealed with a different master key');
  return open(k.master, wrapped.subarray(8), 'data key:' + userId);
}

/** How an account is found by email: an HMAC, so the lookup works while the email itself stays sealed. */
export const emailHash = (k: Keys, email: string) => crypto.createHmac('sha256', k.emailKey).update(email).digest();
