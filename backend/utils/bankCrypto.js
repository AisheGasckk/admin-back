// Bank account numbers are never stored as plain text.
//
// - account_enc  : the number encrypted with AES-256-GCM (random IV, tamper-proof tag).
//                  Only this server can read it back, and only for the Nodal officer.
// - account_hash : HMAC-SHA256 of "IFSC|number", used to stop the same account being added twice
//                  without ever comparing plain numbers in the database.
// - account_last4: the last 4 digits, for the masked "XXXX1234" view.
//
// A plain hash alone would not do: a hash cannot be turned back into the number, and the
// Nodal officer must be able to see it.
//
// The key is the BANK_ENC_KEY environment variable: 32 random bytes as 64 hex characters
// (or base64). Make one with:
//   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
// Keep a safe copy: if the key is lost, saved account numbers cannot be read again.
const crypto = require('crypto');

const AAD = Buffer.from('aishe:bank_accounts.account_no');
let cached = null;

function keyError(code, message) {
  return Object.assign(new Error(message), { code });
}

function keys() {
  const raw = String(process.env.BANK_ENC_KEY || '').trim();
  if (cached && cached.raw === raw) return cached;
  if (!raw) throw keyError('BANK_KEY_MISSING', 'BANK_ENC_KEY is not set on the server.');
  const master = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (master.length !== 32) throw keyError('BANK_KEY_INVALID', 'BANK_ENC_KEY must be 32 bytes (64 hex characters).');
  // Two separate keys from the one secret (HMAC-SHA256 with a label; works on every Node version).
  const derive = info => crypto.createHmac('sha256', master).update(info).digest();
  cached = { raw, enc: derive('aishe bank account enc v1'), mac: derive('aishe bank account mac v1') };
  return cached;
}

function encrypt(accountNo) {
  const { enc } = keys();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', enc, iv);
  c.setAAD(AAD);
  const ct = Buffer.concat([c.update(String(accountNo), 'utf8'), c.final()]);
  // "v1.<iv>.<tag>.<ciphertext>", base64 parts ('.' never appears in base64)
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join('.');
}

function decrypt(stored) {
  const { enc } = keys();
  const [v, iv, tag, ct] = String(stored || '').split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw keyError('BANK_DATA_INVALID', 'Stored account number is not readable.');
  const d = crypto.createDecipheriv('aes-256-gcm', enc, Buffer.from(iv, 'base64'));
  d.setAAD(AAD);
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

function accountHash(ifsc, accountNo) {
  return crypto.createHmac('sha256', keys().mac).update(`${ifsc}|${accountNo}`).digest('hex');
}

const mask = last4 => (last4 ? `XXXX${last4}` : '');

module.exports = { keys, encrypt, decrypt, accountHash, mask };
