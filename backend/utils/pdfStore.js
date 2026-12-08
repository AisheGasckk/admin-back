// Where uploaded PDFs live.
//   bridge mode (Render): the "pdf" folder on Hostinger, through the signed bridge
//                         (Render's own disk is wiped on every deploy).
//   direct mode (local) : PDF_DIR, or backend/pdf-store.
const fs = require('fs/promises');
const path = require('path');
const { bridgeFile } = require('../config/db');

const NAME_RE = /^[a-z0-9-]{1,100}\.pdf$/;
const localDir = () => process.env.PDF_DIR || path.join(__dirname, '../pdf-store');
const check = name => { if (!NAME_RE.test(name)) throw Object.assign(new Error('Bad file name'), { code: 'BAD_FILE_NAME' }); return name; };
const notFound = () => Object.assign(new Error('File not found'), { code: 'FILE_NOT_FOUND' });

async function save(name, buffer) {
  check(name);
  if (bridgeFile) return void await bridgeFile('file_put', name, buffer.toString('base64'));
  await fs.mkdir(localDir(), { recursive: true });
  await fs.writeFile(path.join(localDir(), name), buffer);
}

async function read(name) {
  check(name);
  if (bridgeFile) {
    try { return Buffer.from((await bridgeFile('file_get', name)).data, 'base64'); }
    catch (e) { throw e.code === 'BRIDGE_FILE_NOT_FOUND' ? notFound() : e; }
  }
  try { return await fs.readFile(path.join(localDir(), name)); }
  catch (e) { throw e.code === 'ENOENT' ? notFound() : e; }
}

// Best effort: a leftover file is harmless, so a failure here never fails the request.
async function remove(name) {
  try {
    check(name);
    if (bridgeFile) await bridgeFile('file_delete', name);
    else await fs.unlink(path.join(localDir(), name));
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn('Could not delete old PDF:', e.code || e.message);
  }
}

module.exports = { save, read, remove };
