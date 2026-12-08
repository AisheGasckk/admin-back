// Client for the AISHE DB bridge on Hostinger (hostinger-bridge/public_html/aishe-bridge/index.php).
//
// Render's outgoing IP keeps changing, so a direct MySQL connection to Hostinger gets blocked.
// In DB_MODE=bridge every query is sent over HTTPS to the bridge instead, signed with a shared
// secret (HMAC-SHA256). The bridge runs it on the database locally. It works from ANY Render IP.
//
// The pool object below behaves like mysql2's promise pool (query() returns [rows, fields] or
// [ResultSetHeader]), so the controllers do not need to change.
const crypto = require('crypto');

const ERRNO_CODES = {
  1045: 'ER_ACCESS_DENIED_ERROR', 1054: 'ER_BAD_FIELD_ERROR', 1062: 'ER_DUP_ENTRY', 1064: 'ER_PARSE_ERROR',
  1146: 'ER_NO_SUCH_TABLE', 1205: 'ER_LOCK_WAIT_TIMEOUT', 1213: 'ER_LOCK_DEADLOCK', 1264: 'ER_WARN_DATA_OUT_OF_RANGE',
  1364: 'ER_NO_DEFAULT_FOR_FIELD', 1406: 'ER_DATA_TOO_LONG', 1451: 'ER_ROW_IS_REFERENCED_2', 1452: 'ER_NO_REFERENCED_ROW_2',
};
const DATE_TYPES = new Set(['DATETIME', 'TIMESTAMP', 'DATE']);

function bridgeError(code, extra = {}) {
  const e = new Error(`Database error (${code})`);
  e.code = code;
  Object.assign(e, extra);
  return e;
}

// ---- placeholder expansion (what mysql2 does client-side, PDO does not) ----
const pad = (n, w = 2) => String(n).padStart(w, '0');
function formatDate(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}
function scalar(v) {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return isNaN(v) ? null : formatDate(v);
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean' || typeof v === 'string') return v;
  if (Buffer.isBuffer(v)) throw bridgeError('BRIDGE_BINARY_NOT_SUPPORTED');
  return JSON.stringify(v);
}
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !Buffer.isBuffer(v);

// Turns `?` placeholders with arrays / objects into plain `?` lists, like mysql2 does:
//   IN (?)   with [1,2,3]        -> IN (?, ?, ?)
//   VALUES ? with [[1,2],[3,4]]  -> VALUES (?, ?), (?, ?)
//   SET ?    with {a:1, b:2}     -> SET `a` = ?, `b` = ?
function expandPlaceholders(sql, params = []) {
  const values = Array.isArray(params) ? params : [params];
  let out = '', idx = 0, quote = null;
  const flat = [];
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && quote !== '`') { out += sql[++i] || ''; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; out += ch; continue; }
    if (ch !== '?') { out += ch; continue; }
    if (sql[i + 1] === '?') throw bridgeError('BRIDGE_IDENTIFIER_PLACEHOLDER_NOT_SUPPORTED');
    if (idx >= values.length) throw bridgeError('BRIDGE_MISSING_PARAMETER');
    const v = values[idx++];
    if (Array.isArray(v)) {
      if (v.length === 0) { out += 'NULL'; continue; }
      if (v.every(Array.isArray)) {
        out += v.map(row => '(' + row.map(x => { flat.push(scalar(x)); return '?'; }).join(', ') + ')').join(', ');
      } else {
        out += v.map(x => { flat.push(scalar(x)); return '?'; }).join(', ');
      }
    } else if (isPlainObject(v)) {
      const keys = Object.keys(v);
      if (!keys.length) throw bridgeError('BRIDGE_EMPTY_OBJECT');
      out += keys.map(k => {
        if (!/^[A-Za-z0-9_]+$/.test(k)) throw bridgeError('BRIDGE_BAD_COLUMN_NAME');
        flat.push(scalar(v[k]));
        return '`' + k + '` = ?';
      }).join(', ');
    } else {
      flat.push(scalar(v));
      out += '?';
    }
  }
  return { sql: out, params: flat };
}

// ---- result conversion (match mysql2 shapes) ----
function parseLocalDate(s) {
  if (s === null || s === undefined) return null;
  if (typeof s !== 'string') return s;
  if (/^0000-00-00/.test(s)) return null; // MySQL "zero date"
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?)?$/.exec(s);
  if (!m) return s;
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), Math.floor(+((m[7] || '0') + '000').slice(0, 3)));
}
function toMysql2Result(res) {
  if (res.rows === null || res.rows === undefined) {
    const header = { fieldCount: 0, affectedRows: res.affectedRows || 0, insertId: res.insertId || 0, info: '', serverStatus: 2, warningStatus: 0, changedRows: res.affectedRows || 0 };
    return [header, undefined];
  }
  const cols = res.columns || [];
  const dateCols = cols.filter(c => c && DATE_TYPES.has(String(c.type || '').toUpperCase())).map(c => c.name);
  if (dateCols.length) {
    for (const row of res.rows) for (const c of dateCols) if (c in row) row[c] = parseLocalDate(row[c]);
  }
  return [res.rows, cols.map(c => ({ name: c.name, type: c.type }))];
}

