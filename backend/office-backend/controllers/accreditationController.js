// Accreditation: "Whether Institution accredited" and, if Yes, the Accreditation Details rows.
// Saved per academic year. The office locks the page; only the Nodal officer unlocks it
// (existing PATCH /api/office-user/office-submission/:id/lock).
const { pool, transaction } = require('../../config/db');
const { LOCKED_MESSAGE, currentAcademicYear, unlockedCheckStep, lockedError } = require('../../utils/officeGuards');
const { badRequest, isBlank, yesNo, oneOf, text } = require('../../utils/officeInput');

const LOCK_TYPE = 'Accreditation';
const DB_LOCK = 'office_accreditation';
const MAX_ROWS = 20;
// Dropdown choices. Keep in step with src/office/frontend/accreditation.js.
const BODIES = ['NAAC', 'ICAR', 'OTHER'];
const CYCLES = ['1', '2', '3', '4', '5'];
const STATUSES = ['VALID', 'INVALID'];
const GRADES = ['A++', 'A+', 'A', 'B++', 'B+', 'B', 'C', 'D'];

function sendError(res, err, what) {
  switch (err.code) {
    case 'OFFICE_LOCKED':
      return res.status(423).json({ success: false, locked: true, message: LOCKED_MESSAGE });
    case 'BAD_INPUT':
      return res.status(400).json({ success: false, message: err.message });
    case 'ER_NO_SUCH_TABLE':
      console.error(`${what}: database not updated (${err.code})`);
      return res.status(500).json({ success: false, message: 'The database is not updated yet. Run the Accreditation SQL update.' });
    case 'BRIDGE_SQL_REFUSED':
      console.error(`${what}: bridge refused SQL (${err.reason})`);
      return res.status(500).json({ success: false, message: 'The Hostinger database bridge does not allow this table yet. Upload the new aishe-bridge/index.php.' });
    default:
      console.error(`${what}:`, err.code || '', err.message);
      return res.status(500).json({ success: false, message: `Failed to ${what}` });
  }
}

// A score such as 3.26 (at most 2 decimals).
function score(v, name) {
  if (isBlank(v)) throw badRequest(`${name} is required.`);
  const s = String(v).trim();
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(s)) throw badRequest(`${name} must be a number with at most 2 decimals.`);
  return Number(s);
}

// A real calendar date as YYYY-MM-DD.
function date(v, name) {
  const s = isBlank(v) ? '' : String(v).trim();
  const real = /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
  if (!real) throw badRequest(`${name}: please choose a valid date.`);
  return s;
}

// One request row -> the column values after academic_year.
function parseRow(row, i) {
  const r = row || {};
  const n = `Row ${i + 1}`;
  // Checked in the order of the columns, so the message names the first missing one.
  const body = oneOf(r.body, BODIES, `${n}: Accreditation Body`, true);
  const name = text(r.name, `${n}: Name`, 255);
  const provided = yesNo(r.score_provided, `${n}: Is Score Provided`, true);
  const maxScore = provided ? score(r.max_score, `${n}: Maximum Score`) : null;
  const got = provided ? score(r.score, `${n}: Score`) : null;
  if (provided && maxScore <= 0) throw badRequest(`${n}: Maximum Score must be more than 0.`);
  if (provided && got > maxScore) throw badRequest(`${n}: Score cannot be more than the Maximum Score.`);
  return [
    body,
    name,
    provided,
    maxScore,
    got,
    oneOf(r.cycle, CYCLES, `${n}: Cycle of Accreditation`, true),
    oneOf(r.status, STATUSES, `${n}: Status of Accreditation`, true),
    date(r.valid_until, `${n}: Date of Accreditation Validity`),
    oneOf(r.grade, GRADES, `${n}: Grade`, true),
  ];
}

async function requireYear() {
  const year = await currentAcademicYear();
  if (!year) throw badRequest('The academic year is not set. Ask the Nodel officer.');
  return year;
}

