// Basic Information page, part 2:
//   - Residential Facility (staff quarters + hostels)
//   - Institution Bank Details (account numbers stored encrypted, see utils/bankCrypto.js)
//   - Section locks: the office locks a tab, only the Nodal officer unlocks it
//     (unlock = existing PATCH /api/office-user/office-submission/:id/lock).
const { pool, transaction } = require('../../config/db');
const {
  SECTIONS, LOCKED_MESSAGE, currentAcademicYear, unlockedCheckStep, lockedError,
} = require('../../utils/officeGuards');
const { badRequest, isBlank, yesNo, oneOf, text, count } = require('../../utils/officeInput');
const bank = require('../../utils/bankCrypto');
const { isPrincipal } = require('../../middleware/auth');

const HOSTEL_TYPES = ['B', 'G', 'O'];
const ACCOUNT_TYPES = ['SB', 'CA', 'SAL', 'FD', 'RD', 'NROS', 'NROF', 'NRES', 'NREF', 'FCNR'];
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const ACCOUNT_RE = /^\d{9,18}$/;
const MAX_HOSTELS = 50;
const MAX_ACCOUNTS = 20;

const isNodalAdmin = who => !!who && who.role === 'staff' && !isPrincipal(who);

function sendError(res, err, what) {
  switch (err.code) {
    case 'OFFICE_LOCKED':
      return res.status(423).json({ success: false, locked: true, message: LOCKED_MESSAGE });
    case 'BAD_INPUT':
      return res.status(400).json({ success: false, message: err.message });
    case 'ER_DUP_ENTRY':
      return res.status(409).json({ success: false, message: 'This bank account is already added.' });
    case 'BANK_KEY_MISSING':
    case 'BANK_KEY_INVALID':
      console.error(`${what}: ${err.message}`);
      return res.status(500).json({ success: false, message: 'Bank details are not available: the encryption key (BANK_ENC_KEY) is not set up on the server.' });
    case 'ER_NO_SUCH_TABLE':
    case 'ER_BAD_FIELD_ERROR':
      console.error(`${what}: database not updated (${err.code})`);
      return res.status(500).json({ success: false, message: 'The database is not updated yet. Run the 2026-12-08 SQL update.' });
    case 'BRIDGE_SQL_REFUSED':
      console.error(`${what}: bridge refused SQL (${err.reason})`);
      return res.status(500).json({ success: false, message: 'The Hostinger database bridge does not allow this table yet. Upload the new aishe-bridge/index.php.' });
    default:
      console.error(`${what}:`, err.code || '', err.message);
      return res.status(500).json({ success: false, message: `Failed to ${what}` });
  }
}

// ---------------- Section locks ----------------

async function lockRows(year) {
  const types = Object.values(SECTIONS);
  let rows = [];
  if (year) {
    [rows] = await pool.query(
      'SELECT id, type, status, is_locked, submitted_at FROM office_submission WHERE academic_year = ? AND type IN (?) ORDER BY id DESC',
      [year, types]
    );
  }
  const out = {};
  for (const [key, type] of Object.entries(SECTIONS)) {
    const r = rows.find(x => x.type === type); // newest row of that type
    out[key] = {
      type,
      id: r ? r.id : null,
      is_locked: r ? !!r.is_locked : false,
      status: r ? r.status : null,
      submitted_at: r ? r.submitted_at : null,
    };
  }
  return out;
}

exports.getSectionLocks = async (req, res) => {
  try {
    const year = await currentAcademicYear();
    res.json({ success: true, academic_year: year, sections: await lockRows(year) });
  } catch (err) {
    sendError(res, err, 'fetch the lock status');
  }
};

// What must be saved before a section can be locked ('' when it is fine).
async function missingData(key) {
  const one = async sql => (await pool.query(sql))[0][0];
  switch (key) {
    case 'basic':
      return (await one('SELECT id FROM basic_information LIMIT 1')) ? '' : 'Save the Basic Details first.';
    case 'officers':
      return (await one('SELECT id FROM office_details LIMIT 1')) ? '' : 'Save the Officers Details first.';
    case 'address':
      return (await one('SELECT id FROM institution_address LIMIT 1')) ? '' : 'Save the Address first.';
    case 'residential': {
      const f = await one('SELECT hostel_available FROM residential_facility LIMIT 1');
      if (!f) return 'Save the Residential Facility first.';
      if (Number(f.hostel_available) === 1 && !Number((await one('SELECT COUNT(*) AS n FROM hostel_details')).n)) {
        return 'Add at least one hostel and save.';
      }
      return '';
    }
    case 'bank':
      return Number((await one('SELECT COUNT(*) AS n FROM bank_accounts')).n) ? '' : 'Add at least one bank account and save.';
    default:
      return 'Unknown section.';
  }
}

