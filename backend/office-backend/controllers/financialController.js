// Financial Information: Income and Expenditure tabs, one row per financial year in
// financial_information. Each tab is saved and locked on its own and writes only its own
// columns. Locks are rows in office_submission, unlocked by the Nodal officer with the
// existing PATCH /api/office-user/office-submission/:id/lock.
const { pool, transaction } = require('../../config/db');
const { LOCKED_MESSAGE, currentAcademicYear, unlockedCheckStep, lockedError } = require('../../utils/officeGuards');
const { badRequest, isBlank } = require('../../utils/officeInput');
const pdfStore = require('../../utils/pdfStore');

const FINANCIAL_YEAR = () => (/^\d{4}-\d{2}$/.test(process.env.FINANCIAL_YEAR || '') ? process.env.FINANCIAL_YEAR : '2024-25');
const MAX_PDF = 2 * 1024 * 1024;

const SECTIONS = {
  income: {
    type: 'Financial Income',
    total: 'total_income',
    fields: ['grant_ugc', 'grant_dec', 'grant_central_other', 'grant_state', 'grant_university', 'grant_local_bodies', 'donations',
      'fee_indian_regular', 'fee_foreign_regular', 'fee_indian_distance', 'fee_foreign_distance', 'other_fees', 'interests',
      'application_form_sale', 'lodging_indian', 'lodging_foreign', 'faculty_abroad', 'other_sources', 'csr_funds'],
    sums: {
      tuition_fee: ['fee_indian_regular', 'fee_foreign_regular', 'fee_indian_distance', 'fee_foreign_distance'],
      other_income: ['lodging_indian', 'lodging_foreign', 'faculty_abroad', 'other_sources', 'csr_funds'],
    },
  },
  expenditure: {
    type: 'Financial Expenditure',
    total: 'total_expenditure',
    fields: ['salary_benefits', 'buildings', 'library_laboratory', 'rnd_activities', 'scholarships', 'grants_to_colleges', 'other_expenses'],
    sums: {},
  },
};

const sectionOf = req => {
  const key = String(req.params.section || '');
  if (!Object.prototype.hasOwnProperty.call(SECTIONS, key)) throw badRequest('Unknown section.');
  return { key, ...SECTIONS[key] };
};

// Whole rupees, up to 12 digits; blank is stored as NULL.
function amount(v, name) {
  if (isBlank(v)) return null;
  const s = String(v).replace(/,/g, '').trim();
  if (!/^\d{1,12}$/.test(s)) throw badRequest(`${name}: enter a whole amount in rupees (at most 12 digits).`);
  return Number(s);
}
const sum = values => (values.some(v => v !== null) ? values.reduce((a, v) => a + (v || 0), 0) : null);

// Every column of the tab, including the blank ones, so a cleared box is really cleared.
function buildRow(section, body) {
  const row = {};
  for (const f of section.fields) {
    if (!(f in (body || {}))) throw badRequest('Some amounts were not sent. Reload the page and try again.');
    row[f] = amount(body[f], f);
  }
  const total = sum(section.fields.map(f => row[f]));
  for (const [col, parts] of Object.entries(section.sums)) row[col] = sum(parts.map(f => row[f]));
  row[section.total] = total;
  return row;
}

function sendError(res, err, what) {
  switch (err.code) {
    case 'OFFICE_LOCKED':
      return res.status(423).json({ success: false, locked: true, message: LOCKED_MESSAGE });
    case 'BAD_INPUT':
      return res.status(400).json({ success: false, message: err.message });
    case 'FILE_NOT_FOUND':
      return res.status(404).json({ success: false, message: 'The balance sheet file was not found. Upload it again.' });
    case 'ER_NO_SUCH_TABLE':
    case 'ER_BAD_FIELD_ERROR':
      console.error(`${what}: database not updated (${err.code})`);
      return res.status(500).json({ success: false, message: 'The database is not updated yet. Run DB-UPDATE-FINANCIAL-2026-12-09.sql.' });
    case 'BRIDGE_SQL_REFUSED':
    case 'BRIDGE_BAD_REQUEST':
    case 'BRIDGE_BAD_BODY':
    case 'BRIDGE_UNKNOWN_OP':
      console.error(`${what}: bridge is old (${err.code} ${err.reason || ''})`);
      return res.status(500).json({ success: false, message: 'The Hostinger bridge is not updated yet. Upload the new aishe-bridge/index.php.' });
    case 'BRIDGE_PDF_FOLDER_FAILED':
    case 'BRIDGE_PDF_WRITE_FAILED':
      console.error(`${what}: ${err.code}`);
      return res.status(500).json({ success: false, message: 'Hostinger could not write to the pdf folder. Check the folder permissions.' });
    default:
      console.error(`${what}:`, err.code || '', err.message);
      return res.status(500).json({ success: false, message: `Failed to ${what}` });
  }
}

const officeOnly = (req, res) => {
  if (req.identity.role === 'office') return true;
  res.status(403).json({ success: false, message: 'Only the office user can change the financial information.' });
  return false;
};

async function yearRow() {
  const [rows] = await pool.query('SELECT * FROM financial_information WHERE financial_year = ?', [FINANCIAL_YEAR()]);
  return rows[0] || null;
}

async function lockRows(year) {
  let rows = [];
  if (year) {
    [rows] = await pool.query(
      'SELECT id, type, is_locked, submitted_at FROM office_submission WHERE academic_year = ? AND type IN (?) ORDER BY id DESC',
      [year, Object.values(SECTIONS).map(s => s.type)]
    );
  }
  return Object.fromEntries(Object.entries(SECTIONS).map(([key, s]) => {
    const r = rows.find(x => x.type === s.type);
    return [key, { id: r ? r.id : null, is_locked: r ? !!r.is_locked : false, submitted_at: r ? r.submitted_at : null }];
  }));
}

