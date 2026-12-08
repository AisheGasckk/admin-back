// Infrastructure: the AISHE form, saved per academic year as one row per item.
// The office locks the page; only the Nodal officer unlocks it
// (existing PATCH /api/office-user/office-submission/:id/lock).
const { pool, transaction } = require('../../config/db');
const { LOCKED_MESSAGE, currentAcademicYear, unlockedCheckStep, lockedError } = require('../../utils/officeGuards');
const { badRequest, isBlank, yesNo } = require('../../utils/officeInput');

const LOCK_TYPE = 'Infrastructure';
const DB_LOCK = 'office_infrastructure';

// item -> [name used in messages, kind, options]. Keep in step with
// src/office/frontend/infrastructure.js. An item must come after the one it is `under`.
//   facility: tick box + count      check: tick box only
//   number:   count or measure      yesno: Yes / No question
const ITEMS = {
  buildings: ['1. Total number of buildings', 'number'],
  playground: ['2. Playground', 'facility'],
  auditorium: ['3. Auditorium', 'facility'],
  auditorium_capacity: ['3(a) Auditorium Capacity', 'number', { under: 'auditorium' }],
  theatre: ['4. Theatre', 'facility'],
  library: ['5. Library', 'facility'],
  library_books: ['5(a) Number of books', 'number', { under: 'library' }],
  library_journals: ['5(b) Number of Journals', 'number', { under: 'library' }],
  library_area: ['5(c) Library Area (sqm)', 'number', { under: 'library', decimals: true }],
  laboratory: ['6. Laboratory', 'facility'],
  lab_firefighting: ['7. Firefighting equipments in the Lab', 'check'],
  conference_hall: ['8. Conference Hall', 'facility'],
  health_center: ['9. Health Center', 'facility'],
  medical_practitioners: ['10. Medical practitioners', 'number'],
  nursing_staff: ['11. Nursing staffs', 'number'],
  gymnasium: ['12. Gymnasium/ Fitness Center', 'facility'],
  indoor_stadium: ['13. Indoor Stadium', 'facility'],
  common_room: ['14. Common Room', 'facility'],
  computer_center: ['15. Computer Center', 'facility'],
  academic_computers: ['16. Computers for Academic Work', 'number'],
  exam_hall: ['17. Examination Hall (with Computer)', 'facility'],
  cafeteria: ['18. Cafeteria', 'facility'],
  drinking_water: ['19. Drinking Water Facility', 'facility', { min: 0 }], // water coolers may be 0
  guest_house: ['20. Guest House', 'facility'],
  girls_common_room: ['21. Common Room exclusively for Girls', 'facility'],
  classrooms: ['22. Classrooms and Seminar Halls', 'number'],
  incubation_centres: ['23. Incubation Centres/Start-up Units', 'number'],
  generator: ['24. Power Backup-Generator', 'check'],
  solar_power: ['25. Solar Power Generation', 'check'],
  internet_bandwidth: ['26. Internet Bandwidth (Mbps)', 'number', { decimals: true }],
  nkn: ['27. Connectivity NKN', 'check'],
  nmeict: ['28. Connectivity NMEICT', 'check'],
  differently_abled: ['29. Campus is differently abled friendly', 'check'],
  hand_rails: ['29(i) Hand Rails', 'check'],
  ramp: ['29(ii) Ramp', 'check'],
  grievance_cell: ['30. Grievance Redressal Mechanism', 'check'],
  vigilance_cell: ['31. Vigilance Cell', 'check'],
  equal_opportunity_cell: ['32. Equal Opportunity Cell', 'check'],
  harassment_cell: ['33. Sexual Harassment Cell', 'check'],
  counselors: ['34. Counselors for students', 'check'],
  first_aid_room: ['35. Clinic / first-aid room', 'check'],
  skill_centre: ['36. Skill development centre', 'check'],
  startups_incubated: ['37. Start-ups incubated', 'number'],
  self_defence: ['38. Self-defence class for females', 'check'],
  anti_ragging_cell: ['39. Anti-ragging Cell', 'check'],
  girls_toilet: ['40. Separate toilet for girls', 'check'],
  toilets_total: ['41(i) Toilets: Total', 'number'],
  toilets_girls: ['41(ii) Toilets: Girls', 'number'],
  toilets_disabled_male: ['41(iii) Toilets for disabled Males', 'number'],
  toilets_disabled_female: ['41(iv) Toilets for disabled Females', 'number'],
  rainwater_litres: ['42. Rain Water Harvesting (Liters)', 'number'],
  mental_health_cell: ['43. Mental Health and Counseling Cell', 'check'],
  digital_payment: ['44. Digital payment gateway', 'check'],
  digital_library: ['45. Digital library or e-resource portal', 'check'],
  erp_system: ['46. ERP system', 'check'],
  disaster_management: ['(B) Disaster Management facilities', 'yesno'],
  dm_training: ['(B)(i) Training/awareness programmes', 'yesno', { under: 'disaster_management' }],
  dm_vulnerability: ['(B)(ii) Vulnerability assessment checks', 'yesno', { under: 'disaster_management' }],
  dm_mock_drill: ['(B)(iii) Mock drill or rehearsal programme', 'yesno', { under: 'disaster_management' }],
  iqac: ['(C) Internal Quality Assurance Cell (IQAC)', 'yesno'],
  rfid: ['(D) RFID facility', 'yesno'],
};

