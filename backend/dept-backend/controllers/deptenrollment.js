async function recalculateEnrollmentYearStatuses(dept_id, academic_year, degree_level) {
  const yearSlots = ['I Year', 'II Year', 'III Year'];
  for (const year of yearSlots) {
    const [rows] = await pool.query(
      `SELECT COUNT(*) as cnt FROM student_enrollment WHERE dept_id = ? AND academic_year = ? AND degree_level = ? AND year = ?`,
      [dept_id, academic_year, degree_level, year]
    );
    const status = (rows[0].cnt > 0) ? 'Completed' : 'Incompleted';
    await pool.query(
      `UPDATE student_enrollment SET status = ? WHERE dept_id = ? AND academic_year = ? AND degree_level = ? AND year = ?`,
      [status, dept_id, academic_year, degree_level, year]
    );
  }
}

const { pool } = require('../../config/db');
const nodemailer = require('nodemailer');

// Create email transporter function (if needed for enrollment)
const createTransporter = () => {
  return nodemailer.createTransport({
    service: 'gmail',
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
    tls: {
      rejectUnauthorized: false,
    },
  });
};

const { normalizeRecords, withNamedLock, isFinalSubmissionLocked, sendError, InputError } = require('./countUtils');

// Replace one cell (all rows that match its key, including legacy duplicates) with a single row.
async function replaceEnrollmentCell(connection, r) {
  await connection.query(
    `DELETE FROM student_enrollment
      WHERE academic_year = ? AND dept_id = ? AND degree_level = ? AND year = ?
        AND category_id = ? AND subcategory_id = ? AND gender_id = ?`,
    [r.academic_year, r.dept_id, r.degree_level, r.year, r.category_id, r.subcategory_id, r.gender_id]
  );
  if (r.count > 0) {
    await connection.query(
      `INSERT INTO student_enrollment
         (academic_year, dept_id, category_id, subcategory_id, gender_id, count, year, degree_level, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Completed')`,
      [r.academic_year, r.dept_id, r.category_id, r.subcategory_id, r.gender_id, r.count, r.year, r.degree_level]
    );
  }
}

// Add enrollment data (first submission of one year). A year can be submitted only once;
// later changes must go through Edit (updateEnrollmentData). Submitting again used to
// INSERT a second copy of every row and double all totals.
exports.addEnrollmentData = async (req, res) => {
  let connection;
  try {
    const { records, scope } = normalizeRecords(req.body && req.body.records);
    connection = await pool.getConnection();
    await withNamedLock(connection, `enr|${scope.dept_id}|${scope.academic_year}|${scope.degree_level}|${scope.year}`, async () => {
      await connection.beginTransaction();
      try {
        if (await isFinalSubmissionLocked(connection, scope, 'Student Enrollment')) {
          throw new InputError('Final submission is locked for this academic year. Ask the Admin to unlock it.', 423);
        }
        const [existing] = await connection.query(
          `SELECT COUNT(*) AS n FROM student_enrollment
            WHERE dept_id = ? AND academic_year = ? AND degree_level = ? AND year = ?`,
          [scope.dept_id, scope.academic_year, scope.degree_level, scope.year]
        );
        if (Number(existing[0].n) > 0) {
          throw new InputError(
            `${scope.year} enrollment for ${scope.academic_year} (${scope.degree_level}) is already saved. Use Edit to change it.`,
            409,
            { code: 'ALREADY_SUBMITTED' }
          );
        }
        for (const r of records) {
          if (r.count > 0) await replaceEnrollmentCell(connection, r);
        }
        await connection.commit();
      } catch (e) {
        await connection.rollback();
        throw e;
      }
    });
    res.json({ success: true, message: 'Enrollment data added successfully' });
  } catch (error) {
    sendError(res, error, 'Failed to add enrollment data');
  } finally {
    if (connection) connection.release();
  }
};

// Update student enrollment data. Each record REPLACES its cell (all matching rows),
// so legacy duplicate rows are collapsed and a count of 0 removes the cell.
exports.updateEnrollmentData = async (req, res) => {
  let connection;
  try {
    const { records, scope } = normalizeRecords(req.body && req.body.records);
    connection = await pool.getConnection();
    await withNamedLock(connection, `enr|${scope.dept_id}|${scope.academic_year}|${scope.degree_level}|${scope.year}`, async () => {
      await connection.beginTransaction();
      try {
        if (await isFinalSubmissionLocked(connection, scope, 'Student Enrollment')) {
          throw new InputError('Final submission is locked for this academic year. Ask the Admin to unlock it.', 423);
        }
        for (const r of records) await replaceEnrollmentCell(connection, r);
        await connection.commit();
      } catch (e) {
        await connection.rollback();
        throw e;
      }
    });
    res.json({ success: true, message: 'Enrollment data updated successfully' });
  } catch (error) {
    sendError(res, error, 'Failed to update enrollment data');
  } finally {
    if (connection) connection.release();
  }
};

