// Helpers for office data writes.
const { pool } = require('../config/db');

// Tables whose rows are written with "SET ?" from request bodies.
const ALLOWED_TABLES = new Set(['teaching_staff', 'basic_information', 'office_details', 'institution_address']);
const columnCache = new Map();

async function columnsOf(table) {
  if (!ALLOWED_TABLES.has(table)) throw new Error(`Unknown table ${table}`);
  if (!columnCache.has(table)) {
    const [rows] = await pool.query(`SHOW COLUMNS FROM \`${table}\``);
    columnCache.set(table, new Set(rows.map(r => r.Field)));
  }
  return columnCache.get(table);
}

// Keep only real columns of the table; never let the caller set the primary key.
async function pickColumns(table, data) {
  const cols = await columnsOf(table);
  const out = {};
  for (const [k, v] of Object.entries(data || {})) {
    if (k !== 'id' && cols.has(k)) out[k] = v;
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

module.exports = { pickColumns, isOfficeLocked, LOCKED_MESSAGE };
