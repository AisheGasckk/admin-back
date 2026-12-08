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

function normalizeBasic(body) {
  const b = { ...(body || {}) };
  if ('gender_only' in b) {
    // 8. G = girls only, B = boys only, N = no. The old Yes/No column follows it.
    b.gender_only = oneOf(b.gender_only, ['G', 'B', 'N'], 'gender_only');
    b.exclusive_group = b.gender_only === null ? null : (b.gender_only === 'N' ? 0 : 1);
  } else if ('exclusive_group' in b && ['0', 'false', 'no'].includes(String(b.exclusive_group).trim().toLowerCase())) {
    b.gender_only = 'N'; // older screen sent only Yes/No: "No" is still known exactly
  }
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
    const data = await pickColumns(table, normalize ? normalize(body) : body);
    if (!Object.keys(data).length) throw badRequest('Nothing to save.');
    const [year, [rows]] = await Promise.all([currentAcademicYear(), pool.query(`SELECT id FROM ${table} LIMIT 1`)]);
    const steps = [];
    if (year) steps.push(unlockedCheckStep(SECTIONS[section], year, lockedError()));
    steps.push(rows.length
      ? { sql: `UPDATE ${table} SET ? WHERE id = ?`, params: [data, rows[0].id] }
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
exports._test = { normalizeBasic, normalizeOfficers };
