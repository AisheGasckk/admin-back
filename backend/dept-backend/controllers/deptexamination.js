const { pool, transaction } = require('../../config/db');
const { RESULT_TYPES, normalizeRecords, lockBusyError, finalLockStep, isFinalSubmissionLocked, sendError, InputError } = require('./countUtils');

// Steps that replace one exam cell (all rows matching its key, including legacy duplicates) with one row.
function replaceExamCellSteps(r) {
  const steps = [{
    sql: `DELETE FROM student_examination
      WHERE academic_year = ? AND dept_id = ? AND degree_level = ? AND year = ? AND result_type = ?
        AND category_id = ? AND subcategory_id = ? AND gender_id = ?`,
    params: [r.academic_year, r.dept_id, r.degree_level, r.year, r.result_type, r.category_id, r.subcategory_id, r.gender_id],
  }];
  if (r.count > 0) {
    steps.push({
      sql: `INSERT INTO student_examination
         (academic_year, dept_id, category_id, subcategory_id, gender_id, count, year, result_type, degree_level, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Completed')`,
      params: [r.academic_year, r.dept_id, r.category_id, r.subcategory_id, r.gender_id, r.count, r.year, r.result_type, r.degree_level],
    });
  }
  return steps;
}

// One lock per dept + academic year + degree level (not per study year): the declaration
// submit/lock covers all study years, so saves and the final lock must exclude each other.
const examLock = s => `exam|${s.dept_id}|${s.academic_year}|${s.degree_level}`;

// Last step of every exam save: Appeared >= Passed Out >= Above 60% for every cell this request
// touched (checked AFTER the writes, inside the same transaction). A comparison is only enforced
// once the other result type has been entered for this year. Any row returned = a wrong cell.
function resultOrderStep(scope, records) {
  const [APP, PASS, A60] = RESULT_TYPES;
  return {
    sql: `SELECT e.category_id, e.subcategory_id, e.gender_id,
             SUM(CASE WHEN e.result_type = ? THEN e.count ELSE 0 END) AS appeared,
             SUM(CASE WHEN e.result_type = ? THEN e.count ELSE 0 END) AS passed,
             SUM(CASE WHEN e.result_type = ? THEN e.count ELSE 0 END) AS above60,
             MAX(f.has_app) AS has_app, MAX(f.has_pass) AS has_pass, MAX(f.has_a60) AS has_a60
        FROM student_examination e
        JOIN (SELECT MAX(result_type = ?) AS has_app, MAX(result_type = ?) AS has_pass, MAX(result_type = ?) AS has_a60
                FROM student_examination
               WHERE dept_id = ? AND academic_year = ? AND degree_level = ? AND year = ?) f
       WHERE e.dept_id = ? AND e.academic_year = ? AND e.degree_level = ? AND e.year = ?
         AND (e.category_id, e.subcategory_id, e.gender_id) IN (?)
       GROUP BY e.category_id, e.subcategory_id, e.gender_id
      HAVING (MAX(f.has_app) = 1 AND MAX(f.has_pass) = 1 AND passed > appeared)
          OR (MAX(f.has_pass) = 1 AND MAX(f.has_a60) = 1 AND above60 > passed)`,
    params: [
      APP, PASS, A60,
      APP, PASS, A60,
      scope.dept_id, scope.academic_year, scope.degree_level, scope.year,
      scope.dept_id, scope.academic_year, scope.degree_level, scope.year,
      records.map(r => [r.category_id, r.subcategory_id, r.gender_id]),
    ],
    expectEmpty: true,
    onFail: rows => {
      const problems = [];
      for (const r of rows) {
        const cell = { category_id: Number(r.category_id), subcategory_id: Number(r.subcategory_id), gender_id: Number(r.gender_id) };
        const a = Number(r.appeared), p = Number(r.passed), s = Number(r.above60);
        if (Number(r.has_app) === 1 && Number(r.has_pass) === 1 && p > a) problems.push({ ...cell, rule: 'Passed Out cannot be more than Appeared', appeared: a, passed: p });
        if (Number(r.has_pass) === 1 && Number(r.has_a60) === 1 && s > p) problems.push({ ...cell, rule: 'Above 60% cannot be more than Passed Out', passed: p, above60: s });
      }
      const first = problems[0] || { rule: 'Result numbers are not in order' };
      return new InputError(`${first.rule} (${problems.length} field${problems.length > 1 ? 's' : ''} wrong). Please check the numbers.`, 400, { code: 'RESULT_ORDER', problems });
    },
  };
}

