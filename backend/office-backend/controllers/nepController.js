// NEP Information: three Yes/No sections per academic year.
//   skill          : Yes -> male / female / transgender counts
//   internship     : Yes -> rows (discipline, credits, counts)
//   apprenticeship : Yes -> rows (discipline, partner industry, counts)
// The office locks the page; only the Nodal officer unlocks it
// (existing PATCH /api/office-user/office-submission/:id/lock).
const { pool, transaction } = require('../../config/db');
const { LOCKED_MESSAGE, currentAcademicYear, unlockedCheckStep, lockedError } = require('../../utils/officeGuards');
const { badRequest, yesNo, oneOf, text, count } = require('../../utils/officeInput');

const LOCK_TYPE = 'NEP Information';
const DB_LOCK = 'office_nep';
const SECTION_NAMES = {
  skill: 'Skills in Collaboration with Industry',
  internship: 'Internship Degree Programme',
  apprenticeship: 'Apprenticeship Embedded Programme',
};
const DISCIPLINE_CODES = [
  'GEN', 'AGR', 'ART', 'AYU', 'BUS', 'EDU', 'ENG', 'FAR', 'HTM', 'LNG', 'ITC',
  'JMC', 'LAW', 'LIB', 'MED', 'NUR', 'PHA', 'REH', 'SAN', 'SCI', 'SPS', 'VOC',
];

function sendError(res, err, what) {
  switch (err.code) {
    case 'OFFICE_LOCKED':
      return res.status(423).json({ success: false, locked: true, message: LOCKED_MESSAGE });
    case 'BAD_INPUT':
      return res.status(400).json({ success: false, message: err.message });
    case 'ER_NO_SUCH_TABLE':
      console.error(`${what}: database not updated (${err.code})`);
      return res.status(500).json({ success: false, message: 'The database is not updated yet. Run the NEP Information SQL update.' });
    case 'BRIDGE_SQL_REFUSED':
      console.error(`${what}: bridge refused SQL (${err.reason})`);
      return res.status(500).json({ success: false, message: 'The Hostinger database bridge does not allow this table yet. Upload the new aishe-bridge/index.php.' });
    default:
      console.error(`${what}:`, err.code || '', err.message);
      return res.status(500).json({ success: false, message: `Failed to ${what}` });
  }
}

async function requireYear() {
  const year = await currentAcademicYear();
  if (!year) throw badRequest('The academic year is not set. Ask the Nodel officer.');
  return year;
}

// Run the writes only while the page is not locked for that year.
const write = (year, steps) => transaction({
  lock: DB_LOCK,
  steps: [unlockedCheckStep(LOCK_TYPE, year, lockedError()), ...steps],
});

const counts = (b, required) => {
  const one = (v, name) => count(v, name, { required }) ?? 0;
  return [one(b.male, 'Male'), one(b.female, 'Female'), one(b.transgender, 'Transgender')];
};

async function readAll(year) {
  const [[answers], [programmes], [locks]] = await Promise.all([
    pool.query('SELECT section, answer, male, female, transgender FROM nep_information WHERE academic_year = ?', [year]),
    pool.query('SELECT id, section, discipline, credits, partner, male, female, transgender FROM nep_programmes WHERE academic_year = ? ORDER BY id', [year]),
    pool.query('SELECT is_locked FROM office_submission WHERE academic_year = ? AND type = ? ORDER BY id DESC LIMIT 1', [year, LOCK_TYPE]),
  ]);
  const sections = {};
  for (const key of Object.keys(SECTION_NAMES)) sections[key] = answers.find(a => a.section === key) || null;
  return { success: true, academic_year: year, locked: !!(locks[0] && locks[0].is_locked), sections, programmes };
}

// The office always gets the current year. Staff (Nodal officer / Principal) also get the
// list of years with NEP data and may ask for one of them: GET /nep?year=2024-2025
exports.getNepInformation = async (req, res) => {
  try {
    const current = await currentAcademicYear();
    if (req.identity.role !== 'staff') return res.json(await readAll(current));

    const [[answered], [added]] = await Promise.all([
      pool.query('SELECT DISTINCT academic_year FROM nep_information'),
      pool.query('SELECT DISTINCT academic_year FROM nep_programmes'),
    ]);
    const years = [...new Set([current, ...[...answered, ...added].map(r => r.academic_year)].filter(Boolean))].sort().reverse();
    const year = years.includes(req.query.year) ? req.query.year : current;
    res.json({ ...(await readAll(year)), years });
  } catch (err) {
    sendError(res, err, 'fetch the NEP information');
  }
};

