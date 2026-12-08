// Scholarships and Fellowships: two tabs with the same table of student numbers, saved per
// academic year. Each tab is saved and locked on its own; the office locks it and only the
// Nodal officer unlocks it (existing PATCH /api/office-user/office-submission/:id/lock).
const { pool, transaction } = require('../../config/db');
const { LOCKED_MESSAGE, currentAcademicYear, unlockedCheckStep, lockedError } = require('../../utils/officeGuards');
const { badRequest, yesNo, count } = require('../../utils/officeInput');

// URL part -> name of its row in office_submission.
const LOCK_TYPES = { scholarship: 'Scholarships', fellowship: 'Fellowships' };
const DB_LOCK = 'office_scholarship';
// Lines and columns of the table. Keep in step with src/office/frontend/scholarship.js.
const GROUPS = { TOTAL: 'Total', PWBD: 'PwBD', MUSLIM: 'Muslim Minority', OTHER: 'Other Minority' };
const CATEGORIES = { GEN: 'General Including EWS', EWS: 'EWS', SC: 'SC', ST: 'ST', OBC: 'OBC' };
const GENDERS = { male: 'Male', female: 'Female', transgender: 'Trans' };

function sendError(res, err, what) {
  switch (err.code) {
    case 'OFFICE_LOCKED':
      return res.status(423).json({ success: false, locked: true, message: LOCKED_MESSAGE });
    case 'BAD_INPUT':
      return res.status(400).json({ success: false, message: err.message });
    case 'ER_NO_SUCH_TABLE':
      console.error(`${what}: database not updated (${err.code})`);
      return res.status(500).json({ success: false, message: 'The database is not updated yet. Run the Scholarship SQL update.' });
    case 'BRIDGE_SQL_REFUSED':
      console.error(`${what}: bridge refused SQL (${err.reason})`);
      return res.status(500).json({ success: false, message: 'The Hostinger database bridge does not allow this table yet. Upload the new aishe-bridge/index.php.' });
    default:
      console.error(`${what}:`, err.code || '', err.message);
      return res.status(500).json({ success: false, message: `Failed to ${what}` });
  }
}

function typeOf(req) {
  const type = String(req.params.type || '');
  if (!Object.prototype.hasOwnProperty.call(LOCK_TYPES, type)) throw badRequest('Unknown tab.');
  return type;
}

// Request body -> { GROUP: { CATEGORY: { male, female, transgender } } }, all numbers checked.
function parseCounts(body) {
  const counts = {};
  for (const [g, groupName] of Object.entries(GROUPS)) {
    counts[g] = {};
    for (const [c, categoryName] of Object.entries(CATEGORIES)) {
      counts[g][c] = {};
      for (const [s, genderName] of Object.entries(GENDERS)) {
        counts[g][c][s] = count(body?.[g]?.[c]?.[s], `${groupName}, ${categoryName}, ${genderName}`);
      }
    }
  }
  // EWS is part of General; PwBD and the minorities are part of the Total line.
  for (const [g, groupName] of Object.entries(GROUPS)) {
    for (const [s, genderName] of Object.entries(GENDERS)) {
      if (counts[g].EWS[s] > counts[g].GEN[s]) {
        throw badRequest(`${groupName}, ${genderName}: EWS cannot be more than General Including EWS.`);
      }
      for (const [c, categoryName] of Object.entries(CATEGORIES)) {
        if (counts[g][c][s] > counts.TOTAL[c][s]) {
          throw badRequest(`${groupName}, ${categoryName}, ${genderName}: cannot be more than the Total line (${counts.TOTAL[c][s]}).`);
        }
      }
    }
  }
  return counts;
}

async function requireYear() {
  const year = await currentAcademicYear();
  if (!year) throw badRequest('The academic year is not set. Ask the Nodel officer.');
  return year;
}