// Add examination data (first submission of one result type). Submitting the same result
// type again is refused (it used to INSERT a second copy and double the totals).
// The whole save is ONE all-or-nothing transaction (works the same in direct and bridge mode).
exports.addExaminationData = async (req, res) => {
  try {
    const { records, scope } = normalizeRecords(req.body && req.body.records, { exam: true });
    await transaction({
      lock: examLock(scope),
      onLockBusy: lockBusyError,
      steps: [
        finalLockStep(scope, 'Student Examination'),
        {
          sql: `SELECT 1 FROM student_examination
            WHERE dept_id = ? AND academic_year = ? AND degree_level = ? AND year = ? AND result_type = ? LIMIT 1`,
          params: [scope.dept_id, scope.academic_year, scope.degree_level, scope.year, scope.result_type],
          expectEmpty: true,
          onFail: () => new InputError(
            `"${scope.result_type}" for ${scope.year} ${scope.academic_year} (${scope.degree_level}) is already saved. Use Edit to change it.`,
            409,
            { code: 'ALREADY_SUBMITTED' }
          ),
        },
        ...records.filter(r => r.count > 0).flatMap(replaceExamCellSteps),
        resultOrderStep(scope, records),
      ],
    });
    res.json({ success: true, message: 'Examination data added successfully' });
  } catch (error) {
    sendError(res, error, 'Failed to add examination data');
  }
};

// Get examination details
exports.getExaminationDetails = async (req, res) => {
  try {
    const { deptId } = req.params;
    if (!deptId) {
      return res.status(400).json({
        success: false,
        message: 'Department ID is required'
      });
    }

    const [rows] = await pool.query(
      `SELECT 
        se.academic_year,
        se.year,
        se.degree_level,
        se.result_type,
        c.name as category,
        sc.name as subcategory,
        SUM(CASE WHEN g.name = 'Male' THEN se.count ELSE 0 END) as male_count,
        SUM(CASE WHEN g.name = 'Female' THEN se.count ELSE 0 END) as female_count,
        SUM(CASE WHEN g.name = 'Transgender' THEN se.count ELSE 0 END) as transgender_count
      FROM student_examination se
      JOIN category_master c ON se.category_id = c.id
      JOIN category_master sc ON se.subcategory_id = sc.id
      JOIN gender_master g ON se.gender_id = g.id
      WHERE se.dept_id = ?
      GROUP BY se.academic_year, se.year, se.degree_level, se.result_type, c.name, sc.name
      ORDER BY se.academic_year DESC, se.year ASC, se.result_type ASC, se.degree_level ASC`,
      [deptId]
    );

    res.json({
      success: true,
      details: rows || []
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch examination details'
    });
  }
};

// Update status for examination records
exports.updateExaminationStatus = async (req, res) => {
  try {
    const { dept_id, year, status, academic_year, degree_level } = req.body;
    if (!dept_id || !year || !status || !academic_year || !degree_level) {
      return res.status(400).json({
        success: false,
        message: 'dept_id, year, status, academic_year, and degree_level are required'
      });
    }
    if (!['Completed', 'Incompleted'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status value' });
    }
    await pool.query(
      'UPDATE student_examination SET status = ? WHERE dept_id = ? AND year = ? AND academic_year = ? AND degree_level = ?',
      [status, dept_id, year, academic_year, degree_level]
    );
    res.json({ success: true, message: `Status updated to ${status}` });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to update status',
      error: error.message
    });
  }
};

// Update examination data. Each record REPLACES its cell: duplicates are collapsed, a new
// (previously 0) cell is inserted, and 0 removes the cell. (Before, new cells were silently
// dropped and only the first duplicate row was overwritten with the summed value.)
exports.updateExaminationData = async (req, res) => {
  try {
    const { records, scope } = normalizeRecords(req.body && req.body.records, { exam: true });
    await transaction({
      lock: examLock(scope),
      onLockBusy: lockBusyError,
      steps: [
        finalLockStep(scope, 'Student Examination'),
        ...records.flatMap(replaceExamCellSteps),
        resultOrderStep(scope, records),
      ],
    });
    res.json({ success: true, message: 'Examination data updated successfully' });
  } catch (error) {
    sendError(res, error, 'Failed to update examination data');
  }
};

