const { pool, transaction } = require('../../config/db');
const {
  pickColumns, LOCKED_MESSAGE, SECTIONS, currentAcademicYear, unlockedCheckStep, lockedError,
} = require('../../utils/officeGuards');
const { badRequest, yesNo, oneOf } = require('../../utils/officeInput');

// Discipline codes for question 15 (stored as a comma list in basic_information.disciplines).
const DISCIPLINE_CODES = [
  'GEN', 'AGR', 'ART', 'AYU', 'BUS', 'EDU', 'ENG', 'FAR', 'HTM', 'LNG', 'ITC',
  'JMC', 'LAW', 'LIB', 'MED', 'NUR', 'PHA', 'REH', 'SAN', 'SCI', 'SPS', 'VOC',
];

// 8. Exclusively for one gender: G = girls only, B = boys only, N = no.
const GENDER_ONLY = ['G', 'B', 'N'];

// A value that is already in the database, read leniently (never refused).
const savedFlag = v => { try { return yesNo(v, 'saved value'); } catch (e) { return null; } };
const savedCode = (v, allowed) => {
  const s = v === null || v === undefined ? '' : String(v).trim().toUpperCase();
  return allowed.includes(s) ? s : null;
};

// Question 8 is stored twice: gender_only (G/B/N, new screen) and exclusive_group (1/0, the
// old screen and the PDF). Keep the two in step.
// The old screen posts the whole saved row back, including a gender_only it cannot show or
// change, so the answer the user actually changed decides:
//   - gender_only changed (new screen), or the Yes/No did not change: gender_only decides.
//   - only the Yes/No changed (old screen): it decides. "No" is N; "Yes" keeps a saved G/B,
//     otherwise the gender is left blank for the new screen to ask.
// A blank gender_only never clears a saved Yes/No.
function syncGender(b, saved) {
  const hasG = 'gender_only' in b;
  const hasE = 'exclusive_group' in b;
  if (!hasG && !hasE) return;
  const s = saved || {};
  const savedG = savedCode(s.gender_only, GENDER_ONLY);
  const savedE = savedFlag(s.exclusive_group);
  const g = hasG ? oneOf(b.gender_only, GENDER_ONLY, 'gender_only') : null;
  const e = hasE ? yesNo(b.exclusive_group, '8. Exclusively meant for one gender') : null;
  if (hasG) b.gender_only = g;
  if (hasE) b.exclusive_group = e;

  const onlyYesNoChanged = hasE && e !== savedE && !(hasG && g !== savedG);
  if (hasG && !onlyYesNoChanged) {
    if (g !== null) b.exclusive_group = g === 'N' ? 0 : 1;
    else if (e === 0) b.gender_only = 'N'; // "No" is known exactly
    return;
  }
  if (e === 0) b.gender_only = 'N';
  else if (e === 1) b.gender_only = savedG === 'G' || savedG === 'B' ? savedG : null;
  else b.gender_only = null;
}

// saved = the row as it is in the database now (null when there is none yet)
function normalizeBasic(body, saved) {
  const b = { ...(body || {}) };
  syncGender(b, saved);
  if ('disciplines' in b) {
    const list = Array.isArray(b.disciplines) ? b.disciplines : String(b.disciplines || '').split(',');
    const codes = new Set(list.map(s => String(s).trim().toUpperCase()).filter(Boolean));
    const unknown = [...codes].filter(c => !DISCIPLINE_CODES.includes(c));
    if (unknown.length) throw badRequest(`Unknown discipline code: ${unknown.join(', ')}`);
    b.disciplines = codes.size ? DISCIPLINE_CODES.filter(c => codes.has(c)).join(',') : null;
  }
  for (const k of ['divyang_only', 'transgender_enrolled']) {
    if (k in b) b[k] = yesNo(b[k], k);
  }
  return b;
}

function normalizeOfficers(body) {
  const b = { ...(body || {}) };
  for (const k of ['head_gender', 'nodal_gender']) {
    if (k in b) b[k] = oneOf(b[k], ['M', 'F'], k);
  }
  return b;
}

async function readSingle(table, res, what) {
  try {
    const [rows] = await pool.query(`SELECT * FROM ${table} LIMIT 1`);
    return res.status(200).json({ success: true, data: rows && rows.length ? rows[0] : {} });
  } catch (err) {
    console.error(`Error fetching ${what}:`, err.message);
    return res.status(500).json({ success: false, message: `Failed to fetch ${what}` });
  }
}

// Update the single row of the table (or create it), refused while the section is locked.
async function saveSingle({ table, section, body, normalize, res, what }) {
  try {
    const [year, [rows]] = await Promise.all([currentAcademicYear(), pool.query(`SELECT * FROM ${table} LIMIT 1`)]);
    const saved = rows[0] || null;
    const input = normalize ? normalize(body, saved) : { ...(body || {}) };
    // No screen edits a date/time column of these tables (created_at, updated_at ...), but the
    // old screen sends the saved row back with them as ISO text, which MySQL refuses.
    if (saved) for (const k of Object.keys(input)) if (saved[k] instanceof Date) delete input[k];
    const data = await pickColumns(table, input);
    if (!Object.keys(data).length) throw badRequest('Nothing to save.');
    const steps = [];
    if (year) steps.push(unlockedCheckStep(SECTIONS[section], year, lockedError()));
    steps.push(saved
      ? { sql: `UPDATE ${table} SET ? WHERE id = ?`, params: [data, saved.id] }
      : { sql: `INSERT INTO ${table} SET ?`, params: [data] });
    await transaction({ steps });
    return res.json({ success: true });
  } catch (err) {
    if (err.code === 'OFFICE_LOCKED') return res.status(423).json({ success: false, locked: true, message: LOCKED_MESSAGE });
    if (err.code === 'BAD_INPUT') return res.status(400).json({ success: false, message: err.message });
    console.error(`Error saving ${what}:`, err.code || '', err.message);
    return res.status(500).json({ success: false, message: `Failed to save ${what}` });
  }
}

// GET / SAVE basic information (Basic Details tab)
exports.getBasicInformation = (req, res) => readSingle('basic_information', res, 'basic information');
exports.saveBasicInformation = (req, res) => saveSingle({
  table: 'basic_information', section: 'basic', body: req.body, normalize: normalizeBasic, res, what: 'basic information',
});

// GET / SAVE office details (Officers Details tab: Institute Head + Nodal Officer)
exports.getOfficeDetails = (req, res) => readSingle('office_details', res, 'office details');
exports.saveOfficeDetails = (req, res) => saveSingle({
  table: 'office_details', section: 'officers', body: req.body, normalize: normalizeOfficers, res, what: 'office details',
});

// GET / SAVE institution address (Address tab)
exports.getInstitutionAddress = (req, res) => readSingle('institution_address', res, 'institution address');
exports.saveInstitutionAddress = (req, res) => saveSingle({
  table: 'institution_address', section: 'address', body: req.body, res, what: 'institution address',
});

exports.DISCIPLINE_CODES = DISCIPLINE_CODES;
exports._test = { normalizeBasic, normalizeOfficers, syncGender };