async function read(type, year) {
  const [[status], [rows], [locks]] = await Promise.all([
    pool.query('SELECT maintained FROM scholarship_status WHERE academic_year = ? AND type = ?', [year, type]),
    pool.query('SELECT student_group, category, male, female, transgender FROM scholarship_counts WHERE academic_year = ? AND type = ?', [year, type]),
    pool.query('SELECT is_locked FROM office_submission WHERE academic_year = ? AND type = ? ORDER BY id DESC LIMIT 1', [year, LOCK_TYPES[type]]),
  ]);
  const counts = {};
  for (const r of rows) {
    counts[r.student_group] = counts[r.student_group] || {};
    counts[r.student_group][r.category] = { male: r.male, female: r.female, transgender: r.transgender };
  }
  return {
    success: true,
    academic_year: year,
    locked: !!(locks[0] && locks[0].is_locked),
    maintained: status[0] ? Number(status[0].maintained) : null, // null = not saved yet
    counts,
  };
}

// The office always gets the current year. Staff (Nodal officer / Principal) may ask for
// any year: GET /scholarship/fellowship?year=2024-2025
exports.get = async (req, res) => {
  try {
    const type = typeOf(req);
    const asked = req.identity.role === 'staff' && typeof req.query.year === 'string' ? req.query.year.trim() : '';
    res.json(await read(type, asked || await currentAcademicYear()));
  } catch (err) {
    sendError(res, err, 'fetch the scholarship details');
  }
};

// POST { maintained, counts } - replaces what is saved for the tab and year.
exports.save = async (req, res) => {
  try {
    const type = typeOf(req);
    const b = req.body || {};
    const maintained = yesNo(b.maintained, 'Whether Institution maintains this data', true);
    const counts = maintained ? parseCounts(b.counts) : null;
    const year = await requireYear();
    const steps = [
      unlockedCheckStep(LOCK_TYPES[type], year, lockedError()),
      {
        sql: `INSERT INTO scholarship_status (academic_year, type, maintained) VALUES (?, ?, ?)
              ON DUPLICATE KEY UPDATE maintained = VALUES(maintained)`,
        params: [year, type, maintained],
      },
      { sql: 'DELETE FROM scholarship_counts WHERE academic_year = ? AND type = ?', params: [year, type] },
    ];
    if (counts) {
      const rows = Object.keys(GROUPS).flatMap(g => Object.keys(CATEGORIES).map(c =>
        [year, type, g, c, counts[g][c].male, counts[g][c].female, counts[g][c].transgender]));
      steps.push({
        sql: 'INSERT INTO scholarship_counts (academic_year, type, student_group, category, male, female, transgender) VALUES ?',
        params: [rows],
      });
    }
    await transaction({ lock: DB_LOCK, steps });
    res.json(await read(type, year));
  } catch (err) {
    sendError(res, err, 'save the scholarship details');
  }
};

exports.lock = async (req, res) => {
  try {
    if (req.identity.role !== 'office') {
      return res.status(403).json({ success: false, message: 'Only the office user can lock this page.' });
    }
    const type = typeOf(req);
    const year = await requireYear();
    if ((await read(type, year)).maintained === null) throw badRequest('Save this tab first.');
    const [users] = await pool.query('SELECT office_id, name FROM office_users WHERE id = ?', [req.identity.id]);
    const u = users[0] || {};
    await transaction({
      lock: DB_LOCK,
      steps: [
        { sql: 'DELETE FROM office_submission WHERE academic_year = ? AND type = ?', params: [year, LOCK_TYPES[type]] },
        {
          sql: 'INSERT INTO office_submission (academic_year, type, status, office_id, name, is_locked, submitted_at) VALUES (?, ?, ?, ?, ?, 1, NOW())',
          params: [year, LOCK_TYPES[type], 'Completed', u.office_id ?? null, u.name ?? req.identity.username],
        },
      ],
    });
    res.json(await read(type, year));
  } catch (err) {
    sendError(res, err, 'lock the scholarship details');
  }
};