// POST { section, answer, male?, female?, transgender? }
// Answering "No" removes the rows of that section.
exports.saveAnswer = async (req, res) => {
  try {
    const b = req.body || {};
    const section = String(b.section || '');
    if (!Object.hasOwn(SECTION_NAMES, section)) throw badRequest('Unknown section.');
    const answer = yesNo(b.answer, SECTION_NAMES[section], true);
    const [male, female, transgender] = section === 'skill' && answer ? counts(b, true) : [0, 0, 0];
    if (section === 'skill' && answer && male + female + transgender === 0) {
      throw badRequest('Enter the number of students in the skill courses.');
    }
    const year = await requireYear();
    if (section !== 'skill' && answer) {
      const [rows] = await pool.query('SELECT id FROM nep_programmes WHERE academic_year = ? AND section = ? LIMIT 1', [year, section]);
      if (!rows.length) throw badRequest('Add at least one programme before submitting "Yes".');
    }
    const steps = [{
      sql: `INSERT INTO nep_information (academic_year, section, answer, male, female, transgender) VALUES (?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE answer = VALUES(answer), male = VALUES(male), female = VALUES(female), transgender = VALUES(transgender)`,
      params: [year, section, answer, male, female, transgender],
    }];
    if (!answer) steps.push({ sql: 'DELETE FROM nep_programmes WHERE academic_year = ? AND section = ?', params: [year, section] });
    await write(year, steps);
    res.json(await readAll(year));
  } catch (err) {
    sendError(res, err, 'save the NEP information');
  }
};

// POST (new) or PUT /:id (change) { section, discipline, credits | partner, male, female, transgender }
exports.saveProgramme = async (req, res) => {
  try {
    const b = req.body || {};
    const section = oneOf(b.section, ['INTERNSHIP', 'APPRENTICESHIP'], 'Section', true).toLowerCase();
    const discipline = oneOf(b.discipline, DISCIPLINE_CODES, 'Discipline', true);
    const credits = section === 'internship' ? count(b.credits, 'No of credit offered from Internship') : null;
    const partner = section === 'apprenticeship' ? text(b.partner, 'Name of partner/collaborated industry', 255) : null;
    const [male, female, transgender] = counts(b, false);
    const year = await requireYear();
    const values = [discipline, credits, partner, male, female, transgender];

    if (req.params.id) {
      const [rows] = await pool.query(
        'SELECT id FROM nep_programmes WHERE id = ? AND academic_year = ? AND section = ?',
        [req.params.id, year, section]
      );
      if (!rows.length) throw badRequest('This entry is no longer saved. Reload the page and try again.');
      await write(year, [{
        sql: 'UPDATE nep_programmes SET discipline = ?, credits = ?, partner = ?, male = ?, female = ?, transgender = ? WHERE id = ?',
        params: [...values, rows[0].id],
      }]);
    } else {
      await write(year, [{
        sql: 'INSERT INTO nep_programmes (academic_year, section, discipline, credits, partner, male, female, transgender) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        params: [year, section, ...values],
      }]);
    }
    res.json(await readAll(year));
  } catch (err) {
    sendError(res, err, 'save the programme');
  }
};

// Removing the last row of a section also removes its "Yes", so it must be submitted again.
exports.deleteProgramme = async (req, res) => {
  try {
    const year = await requireYear();
    const [rows] = await pool.query('SELECT id, section FROM nep_programmes WHERE id = ? AND academic_year = ?', [req.params.id, year]);
    if (!rows.length) throw badRequest('This entry is no longer saved. Reload the page and try again.');
    await write(year, [
      { sql: 'DELETE FROM nep_programmes WHERE id = ?', params: [rows[0].id] },
      {
        sql: `DELETE FROM nep_information WHERE academic_year = ? AND section = ? AND answer = 1
                AND NOT EXISTS (SELECT 1 FROM nep_programmes p WHERE p.academic_year = ? AND p.section = ?)`,
        params: [year, rows[0].section, year, rows[0].section],
      },
    ]);
    res.json(await readAll(year));
  } catch (err) {
    sendError(res, err, 'delete the programme');
  }
};

exports.lockNep = async (req, res) => {
  try {
    if (req.identity.role !== 'office') {
      return res.status(403).json({ success: false, message: 'Only the office user can lock this page.' });
    }
    const year = await requireYear();
    const { sections } = await readAll(year);
    const missing = Object.keys(SECTION_NAMES).filter(k => !sections[k]).map(k => SECTION_NAMES[k]);
    if (missing.length) throw badRequest(`Submit these sections first: ${missing.join(', ')}.`);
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
    sendError(res, err, 'lock the NEP information');
  }
};