async function readAll(year) {
  const [[status], [rows], [locks]] = await Promise.all([
    pool.query('SELECT accredited FROM accreditation_status WHERE academic_year = ?', [year]),
    // DATE_FORMAT: a DATE read as a JavaScript date can move back one day through time zones.
    pool.query(
      `SELECT id, body, name, score_provided, max_score, score, cycle, status,
              DATE_FORMAT(valid_until, '%Y-%m-%d') AS valid_until, grade
         FROM accreditation_details WHERE academic_year = ? ORDER BY id`,
      [year]
    ),
    pool.query('SELECT is_locked FROM office_submission WHERE academic_year = ? AND type = ? ORDER BY id DESC LIMIT 1', [year, LOCK_TYPE]),
  ]);
  return {
    success: true,
    academic_year: year,
    locked: !!(locks[0] && locks[0].is_locked),
    accredited: status[0] ? Number(status[0].accredited) : null, // null = not saved yet
    rows,
  };
}

// The office always gets the current year. Staff (Nodal officer / Principal) may ask for
// any year: GET /accreditation?year=2024-2025
exports.getAccreditation = async (req, res) => {
  try {
    const asked = req.identity.role === 'staff' && typeof req.query.year === 'string' ? req.query.year.trim() : '';
    res.json(await readAll(asked || await currentAcademicYear()));
  } catch (err) {
    sendError(res, err, 'fetch the accreditation details');
  }
};

// POST { accredited, rows: [...] } - the rows replace what is saved for the year.
exports.saveAccreditation = async (req, res) => {
  try {
    const b = req.body || {};
    const accredited = yesNo(b.accredited, 'Whether Institution accredited', true);
    let rows = [];
    if (accredited) {
      if (!Array.isArray(b.rows) || !b.rows.length) throw badRequest('Add at least one accreditation.');
      if (b.rows.length > MAX_ROWS) throw badRequest(`At most ${MAX_ROWS} rows.`);
      rows = b.rows.map(parseRow);
    }
    const year = await requireYear();
    const steps = [
      unlockedCheckStep(LOCK_TYPE, year, lockedError()),
      {
        sql: `INSERT INTO accreditation_status (academic_year, accredited) VALUES (?, ?)
              ON DUPLICATE KEY UPDATE accredited = VALUES(accredited)`,
        params: [year, accredited],
      },
      { sql: 'DELETE FROM accreditation_details WHERE academic_year = ?', params: [year] },
    ];
    if (rows.length) {
      steps.push({
        sql: 'INSERT INTO accreditation_details (academic_year, body, name, score_provided, max_score, score, cycle, status, valid_until, grade) VALUES ?',
        params: [rows.map(r => [year, ...r])],
      });
    }
    await transaction({ lock: DB_LOCK, steps });
    res.json(await readAll(year));
  } catch (err) {
    sendError(res, err, 'save the accreditation details');
  }
};

exports.lockAccreditation = async (req, res) => {
  try {
    if (req.identity.role !== 'office') {
      return res.status(403).json({ success: false, message: 'Only the office user can lock this page.' });
    }
    const year = await requireYear();
    if ((await readAll(year)).accredited === null) throw badRequest('Save the Accreditation details first.');
    const [users] = await pool.query('SELECT office_id, name FROM office_users WHERE id = ?', [req.identity.id]);
    const u = users[0] || {};
    await transaction({
      lock: DB_LOCK,
      steps: [
        { sql: 'DELETE FROM office_submission WHERE academic_year = ? AND type = ?', params: [year, LOCK_TYPE] },
        {
          sql: 'INSERT INTO office_submission (academic_year, type, status, office_id, name, is_locked, submitted_at) VALUES (?, ?, ?, ?, ?, 1, NOW())',
          params: [year, LOCK_TYPE, 'Completed', u.office_id ?? null, u.name ?? req.identity.username],
        },
      ],
    });
    res.json(await readAll(year));
  } catch (err) {
    sendError(res, err, 'lock the accreditation details');
  }
};