// POST /api/office/section-lock  { section: 'basic' | 'officers' | 'address' | 'residential' | 'bank' }
exports.lockSection = async (req, res) => {
  try {
    if (req.identity.role !== 'office') {
      return res.status(403).json({ success: false, message: 'Only the office user can lock a section.' });
    }
    const key = String((req.body && req.body.section) || '');
    const type = SECTIONS[key];
    if (!type) throw badRequest('Unknown section.');
    const year = await currentAcademicYear();
    if (!year) throw badRequest('The academic year is not set. Ask the Nodel officer.');
    const missing = await missingData(key);
    if (missing) throw badRequest(missing);
    const [users] = await pool.query('SELECT office_id, name FROM office_users WHERE id = ?', [req.identity.id]);
    const u = users[0] || {};
    await transaction({
      lock: `office_section_${key}`,
      steps: [
        { sql: 'DELETE FROM office_submission WHERE academic_year = ? AND type = ?', params: [year, type] },
        {
          sql: 'INSERT INTO office_submission (academic_year, type, status, office_id, name, is_locked, submitted_at) VALUES (?, ?, ?, ?, ?, 1, NOW())',
          params: [year, type, 'Completed', u.office_id ?? null, u.name ?? req.identity.username],
        },
      ],
    });
    res.json({ success: true, message: `${type} locked.`, academic_year: year, sections: await lockRows(year) });
  } catch (err) {
    sendError(res, err, 'lock the section');
  }
};

// ---------------- Residential Facility ----------------

exports.getResidentialFacility = async (req, res) => {
  try {
    const [[facility], [hostels]] = await Promise.all([
      pool.query('SELECT staff_quarters, sq_teaching, sq_non_teaching, hostel_available, updated_at FROM residential_facility LIMIT 1'),
      pool.query('SELECT id, hostel_name, hostel_type, capacity, residing FROM hostel_details ORDER BY id'),
    ]);
    res.json({ success: true, data: { ...(facility[0] || {}), hostels } });
  } catch (err) {
    sendError(res, err, 'fetch the residential facility');
  }
};

// POST { staff_quarters, sq_teaching, sq_non_teaching, hostel_available, hostels: [{ hostel_name, hostel_type, capacity, residing }] }
exports.saveResidentialFacility = async (req, res) => {
  try {
    const b = req.body || {};
    const staffQuarters = yesNo(b.staff_quarters, '23. Are staff quarters available?', true);
    const facility = {
      staff_quarters: staffQuarters,
      sq_teaching: staffQuarters ? count(b.sq_teaching, '23(i). Number of quarters for teaching staff') : 0,
      sq_non_teaching: staffQuarters ? count(b.sq_non_teaching, '23(ii). Number of quarters for non-teaching staff') : 0,
      hostel_available: yesNo(b.hostel_available, '24. Is a student hostel available?', true),
    };
    let hostels = [];
    if (facility.hostel_available) {
      if (!Array.isArray(b.hostels) || !b.hostels.length) throw badRequest('Add at least one hostel.');
      if (b.hostels.length > MAX_HOSTELS) throw badRequest(`At most ${MAX_HOSTELS} hostels.`);
      hostels = b.hostels.map((h, i) => {
        const n = `Hostel ${i + 1}`;
        const row = [
          text(h && h.hostel_name, `${n}: Hostel Name`, 150),
          oneOf(h && h.hostel_type, HOSTEL_TYPES, `${n}: Type`, true),
          count(h && h.capacity, `${n}: Capacity`, { min: 1 }),
          count(h && h.residing, `${n}: Residing Students`),
        ];
        if (row[3] > row[2]) throw badRequest(`${n}: Residing Students cannot be more than the capacity.`);
        return row;
      });
    }

    const [year, [existing]] = await Promise.all([
      currentAcademicYear(),
      pool.query('SELECT id FROM residential_facility LIMIT 1'),
    ]);
    const steps = [];
    if (year) steps.push(unlockedCheckStep(SECTIONS.residential, year, lockedError()));
    steps.push(existing.length
      ? { sql: 'UPDATE residential_facility SET ? WHERE id = ?', params: [facility, existing[0].id] }
      : { sql: 'INSERT INTO residential_facility SET ?', params: [facility] });
    steps.push({ sql: 'DELETE FROM hostel_details' });
    if (hostels.length) {
      steps.push({ sql: 'INSERT INTO hostel_details (hostel_name, hostel_type, capacity, residing) VALUES ?', params: [hostels] });
    }
    await transaction({ lock: 'office_residential_facility', steps });
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, 'save the residential facility');
  }
};

// ---------------- Institution Bank Details ----------------

