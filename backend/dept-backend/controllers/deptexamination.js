const { pool } = require('../../config/db');
const { RESULT_TYPES, normalizeRecords, withNamedLock, isFinalSubmissionLocked, sendError, InputError } = require('./countUtils');

// Replace one exam cell (all rows matching its key, including legacy duplicates) with one row.
async function replaceExamCell(connection, r) {
  await connection.query(
    `DELETE FROM student_examination
      WHERE academic_year = ? AND dept_id = ? AND degree_level = ? AND year = ? AND result_type = ?
        AND category_id = ? AND subcategory_id = ? AND gender_id = ?`,
    [r.academic_year, r.dept_id, r.degree_level, r.year, r.result_type, r.category_id, r.subcategory_id, r.gender_id]
  );
  if (r.count > 0) {
    await connection.query(
      `INSERT INTO student_examination
         (academic_year, dept_id, category_id, subcategory_id, gender_id, count, year, result_type, degree_level, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'Completed')`,
      [r.academic_year, r.dept_id, r.category_id, r.subcategory_id, r.gender_id, r.count, r.year, r.result_type, r.degree_level]
    );
  }
}

// After writing, check Appeared >= Passed Out >= Above 60% for every cell this request touched.
// A comparison is only enforced once the other result type has been entered for this year.
async function assertResultOrder(connection, scope, records) {
  const [rows] = await connection.query(
    `SELECT result_type, category_id, subcategory_id, gender_id, SUM(count) AS n
       FROM student_examination
      WHERE dept_id = ? AND academic_year = ? AND degree_level = ? AND year = ?
      GROUP BY result_type, category_id, subcategory_id, gender_id`,
    [scope.dept_id, scope.academic_year, scope.degree_level, scope.year]
  );
  const present = new Set(rows.map(r => r.result_type));
  const val = (rt, r) => {
    const hit = rows.find(x => x.result_type === rt && x.category_id === r.category_id && x.subcategory_id === r.subcategory_id && x.gender_id === r.gender_id);
    return hit ? Number(hit.n) : 0;
  };
  const [APP, PASS, A60] = RESULT_TYPES;
  const problems = [];
  for (const r of records) {
    const a = val(APP, r), p = val(PASS, r), s = val(A60, r);
    if (present.has(APP) && present.has(PASS) && p > a) problems.push({ category_id: r.category_id, subcategory_id: r.subcategory_id, gender_id: r.gender_id, rule: 'Passed Out cannot be more than Appeared', appeared: a, passed: p });
    if (present.has(PASS) && present.has(A60) && s > p) problems.push({ category_id: r.category_id, subcategory_id: r.subcategory_id, gender_id: r.gender_id, rule: 'Above 60% cannot be more than Passed Out', passed: p, above60: s });
  }
  if (problems.length) {
    throw new InputError(`${problems[0].rule} (${problems.length} field${problems.length > 1 ? 's' : ''} wrong). Please check the numbers.`, 400, { code: 'RESULT_ORDER', problems });
  }
}

// Add examination data (first submission of one result type). Submitting the same result
// type again is refused (it used to INSERT a second copy and double the totals).
exports.addExaminationData = async (req, res) => {
  let connection;
  try {
    const { records, scope } = normalizeRecords(req.body && req.body.records, { exam: true });
    connection = await pool.getConnection();
    await withNamedLock(connection, `exam|${scope.dept_id}|${scope.academic_year}|${scope.degree_level}|${scope.year}`, async () => {
      await connection.beginTransaction();
      try {
        if (await isFinalSubmissionLocked(connection, scope, 'Student Examination')) {
          throw new InputError('Final submission is locked for this academic year. Ask the Admin to unlock it.', 423);
        }
        const [existing] = await connection.query(
          `SELECT COUNT(*) AS n FROM student_examination
            WHERE dept_id = ? AND academic_year = ? AND degree_level = ? AND year = ? AND result_type = ?`,
          [scope.dept_id, scope.academic_year, scope.degree_level, scope.year, scope.result_type]
        );
        if (Number(existing[0].n) > 0) {
          throw new InputError(
            `"${scope.result_type}" for ${scope.year} ${scope.academic_year} (${scope.degree_level}) is already saved. Use Edit to change it.`,
            409,
            { code: 'ALREADY_SUBMITTED' }
          );
        }
        for (const r of records) {
          if (r.count > 0) await replaceExamCell(connection, r);
        }
        await assertResultOrder(connection, scope, records);
        await connection.commit();
      } catch (e) {
        await connection.rollback();
        throw e;
      }
    });
    res.json({ success: true, message: 'Examination data added successfully' });
  } catch (error) {
    sendError(res, error, 'Failed to add examination data');
  } finally {
    if (connection) connection.release();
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
  let connection;
  try {
    const { records, scope } = normalizeRecords(req.body && req.body.records, { exam: true });
    connection = await pool.getConnection();
    await withNamedLock(connection, `exam|${scope.dept_id}|${scope.academic_year}|${scope.degree_level}|${scope.year}`, async () => {
      await connection.beginTransaction();
      try {
        if (await isFinalSubmissionLocked(connection, scope, 'Student Examination')) {
          throw new InputError('Final submission is locked for this academic year. Ask the Admin to unlock it.', 423);
        }
        for (const r of records) await replaceExamCell(connection, r);
        await assertResultOrder(connection, scope, records);
        await connection.commit();
      } catch (e) {
        await connection.rollback();
        throw e;
      }
    });
    res.json({ success: true, message: 'Examination data updated successfully' });
  } catch (error) {
    sendError(res, error, 'Failed to update examination data');
  } finally {
    if (connection) connection.release();
  }
};

// Submit examination declaration
exports.submitExaminationDeclaration = async (req, res) => {
  try {
    const { dept_id, name, department, year, type, hod, degree_level, academic_year } = req.body;
    if (!dept_id || !name || !department || !year || !type || !hod || !degree_level || !academic_year) {
      return res.status(400).json({ success: false, message: 'All fields are required' });
    }
    if (await isFinalSubmissionLocked(pool, { dept_id, academic_year, degree_level }, type)) {
      return res.status(423).json({ success: false, message: 'Final submission is already locked. Ask the Admin to unlock it.' });
    }
    // Delete previous submission for this dept/year/type/degree_level/academic_year
    await pool.query(
      `DELETE FROM submitted_data WHERE dept_id = ? AND year = ? AND type = ? AND degree_level = ? AND academic_year = ?`,
      [dept_id, year, type, degree_level, academic_year]
    );
    // Insert new submission
    await pool.query(
      `INSERT INTO submitted_data 
       (dept_id, name, department, year, type, hod, degree_level, academic_year, submitted_at, status) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
      [dept_id, name, department, year, type, hod, degree_level, academic_year, 'Completed']
    );
    res.json({ success: true, message: 'Examination declaration submitted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to submit declaration', error: error.message });
  }
};

// POST /student-examination/lock-declaration
exports.lockDeclaration = async (req, res) => {
  try {
    const { dept_id, year, type, degree_level, academic_year } = req.body;
    if (!dept_id || !year || !type || !degree_level || !academic_year) {
      return res.status(400).json({ success: false, message: 'dept_id, year, type, degree_level, and academic_year are required' });
    }
    await pool.query(
      `UPDATE submitted_data SET locked = 1 WHERE dept_id = ? AND year = ? AND type = ? AND degree_level = ? AND academic_year = ?`,
      [dept_id, year, type, degree_level, academic_year]
    );
    res.json({ success: true, message: 'Declaration locked successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to lock declaration', error: error.message });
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

