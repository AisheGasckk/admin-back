// Shared helpers for saving student enrollment / examination counts.
// Every "cell" (dept + academic year + degree + year [+ result type] + category + subcategory + gender)
// must be stored as exactly ONE row. These helpers enforce that.

const RESULT_TYPES = ['Student Appeared', 'Student Passed Out', 'Student Above 60%'];
const YEARS = ['I Year', 'II Year', 'III Year'];

class InputError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// Parse a count: must be a whole number >= 0. Empty / null => 0.
function parseCount(v) {
  if (v === '' || v === null || v === undefined) return 0;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) return NaN;
  return n;
}

// Validate a records[] payload. All records of one request must belong to the same
// dept / academic year / degree level / year (and result type for exams).
function normalizeRecords(records, { exam = false } = {}) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new InputError('No records sent');
  }
  const required = ['academic_year', 'dept_id', 'category_id', 'subcategory_id', 'gender_id', 'year', 'degree_level'];
  if (exam) required.push('result_type');

  const out = records.map((r, i) => {
    for (const k of required) {
      if (r[k] === undefined || r[k] === null || r[k] === '') throw new InputError(`Record ${i + 1}: ${k} is missing`);
    }
    const count = parseCount(r.count);
    if (Number.isNaN(count)) throw new InputError(`Record ${i + 1}: count must be a whole number 0 or more (got "${r.count}")`);
    if (!YEARS.includes(r.year)) throw new InputError(`Record ${i + 1}: invalid year "${r.year}"`);
    if (!['UG', 'PG'].includes(r.degree_level)) throw new InputError(`Record ${i + 1}: invalid degree level "${r.degree_level}"`);
    if (exam && !RESULT_TYPES.includes(r.result_type)) throw new InputError(`Record ${i + 1}: invalid result type "${r.result_type}"`);
    return {
      academic_year: String(r.academic_year),
      dept_id: String(r.dept_id),
      category_id: Number(r.category_id),
      subcategory_id: Number(r.subcategory_id),
      gender_id: Number(r.gender_id),
      year: r.year,
      degree_level: r.degree_level,
      result_type: exam ? r.result_type : undefined,
      count,
    };
  });

  const head = out[0];
  const scopeKeys = ['dept_id', 'academic_year', 'degree_level', 'year'].concat(exam ? ['result_type'] : []);
  for (const r of out) {
    for (const k of scopeKeys) {
      if (r[k] !== head[k]) throw new InputError(`All records must have the same ${k}`);
    }
  }
  // the same cell twice in one request would be ambiguous
  const seen = new Set();
  for (const r of out) {
    const key = `${r.category_id}|${r.subcategory_id}|${r.gender_id}`;
    if (seen.has(key)) throw new InputError('The same category/subcategory/gender appears twice in one request');
    seen.add(key);
  }
  return { records: out, scope: head };
}

// Saves for one dept/year run under a named lock (see transaction() in config/db), so double
// clicks or two tabs cannot interleave. When the lock is busy this error is returned.
const lockBusyError = () => new InputError('Another save for this year is in progress. Please try again.', 409);

// Final submission lock (set by the declaration). Year strings in submitted_data vary
// ("I Year, II Year, III Year" / "III Year"), so match on dept + type + degree + academic year.
const FINAL_LOCK_SQL = `SELECT 1 FROM submitted_data
      WHERE dept_id = ? AND type = ? AND degree_level = ? AND academic_year = ? AND locked = 1
      LIMIT 1`;

// Transaction step: the save fails with 423 if Final Submission is locked.
function finalLockStep({ dept_id, academic_year, degree_level }, type) {
  return {
    sql: FINAL_LOCK_SQL,
    params: [dept_id, type, degree_level, academic_year],
    expectEmpty: true,
    onFail: () => new InputError('Final submission is locked for this academic year. Ask the Admin to unlock it.', 423),
  };
}

// Same check outside a transaction (used by the declaration endpoints). `db` = pool.
async function isFinalSubmissionLocked(db, { dept_id, academic_year, degree_level }, type) {
  const [rows] = await db.query(FINAL_LOCK_SQL, [dept_id, type, degree_level, academic_year]);
  return rows.length > 0;
}

function sendError(res, error, fallbackMessage) {
  if (error instanceof InputError) {
    return res.status(error.status).json({ success: false, message: error.message, ...error.extra });
  }
  console.error(fallbackMessage, error);
  return res.status(500).json({ success: false, message: fallbackMessage });
}

module.exports = {
  RESULT_TYPES,
  InputError,
  parseCount,
  normalizeRecords,
  lockBusyError,
  finalLockStep,
  isFinalSubmissionLocked,
  sendError,
};