// GET            -> account numbers masked (XXXX1234) for everyone.
// GET ?show=full -> full numbers, Nodal officer only.
exports.getBankAccounts = async (req, res) => {
  try {
    const full = String(req.query.show || '') === 'full';
    if (full && !isNodalAdmin(req.identity)) {
      return res.status(403).json({ success: false, message: 'Only the Nodal officer can see full account numbers.' });
    }
    const [rows] = await pool.query(
      `SELECT id, holder_name, bank_name, bank_address, ifsc, account_type, account_last4, ${full ? 'account_enc, ' : ''}updated_at
         FROM bank_accounts ORDER BY id`
    );
    if (full) bank.keys(); // clear message when the key is missing
    const data = rows.map(r => {
      const out = {
        id: r.id, holder_name: r.holder_name, bank_name: r.bank_name, bank_address: r.bank_address,
        ifsc: r.ifsc, account_type: r.account_type, account_masked: bank.mask(r.account_last4), updated_at: r.updated_at,
      };
      if (full) {
        try { out.account_no = bank.decrypt(r.account_enc); } catch (e) { out.account_no = null; out.unreadable = true; }
      }
      return out;
    });
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, full, data });
  } catch (err) {
    sendError(res, err, 'fetch the bank details');
  }
};

// POST { accounts: [{ id?, holder_name, bank_name, bank_address, ifsc, account_no, confirm_account_no, account_type }] }
// The list replaces what is saved. For an account that is already saved (has id), a blank
// account_no keeps the saved number.
exports.saveBankAccounts = async (req, res) => {
  try {
    bank.keys(); // stop early when the key is missing
    const list = req.body && req.body.accounts;
    if (!Array.isArray(list) || !list.length) throw badRequest('Add at least one bank account.');
    if (list.length > MAX_ACCOUNTS) throw badRequest(`At most ${MAX_ACCOUNTS} bank accounts.`);

    const [existing] = await pool.query('SELECT id, account_enc FROM bank_accounts');
    const byId = new Map(existing.map(r => [String(r.id), r]));
    const seenHashes = new Set();
    const seenIds = new Set();
    const updates = [];
    const inserts = [];

    list.forEach((a, i) => {
      const n = `Account ${i + 1}`;
      a = a || {};
      const row = {
        holder_name: text(a.holder_name, `${n}: Account Holder Name`, 150),
        bank_name: text(a.bank_name, `${n}: Bank Name`, 150),
        bank_address: text(a.bank_address, `${n}: Bank Address`, 255),
        ifsc: text(a.ifsc, `${n}: IFSC Code`, 11).toUpperCase(),
        account_type: oneOf(a.account_type, ACCOUNT_TYPES, `${n}: Type of Account`, true),
      };
      if (!IFSC_RE.test(row.ifsc)) throw badRequest(`${n}: IFSC Code is not valid (example SBIN0001234).`);

      const id = isBlank(a.id) ? null : String(a.id);
      const old = id ? byId.get(id) : null;
      if (id && !old) throw badRequest(`${n} is no longer saved. Reload the page and try again.`);
      if (id && seenIds.has(id)) throw badRequest(`${n} is listed twice.`);
      if (id) seenIds.add(id);

      let accountNo = isBlank(a.account_no) ? '' : String(a.account_no).replace(/\s+/g, '');
      if (accountNo) {
        if (!ACCOUNT_RE.test(accountNo)) throw badRequest(`${n}: Account Number must be 9 to 18 digits.`);
        if (a.confirm_account_no !== undefined && String(a.confirm_account_no).replace(/\s+/g, '') !== accountNo) {
          throw badRequest(`${n}: Account numbers do not match.`);
        }
      } else if (old) {
        accountNo = bank.decrypt(old.account_enc); // keep the saved number
      } else {
        throw badRequest(`${n}: Account Number is required.`);
      }

      row.account_hash = bank.accountHash(row.ifsc, accountNo);
      if (seenHashes.has(row.account_hash)) throw badRequest(`${n}: This account is already added.`);
      seenHashes.add(row.account_hash);
      row.account_enc = bank.encrypt(accountNo);
      row.account_last4 = accountNo.slice(-4);
      if (old) updates.push({ id: old.id, row }); else inserts.push(row);
    });

    const year = await currentAcademicYear();
    const keepIds = updates.map(u => u.id);
    const steps = [];
    if (year) steps.push(unlockedCheckStep(SECTIONS.bank, year, lockedError()));
    steps.push(keepIds.length
      ? { sql: 'DELETE FROM bank_accounts WHERE id NOT IN (?)', params: [keepIds] }
      : { sql: 'DELETE FROM bank_accounts' });
    for (const u of updates) steps.push({ sql: 'UPDATE bank_accounts SET ? WHERE id = ?', params: [u.row, u.id] });
    if (inserts.length) {
      steps.push({
        sql: 'INSERT INTO bank_accounts (holder_name, bank_name, bank_address, ifsc, account_type, account_hash, account_enc, account_last4) VALUES ?',
        params: [inserts.map(r => [r.holder_name, r.bank_name, r.bank_address, r.ifsc, r.account_type, r.account_hash, r.account_enc, r.account_last4])],
      });
    }
    await transaction({ lock: 'office_bank_accounts', steps });
    res.json({ success: true });
  } catch (err) {
    sendError(res, err, 'save the bank details');
  }
};

exports._test = { lockRows, missingData, isNodalAdmin };