function createBridgePool({ url, secret, timeoutMs = 20000 }) {
  if (!url) throw new Error('DB_MODE=bridge needs BRIDGE_URL');
  if (!secret || secret.length < 32) throw new Error('DB_MODE=bridge needs BRIDGE_SECRET (at least 32 characters)');
  if (!/^https:\/\//i.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(url)) {
    throw new Error('BRIDGE_URL must use https:// (http is allowed only for localhost testing)');
  }

  // Every bridge request opens its own MySQL connection on Hostinger, and shared hosting
  // only allows a few at once. A dashboard fires ~10 API calls together, so without a limit
  // the extra connections are refused (DB_CONNECT_FAILED). Keep at most MAX_ACTIVE requests
  // in flight; the rest wait in a queue.
  const MAX_ACTIVE = Math.max(1, parseInt(process.env.BRIDGE_MAX_CONCURRENCY, 10) || 4);
  let active = 0;
  const waiting = [];
  const acquire = () => (active < MAX_ACTIVE ? (active++, Promise.resolve()) : new Promise(r => waiting.push(r)));
  const release = () => { const next = waiting.shift(); if (next) next(); else active--; };

  // A refused connection means no SQL ran, so retrying is safe even for writes.
  const CONNECT_RETRY_DELAYS = [300, 800, 1500];

  async function call(payload, opts = {}) {
    for (let attempt = 0; ; attempt++) {
      await acquire();
      let data;
      try { data = await callOnce(payload, opts); } finally { release(); }
      if (data && data.ok === false && data.code === 'DB_CONNECT_FAILED' && attempt < CONNECT_RETRY_DELAYS.length) {
        await new Promise(r => setTimeout(r, CONNECT_RETRY_DELAYS[attempt]));
        continue;
      }
      return data;
    }
  }

  async function callOnce(payload, { retries = 0 } = {}) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
    for (let attempt = 0; ; attempt++) {
      const time = Math.floor(Date.now() / 1000);
      const signature = crypto.createHmac('sha256', secret).update(`${time}.${body}`).digest('hex');
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      let res, text;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain', 'X-Bridge-Time': String(time), 'X-Bridge-Signature': signature },
          body,
          signal: ctrl.signal,
        });
        text = await res.text();
      } catch (e) {
        clearTimeout(timer);
        if (attempt < retries) { await new Promise(r => setTimeout(r, 1000)); continue; }
        throw bridgeError(e.name === 'AbortError' ? 'ETIMEDOUT' : 'BRIDGE_UNREACHABLE', { cause: e });
      }
      clearTimeout(timer);
      let data;
      try { data = JSON.parse(text); } catch {
        // e.g. a firewall / maintenance page instead of the bridge's JSON
        if (attempt < retries) { await new Promise(r => setTimeout(r, 1000)); continue; }
        throw bridgeError('BRIDGE_BAD_RESPONSE', { httpStatus: res.status });
      }
      return data;
    }
  }

  function raise(data) {
    if (data.code === 'DB_ERROR') {
      throw bridgeError(ERRNO_CODES[data.errno] || 'ER_UNKNOWN', { errno: data.errno, sqlState: data.sqlState });
    }
    throw bridgeError(`BRIDGE_${data.code || 'ERROR'}`, { reason: data.reason });
  }

  async function query(sql, params) {
    const q = expandPlaceholders(String(sql), params);
    const isRead = /^\s*SELECT\b/i.test(q.sql);
    const data = await call({ op: 'query', sql: q.sql, params: q.params }, { retries: isRead ? 1 : 0 });
    if (!data.ok) raise(data);
    return toMysql2Result(data);
  }

  async function transaction({ lock, steps, onLockBusy }) {
    const wire = steps.map(s => {
      const q = expandPlaceholders(String(s.sql), s.params || []);
      return { sql: q.sql, params: q.params, expectEmpty: !!s.expectEmpty };
    });
    const data = await call({ op: 'transaction', lock: lock || null, steps: wire });
    if (data.ok) return data.results.map(r => toMysql2Result(r)[0]);
    if (data.code === 'CHECK_FAILED') {
      const step = steps[data.step] || {};
      throw step.onFail ? step.onFail(data.rows || []) : bridgeError('CHECK_FAILED', { rows: data.rows });
    }
    if (data.code === 'LOCK_BUSY') throw onLockBusy ? onLockBusy() : bridgeError('LOCK_BUSY');
    raise(data);
  }

  // PDF files kept in the "pdf" folder on Hostinger: op = file_put | file_get | file_delete.
  async function file(op, name, data) {
    const out = await call({ op, name, data }, { retries: op === 'file_get' ? 1 : 0 });
    if (!out.ok) throw bridgeError(`BRIDGE_${out.code || 'ERROR'}`);
    return out;
  }

  const pool = {
    query,
    execute: query,
    getConnection() {
      throw new Error('getConnection() is not available in DB_MODE=bridge. Use transaction() from config/db.');
    },
  };
  return { pool, transaction, file, ping: () => call({ op: 'ping' }, { retries: 1 }) };
}

module.exports = { createBridgePool, expandPlaceholders, toMysql2Result };