// Modify getStudentDetails query to properly aggregate by gender
exports.getStudentDetails = async (req, res) => {
  try {
    const { deptId } = req.params;
    
    const [rows] = await pool.query(
      `SELECT 
        sd.academic_year,
        sd.year,
        sd.degree_level,
        c.name as category,
        sc.name as subcategory,
        MAX(sd.status) as status,
        SUM(CASE WHEN g.name = 'Male' THEN sd.count ELSE 0 END) as male_count,
        SUM(CASE WHEN g.name = 'Female' THEN sd.count ELSE 0 END) as female_count,
        SUM(CASE WHEN g.name = 'Transgender' THEN sd.count ELSE 0 END) as transgender_count
      FROM student_enrollment sd
      JOIN category_master c ON sd.category_id = c.id
      JOIN category_master sc ON sd.subcategory_id = sc.id
      JOIN gender_master g ON sd.gender_id = g.id
      WHERE sd.dept_id = ?
      GROUP BY 
        sd.academic_year, 
        sd.year, 
        sd.degree_level,
        c.name,
        sc.name
      ORDER BY sd.academic_year DESC, sd.year ASC, sd.degree_level ASC`,
      [deptId]
    );

    res.json({
      success: true,
      details: rows || []
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Failed to fetch student details'
    });
  }
};
// Update status for all enrollment records for a dept and year
exports.updateEnrollmentStatus = async (req, res) => {
  try {
    const { dept_id, year, status } = req.body;
    if (!dept_id || !year || !status) {
      return res.status(400).json({ success: false, message: 'dept_id, year, and status are required' });
    }
    // Only allow 'Completed' or 'Incompleted' as status
    const allowed = ['Completed', 'Incompleted'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status value' });
    }
    await pool.query(
      'UPDATE student_enrollment SET status = ? WHERE dept_id = ? AND year = ?',
      [status, dept_id, year]
    );
    res.json({ success: true, message: `Status updated to ${status}` });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update status', error: error.message });
  }
};

// Delete enrollment records by year and subcategories
exports.deleteEnrollmentByYear = async (req, res) => {
  try {
    const { dept_id, year, subcategories, academic_year, degree_level } = req.body;
    if (!dept_id || !year || !Array.isArray(subcategories) || !subcategories.length || !academic_year || !degree_level) {
      return res.status(400).json({ success: false, message: 'dept_id, year, subcategories, academic_year and degree_level are required' });
    }
    await pool.query(
      `DELETE FROM student_enrollment
        WHERE dept_id = ? AND year = ? AND academic_year = ? AND degree_level = ? AND subcategory_id IN (?)`,
      [dept_id, year, academic_year, degree_level, subcategories]
    );
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to delete enrollment data' });
  }
};

// Submit enrollment declaration
exports.submitEnrollmentDeclaration = async (req, res) => {
  try {
    const { dept_id, name, department, year, type, hod, degree_level, academic_year } = req.body;
    if (!dept_id || !name || !department || !year || !type || !hod || !degree_level || !academic_year) {
      return res.status(400).json({ success: false, message: 'All fields are required' });
    }
    // A locked final submission must not be silently replaced (re-posting used to delete
    // the locked row and insert an unlocked one).
    if (await isFinalSubmissionLocked(pool, { dept_id, academic_year, degree_level }, type)) {
      return res.status(423).json({ success: false, message: 'Final submission is already locked. Ask the Admin to unlock it.' });
    }
    // Delete previous (unlocked) submission for this dept/year/type/degree_level/academic_year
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
    res.json({ success: true, message: 'Enrollment declaration submitted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to submit enrollment declaration', error: error.message });
  }
};

// POST /student-enrollment/lock-declaration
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
    let query, params;
    query = `SELECT locked FROM submitted_data WHERE dept_id = ? AND year = ? AND type = ? AND degree_level = ? AND academic_year = ? ORDER BY submitted_at DESC LIMIT 1`;
    params = [deptId, year, type, degree_level, academic_year];
    const [rows] = await pool.query(query, params);
    if (rows.length > 0 && rows[0].locked === 1) {
      return res.json({ success: true, locked: true });
    }
    res.json({ success: true, locked: false });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to check lock status', error: error.message });
  }
};


// Get allowed degree levels for a department
exports.getAllowedDegreeLevels = async (req, res) => {
  try {
    const { deptId } = req.params;
    if (!deptId) {
      return res.status(400).json({ success: false, message: 'Department ID is required' });
    }
    // Query all unique degree levels for this department
    const [rows] = await pool.query(
      `SELECT DISTINCT degree_level FROM department_users WHERE dept_id = ?`,
      [deptId]
    );
    const degreeLevels = rows.map(r => r.degree_level).filter(Boolean);
    res.json({ success: true, degree_levels: degreeLevels });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch degree levels', error: error.message });
  }
};