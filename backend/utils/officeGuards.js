// Helpers for office data writes.
const { pool } = require('../config/db');

// Tables whose rows are written with "SET ?" from request bodies.
const ALLOWED_TABLES = new Set(['teaching_staff', 'basic_information', 'office_details', 'institution_address']);
const columnCache = new Map(); // table -> { cols: Set, at: ms }
const COLUMN_RECHECK_MS = 60 * 1000;
// Set by the database, never by a request: the primary key and the automatic timestamps.
// (Screens that post a whole saved row back would otherwise send the timestamps as ISO text,
// which MySQL refuses.)
const SERVER_COLUMNS = new Set(['id', 'created_at', 'updated_at']);

// Column names of a table. "SHOW COLUMNS" is refused by the Hostinger bridge, so read the
// column list from an empty SELECT instead (works in direct and bridge mode).
// The list is cached; when a request sends a key that is not a known column, the list is
// read again (at most once a minute), so columns added later with ALTER TABLE are picked up
// without restarting the server.
async function columnsOf(table, keys = []) {
  if (!ALLOWED_TABLES.has(table)) throw new Error(`Unknown table ${table}`);
  const hit = columnCache.get(table);
  const unknownKey = hit && keys.some(k => !SERVER_COLUMNS.has(k) && !hit.cols.has(k));
  if (!hit || (unknownKey && Date.now() - hit.at > COLUMN_RECHECK_MS)) {
    const [, fields] = await pool.query(`SELECT * FROM ${table} LIMIT 0`);
    columnCache.set(table, { cols: new Set((fields || []).map(f => f.name)), at: Date.now() });
  }
  return columnCache.get(table).cols;
}

// Keep only real columns of the table; never let the caller set the primary key or timestamps.
async function pickColumns(table, data) {
  const cols = await columnsOf(table, Object.keys(data || {}));
  const out = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (!SERVER_COLUMNS.has(k) && cols.has(k)) out[k] = v;
  }
  return out;
}

// True when the office has done the final submission (locked) for this type + year.
async function isOfficeLocked(type, academicYear) {
  if (!academicYear) return false;
  const [rows] = await pool.query(
    'SELECT is_locked FROM office_submission WHERE academic_year = ? AND type = ? ORDER BY id DESC LIMIT 1',
    [academicYear, type]
  );
  return rows.length > 0 && !!rows[0].is_locked;
}

const LOCKED_MESSAGE = 'This data is locked after final submission. Ask the Nodel officer to unlock it.';

// ---- Basic Information sections: each one is locked by the office and unlocked by the Nodal officer ----
// The lock is a row in office_submission (type below + academic year), the same table the
// "Office Submission Details" page already lists and unlocks.
const SECTIONS = {
  basic: 'Basic Details',
  officers: 'Officers Details',
  address: 'Address',
  residential: 'Residential Facility',
  bank: 'Institution Bank Details',
};

// The academic year the office is working in (same source as /office/teaching-staff/academic-year).
async function currentAcademicYear() {
  const [rows] = await pool.query('SELECT academic_year FROM office_users ORDER BY academic_year DESC LIMIT 1');
  return (rows[0] && rows[0].academic_year) || '';
}

// Transaction step that fails (with err) when the section is locked for that year.
function unlockedCheckStep(type, academicYear, err) {
  return {
    sql: `SELECT id FROM office_submission
           WHERE academic_year = ? AND type = ? AND is_locked = 1
             AND id = (SELECT MAX(id) FROM office_submission WHERE academic_year = ? AND type = ?)`,
    params: [academicYear, type, academicYear, type],
    expectEmpty: true,
    onFail: () => err,
  };
}

const lockedError = () => Object.assign(new Error('OFFICE_LOCKED'), { code: 'OFFICE_LOCKED' });

module.exports = {
  pickColumns, isOfficeLocked, LOCKED_MESSAGE,
  SECTIONS, currentAcademicYear, unlockedCheckStep, lockedError,
};