// Submit examination declaration
exports.submitExaminationDeclaration = async (req, res) => {
  try {
    const { dept_id, name, department, year, type, hod, degree_level, academic_year } = req.body;
    if (!dept_id || !name || !department || !year || !type || !hod || !degree_level || !academic_year) {
      return res.status(400).json({ success: false, message: 'All fields are required' });
    }
    // Check + replace as one transaction under the same lock as the data saves.
    const scope = { dept_id, academic_year, degree_level };
    await transaction({
      lock: examLock(scope),
      onLockBusy: lockBusyError,
      steps: [
        finalLockStep(scope, type),
        {
          sql: `DELETE FROM submitted_data WHERE dept_id = ? AND year = ? AND type = ? AND degree_level = ? AND academic_year = ?`,
          params: [dept_id, year, type, degree_level, academic_year],
        },
        {
          sql: `INSERT INTO submitted_data
                (dept_id, name, department, year, type, hod, degree_level, academic_year, submitted_at, status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
          params: [dept_id, name, department, year, type, hod, degree_level, academic_year, 'Completed'],
        },
      ],
    });
    res.json({ success: true, message: 'Examination declaration submitted successfully' });
  } catch (error) {
    sendError(res, error, 'Failed to submit declaration');
  }
};

// POST /student-examination/lock-declaration
exports.lockDeclaration = async (req, res) => {
  try {
    const { dept_id, year, type, degree_level, academic_year } = req.body;
    if (!dept_id || !year || !type || !degree_level || !academic_year) {
      return res.status(400).json({ success: false, message: 'dept_id, year, type, degree_level, and academic_year are required' });
    }
    // Same lock as the data saves: a save in progress finishes first, later saves see the lock.
    await transaction({
      lock: examLock({ dept_id, academic_year, degree_level }),
      onLockBusy: lockBusyError,
      steps: [{
        sql: `UPDATE submitted_data SET locked = 1 WHERE dept_id = ? AND year = ? AND type = ? AND degree_level = ? AND academic_year = ?`,
        params: [dept_id, year, type, degree_level, academic_year],
      }],
    });
    res.json({ success: true, message: 'Declaration locked successfully' });
  } catch (error) {
    sendError(res, error, 'Failed to lock declaration');
  }
};

// Check if declaration is locked and submitted
exports.getDeclarationLockStatus = async (req, res) => {
  try {
    const { deptId, year, type, degree_level, academic_year } = req.query;
    if (!deptId || !year || !type || !degree_level || !academic_year) {
      return res.status(400).json({ success: false, message: 'deptId, year, type, degree_level, and academic_year are required' });
    }
    const [rows] = await pool.query(
      `SELECT locked FROM submitted_data WHERE dept_id = ? AND year = ? AND type = ? AND degree_level = ? AND academic_year = ? ORDER BY submitted_at DESC LIMIT 1`,
      [deptId, year, type, degree_level, academic_year]
    );
    if (rows.length > 0 && rows[0].locked === 1) {
      return res.json({ success: true, locked: true });
    }
    res.json({ success: true, locked: false });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to check lock status', error: error.message });
  }
};

// Get examination year statuses
exports.getExaminationYearStatuses = async (req, res) => {
  try {
    const { deptId } = req.params;
    const { degree_level, academic_year } = req.query;
    const yearSlots = degree_level === 'UG' ? ['I Year', 'II Year', 'III Year'] : ['I Year', 'II Year'];
    if (!deptId || !degree_level || !academic_year) {
      return res.status(400).json({ success: false, message: 'Missing parameters' });
    }
    // A year is Completed only when all three result types have been entered
    // (before, one result type was enough).
    const [rows] = await pool.query(
      `SELECT year, COUNT(DISTINCT result_type) AS types
         FROM student_examination
        WHERE dept_id = ? AND degree_level = ? AND academic_year = ? AND result_type IN (?)
        GROUP BY year`,
      [deptId, degree_level, academic_year, RESULT_TYPES]
    );
    const typesByYear = {};
    rows.forEach(r => { typesByYear[r.year] = Number(r.types); });
    const result = yearSlots.map(year => ({
      year,
      status: typesByYear[year] === RESULT_TYPES.length ? 'Completed' : 'Incompleted'
    }));
    res.json({ success: true, statuses: result });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch year statuses' });
  }
};