function sendError(res, err, what) {
  switch (err.code) {
    case 'OFFICE_LOCKED':
      return res.status(423).json({ success: false, locked: true, message: LOCKED_MESSAGE });
    case 'BAD_INPUT':
      return res.status(400).json({ success: false, message: err.message });
    case 'ER_NO_SUCH_TABLE':
      console.error(`${what}: database not updated (${err.code})`);
      return res.status(500).json({ success: false, message: 'The database is not updated yet. Run the Infrastructure SQL update.' });
    case 'BRIDGE_SQL_REFUSED':
      console.error(`${what}: bridge refused SQL (${err.reason})`);
      return res.status(500).json({ success: false, message: 'The Hostinger database bridge does not allow this table yet. Upload the new aishe-bridge/index.php.' });
    default:
      console.error(`${what}:`, err.code || '', err.message);
      return res.status(500).json({ success: false, message: `Failed to ${what}` });
  }
}

// A count or measure up to 9 digits; null when blank (or an error when required).
function number(v, name, { required = false, min = 0, decimals = false } = {}) {
  if (isBlank(v)) {
    if (required) throw badRequest(`${name}: enter the count.`);
    return null;
  }
  const s = String(v).trim();
  if (!(decimals ? /^\d{1,9}(\.\d{1,2})?$/ : /^\d{1,9}$/).test(s)) {
    throw badRequest(`${name}: enter ${decimals ? 'a number with at most 2 decimals' : 'a whole number'}.`);
  }
  if (Number(s) < min) throw badRequest(`${name}: the count must be at least ${min}.`);
  return Number(s);
}

// Request { item: { available, value } } -> { item: [available, value] } for every item.
function parseItems(given) {
  const out = {};
  for (const [item, [name, kind, options = {}]] of Object.entries(ITEMS)) {
    const g = given?.[item] || {};
    const open = !options.under || out[options.under][0] === 1;
    if (kind === 'facility') {
      const on = yesNo(g.available, name) === 1 ? 1 : 0;
      out[item] = [on, on ? number(g.value, name, { required: true, min: options.min ?? 1 }) : null];
    } else if (kind === 'check') {
      out[item] = [yesNo(g.available, name) === 1 ? 1 : 0, null];
    } else if (kind === 'number') {
      out[item] = [null, open ? number(g.value, name, options) : null];
    } else {
      out[item] = [open ? yesNo(g.available, name, true) : null, null];
    }
  }
  const total = out.toilets_total[1];
  if (total !== null) {
    for (const item of ['toilets_girls', 'toilets_disabled_male', 'toilets_disabled_female']) {
      if (out[item][1] > total) throw badRequest(`${ITEMS[item][0]} cannot be more than the total number of toilets (${total}).`);
    }
  }
  return out;
}

async function requireYear() {
  const year = await currentAcademicYear();
  if (!year) throw badRequest('The academic year is not set. Ask the Nodel officer.');
  return year;
}

async function read(year) {
  const [[rows], [locks]] = await Promise.all([
    pool.query('SELECT item, available, value FROM infrastructure_items WHERE academic_year = ?', [year]),
    pool.query('SELECT is_locked FROM office_submission WHERE academic_year = ? AND type = ? ORDER BY id DESC LIMIT 1', [year, LOCK_TYPE]),
  ]);
  const orNull = v => (v === null ? null : Number(v));
  return {
    success: true,
    academic_year: year,
    locked: !!(locks[0] && locks[0].is_locked),
    saved: rows.length > 0,
    items: Object.fromEntries(rows.map(r => [r.item, { available: orNull(r.available), value: orNull(r.value) }])),
  };
}

// The office always gets the current year. Staff (Nodal officer / Principal) may ask for
// any year: GET /infrastructure?year=2024-2025
exports.get = async (req, res) => {
  try {
    const asked = req.identity.role === 'staff' && typeof req.query.year === 'string' ? req.query.year.trim() : '';
    res.json(await read(asked || await currentAcademicYear()));
  } catch (err) {
    sendError(res, err, 'fetch the infrastructure details');
  }
};

// POST { items } - replaces what is saved for the year.
exports.save = async (req, res) => {
  try {
    const items = parseItems(req.body?.items);
    const year = await requireYear();
    await transaction({
      lock: DB_LOCK,
      steps: [
        unlockedCheckStep(LOCK_TYPE, year, lockedError()),
        { sql: 'DELETE FROM infrastructure_items WHERE academic_year = ?', params: [year] },
        {
          sql: 'INSERT INTO infrastructure_items (academic_year, item, available, value) VALUES ?',
          params: [Object.entries(items).map(([item, [available, value]]) => [year, item, available, value])],
        },
      ],
    });
    res.json(await read(year));
  } catch (err) {
    sendError(res, err, 'save the infrastructure details');
  }
};

exports.lock = async (req, res) => {
  try {
    if (req.identity.role !== 'office') {
      return res.status(403).json({ success: false, message: 'Only the office user can lock this page.' });
    }
    const year = await requireYear();
    if (!(await read(year)).saved) throw badRequest('Save the Infrastructure details first.');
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
    res.json(await read(year));
  } catch (err) {
    sendError(res, err, 'lock the infrastructure details');
  }
};