// The whole page: saved row (without the server file name), locks and the years.
async function state() {
  const academicYear = await currentAcademicYear();
  const [row, locks] = await Promise.all([yearRow(), lockRows(academicYear)]);
  const data = row ? { ...row } : {};
  data.has_balance_sheet = !!data.balance_sheet_file;
  delete data.balance_sheet_file;
  return { success: true, financial_year: FINANCIAL_YEAR(), academic_year: academicYear, data, locks };
}

// One transaction: refuse when locked, create the year's row if needed, then update it.
async function writeRow(section, setSql, setParams) {
  const fy = FINANCIAL_YEAR();
  const academicYear = await currentAcademicYear();
  const steps = [];
  if (academicYear) steps.push(unlockedCheckStep(section.type, academicYear, lockedError()));
  steps.push({ sql: 'INSERT IGNORE INTO financial_information (financial_year) VALUES (?)', params: [fy] });
  steps.push({ sql: `UPDATE financial_information SET ${setSql} WHERE financial_year = ?`, params: [...setParams, fy] });
  await transaction({ lock: 'office_financial', steps });
}

exports.get = async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await state());
  } catch (err) {
    sendError(res, err, 'fetch the financial information');
  }
};

// POST /financial-information/income | /expenditure
exports.save = async (req, res) => {
  try {
    if (!officeOnly(req, res)) return;
    const section = sectionOf(req);
    const row = buildRow(section, req.body);
    await writeRow(section, `?, ${section.key}_saved_at = NOW()`, [row]);
    res.json(await state());
  } catch (err) {
    sendError(res, err, 'save the financial information');
  }
};

// POST /financial-information/:section/lock
exports.lock = async (req, res) => {
  try {
    if (!officeOnly(req, res)) return;
    const section = sectionOf(req);
    const academicYear = await currentAcademicYear();
    if (!academicYear) throw badRequest('The academic year is not set. Ask the Nodel officer.');
    const row = await yearRow();
    if (!row || !row[`${section.key}_saved_at`]) throw badRequest('Save this tab first.');
    if (row[section.total] === null) throw badRequest('Enter at least one amount before you lock.');
    if (section.key === 'income' && !row.balance_sheet_file) throw badRequest('Upload the Income Balance Sheet before you lock.');
    const [users] = await pool.query('SELECT office_id, name FROM office_users WHERE id = ?', [req.identity.id]);
    const u = users[0] || {};
    await transaction({
      lock: 'office_financial',
      steps: [
        { sql: 'DELETE FROM office_submission WHERE academic_year = ? AND type = ?', params: [academicYear, section.type] },
        {
          sql: 'INSERT INTO office_submission (academic_year, type, status, office_id, name, is_locked, submitted_at) VALUES (?, ?, ?, ?, ?, 1, NOW())',
          params: [academicYear, section.type, 'Completed', u.office_id ?? null, u.name ?? req.identity.username],
        },
      ],
    });
    res.json(await state());
  } catch (err) {
    sendError(res, err, 'lock the financial information');
  }
};

// POST /financial-information/balance-sheet?name=file.pdf   body = the PDF bytes
exports.uploadBalanceSheet = async (req, res) => {
  let stored = null;
  try {
    if (!officeOnly(req, res)) return;
    const file = req.body;
    if (!Buffer.isBuffer(file) || !file.length) throw badRequest('Choose a PDF file.');
    if (file.length >= MAX_PDF) throw badRequest('The file must be less than 2 MB.');
    if (file.subarray(0, 5).toString('latin1') !== '%PDF-') throw badRequest('This file is not a PDF.');
    const original = String(req.query.name || '').replace(/[\u0000-\u001f\\/]/g, '').trim().slice(-200) || 'balance-sheet.pdf';

    const old = await yearRow();
    stored = `income-balance-sheet-${FINANCIAL_YEAR()}-${Date.now()}.pdf`;
    await pdfStore.save(stored, file);
    await writeRow(SECTIONS.income,
      'balance_sheet_file = ?, balance_sheet_name = ?, balance_sheet_size = ?, balance_sheet_uploaded_at = NOW()',
      [stored, original, file.length]);
    stored = null; // saved in the database: keep the file
    if (old && old.balance_sheet_file) await pdfStore.remove(old.balance_sheet_file);
    res.json(await state());
  } catch (err) {
    if (stored) await pdfStore.remove(stored); // the database refused it (e.g. locked)
    sendError(res, err, 'upload the balance sheet');
  }
};

exports.removeBalanceSheet = async (req, res) => {
  try {
    if (!officeOnly(req, res)) return;
    const old = await yearRow();
    if (old && old.balance_sheet_file) {
      await writeRow(SECTIONS.income, '?', [{
        balance_sheet_file: null, balance_sheet_name: null, balance_sheet_size: null, balance_sheet_uploaded_at: null,
      }]);
      await pdfStore.remove(old.balance_sheet_file);
    }
    res.json(await state());
  } catch (err) {
    sendError(res, err, 'remove the balance sheet');
  }
};

// The PDF itself (login needed; there is no public address for it).
exports.getBalanceSheet = async (req, res) => {
  try {
    const row = await yearRow();
    if (!row || !row.balance_sheet_file) return res.status(404).json({ success: false, message: 'No balance sheet uploaded yet.' });
    const file = await pdfStore.read(row.balance_sheet_file);
    res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store', 'Content-Disposition': 'inline; filename="income-balance-sheet.pdf"' });
    res.send(file);
  } catch (err) {
    sendError(res, err, 'open the balance sheet');
  }
};

exports._test = { SECTIONS, buildRow };
