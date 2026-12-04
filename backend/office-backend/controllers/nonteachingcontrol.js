const { pool, transaction } = require('../../config/db');
const { LOCKED_MESSAGE } = require('../../utils/officeGuards');

// Get dropdown options for staff_type, staff_group, category, subcategory, gender
exports.getNonTeachingDropdowns = async (req, res) => {
  try {
    const [staffTypes] = await pool.query('SELECT DISTINCT staff_type FROM non_teaching_staff');
    const [groups] = await pool.query('SELECT DISTINCT staff_group FROM non_teaching_staff');
    const [categories] = await pool.query('SELECT id, name FROM category_master WHERE type="Category"');
    const [subcategories] = await pool.query('SELECT id, name FROM category_master WHERE type="Subcategory"');
    const [genders] = await pool.query('SELECT id, name FROM gender_master');
    res.json({
      success: true,
      staffTypes: staffTypes.map(r => r.staff_type),
      groups: groups.map(r => r.staff_group),
      categories,
      subcategories,
      genders
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch dropdowns', error: error.message });
  }
};

// Get all non-teaching staff records
exports.getAllNonTeachingStaff = async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT nts.*, 
        cm.name AS category, 
        scm.name AS subcategory, 
        gm.name AS gender
      FROM non_teaching_staff nts
      JOIN category_master cm ON nts.category_id = cm.id
      LEFT JOIN category_master scm ON nts.subcategory_id = scm.id
      JOIN gender_master gm ON nts.gender_id = gm.id
      ORDER BY nts.staff_group, nts.staff_type, cm.id, scm.id, gm.id
    `);
    res.json({ success: true, data: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch non-teaching staff', error: error.message });
  }
};

// Replace the rows of each (staff_group, academic_year) in ONE all-or-nothing transaction.
// Saving the same group twice no longer doubles the counts, a failure half-way loses nothing,
// and a group that was finally submitted (locked) cannot be changed.
// forced = { staff_group, academic_year } pins every record to one scope (batch update).
const LOCKED = Object.assign(new Error('LOCKED'), { code: 'OFFICE_LOCKED' });
function buildReplaceSteps(records, forced) {
  const rows = records.map(r => ({
    ...r,
    staff_group: forced ? forced.staff_group : r.staff_group,
    academic_year: forced ? forced.academic_year : r.academic_year,
  }));
  const scopes = new Map();
  for (const r of rows) {
    if (!r.staff_group || !r.academic_year) return null;
    scopes.set(`${r.staff_group}|${r.academic_year}`, { group: r.staff_group, year: r.academic_year });
  }
  if (forced) scopes.set(`${forced.staff_group}|${forced.academic_year}`, { group: forced.staff_group, year: forced.academic_year });

  const steps = [];
  for (const year of new Set([...scopes.values()].map(s => s.year))) {
    steps.push({
      sql: `SELECT id FROM office_submission
             WHERE academic_year = ? AND type = 'Non-Teaching Staff' AND is_locked = 1
               AND id = (SELECT MAX(id) FROM office_submission WHERE academic_year = ? AND type = 'Non-Teaching Staff')`,
      params: [year, year],
      expectEmpty: true,
      onFail: () => LOCKED,
    });
  }
  for (const { group, year } of scopes.values()) {
    steps.push({ sql: 'DELETE FROM non_teaching_staff WHERE staff_group = ? AND academic_year = ?', params: [group, year] });
  }
  const firstOfScope = new Set();
  for (const r of rows) {
    if (!(Number(r.filled_count) > 0)) continue;
    const key = `${r.staff_group}|${r.academic_year}`;
    const isFirst = !firstOfScope.has(key);
    firstOfScope.add(key);
    steps.push({
      sql: `INSERT INTO non_teaching_staff
              (staff_type, staff_group, category_id, subcategory_id, gender_id, filled_count, academic_year, sanctioned_strength)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [r.staff_type, r.staff_group, r.category_id, r.subcategory_id, r.gender_id, r.filled_count, r.academic_year,
        isFirst ? (r.sanctioned_strength || 0) : 0],
    });
  }
  return steps;
}

async function saveGroups(req, res, forced, okMessage, failMessage) {
  try {
    const { records } = req.body;
    if (!Array.isArray(records)) {
      return res.status(400).json({ success: false, message: 'Invalid data format' });
    }
    const steps = buildReplaceSteps(records, forced);
    if (!steps) return res.status(400).json({ success: false, message: 'Each record needs staff_group and academic_year' });
    await transaction({ lock: 'nts-save', steps });
    res.json({ success: true, message: okMessage });
  } catch (error) {
    if (error.code === 'OFFICE_LOCKED') return res.status(423).json({ success: false, message: LOCKED_MESSAGE });
    res.status(500).json({ success: false, message: failMessage, error: error.message });
  }
}

// Add new non-teaching staff record(s)
exports.addNonTeachingStaff = (req, res) =>
  saveGroups(req, res, null, 'Non-teaching staff records added successfully', 'Failed to add non-teaching staff');

// Update non-teaching staff record
exports.updateNonTeachingStaff = async (req, res) => {
  try {
    const { id } = req.params;
    const { staff_type, staff_group, category_id, subcategory_id, gender_id, sanctioned_strength, filled_count } = req.body;
    await pool.query(
      `UPDATE non_teaching_staff SET staff_type=?, staff_group=?, category_id=?, subcategory_id=?, gender_id=?, sanctioned_strength=?, filled_count=? WHERE id=?`,
      [staff_type, staff_group, category_id, subcategory_id, gender_id, sanctioned_strength, filled_count, id]
    );
    res.json({ success: true, message: 'Non-teaching staff record updated successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update non-teaching staff', error: error.message });
  }
};

// Delete non-teaching staff record
exports.deleteNonTeachingStaff = async (req, res) => {
  try {
    const { id } = req.params;
    await pool.query('DELETE FROM non_teaching_staff WHERE id = ?', [id]);
    res.json({ success: true, message: 'Non-teaching staff record deleted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to delete non-teaching staff', error: error.message });
  }
};

// Batch update all records for a group and academic year
exports.updateNonTeachingStaffGroup = (req, res) => {
  const { records, staff_group, academic_year } = req.body;
  if (!Array.isArray(records) || !staff_group || !academic_year) {
    return res.status(400).json({ success: false, message: 'Invalid data format' });
  }
  return saveGroups(req, res, { staff_group, academic_year },
    'Enrollment data updated successfully!', 'Failed to update enrollment data');
};

// Add/update sanctioned strength for staff_type, staff_group, academic_year
exports.addSanctionedStrength = async (req, res) => {
  try {
    const { staff_type, staff_group, academic_year, sanctioned_strength } = req.body;
    // Upsert logic: update if exists, else insert
    const [existing] = await pool.query(
      'SELECT id FROM sanctioned_strength WHERE staff_type=? AND staff_group=? AND academic_year=?',
      [staff_type, staff_group, academic_year]
    );
    if (existing.length > 0) {
      await pool.query(
        'UPDATE sanctioned_strength SET sanctioned_strength=? WHERE staff_type=? AND staff_group=? AND academic_year=?',
        [sanctioned_strength, staff_type, staff_group, academic_year]
      );
    } else {
      await pool.query(
        'INSERT INTO sanctioned_strength (staff_type, staff_group, academic_year, sanctioned_strength) VALUES (?, ?, ?, ?)',
        [staff_type, staff_group, academic_year, sanctioned_strength]
      );
    }
    res.json({ success: true, message: 'Sanctioned strength saved successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to save sanctioned strength', error: error.message });
  }
};