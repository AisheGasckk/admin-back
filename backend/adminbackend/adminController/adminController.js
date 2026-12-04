const { pool, transaction } = require('../../config/db');
const bcrypt = require('bcrypt');

// Fetch all admins (never includes passwords).
// Department and office screens only need academic_year, so they get no contact details.
exports.getAllAdmins = async (req, res) => {
  try {
    const isStaff = req.identity && req.identity.role === 'staff';
    const columns = isStaff ? 'id, username, email, name, mobile, role, academic_year' : 'id, role, academic_year';
    const [rows] = await pool.query(`SELECT ${columns} FROM admin`);
    res.json({ success: true, admins: rows });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch admins', error: error.message });
  }
};

// Fetch admin by ID (include password)
exports.getAdminById = async (req, res) => {
  try {
    const { id } = req.params;
    const [rows] = await pool.query('SELECT id, username, email, name, mobile, role, academic_year FROM admin WHERE id = ?', [id]);
    if (rows.length === 0) return res.status(404).json({ success: false, message: 'Admin not found' });
    res.json({ success: true, admin: rows[0] });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch admin', error: error.message });
  }
};

// Add a new admin (with password)
exports.addAdmin = async (req, res) => {
  try {
    const { username, email, name, mobile, role, password, academic_year } = req.body;
    if (!username || !email || !name || !mobile || !role || !password) {
      return res.status(400).json({ success: false, message: 'All fields including password are required' });
    }
    const [exists] = await pool.query('SELECT id FROM admin WHERE username = ? OR email = ?', [username, email]);
    if (exists.length > 0) {
      return res.status(409).json({ success: false, message: 'Username or Email already exists' });
    }
    const hashedPassword = await bcrypt.hash(password, 10); // Hash password
    const [result] = await pool.query(
      'INSERT INTO admin (username, email, name, mobile, role, password, academic_year) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [username, email, name, mobile, role, hashedPassword, academic_year]
    );

    if (result.affectedRows > 0) {
      res.json({ success: true, message: 'Admin added successfully' });
    } else {
      res.status(500).json({ success: false, message: 'Failed to add admin' });
    }
  } catch (error) {
    console.error('Error adding admin:', error);
    res.status(500).json({ success: false, message: 'An error occurred while adding the admin', error: error.message });
  }
};

// Update admin (optionally update password)
exports.updateAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    const { username, email, name, mobile, role, password, academic_year } = req.body;
    if (!username || !email || !name || !mobile || !role) {
      return res.status(400).json({ success: false, message: 'All fields except password are required' });
    }
    let query = 'UPDATE admin SET username = ?, email = ?, name = ?, mobile = ?, role = ?';
    let params = [username, email, name, mobile, role];
    if (password && password.trim() !== '') {
      const hashedPassword = await bcrypt.hash(password, 10); // Hash password
      query += ', password = ?';
      params.push(hashedPassword);
    }
    query += ', academic_year = ? WHERE id = ?';
    params.push(academic_year, id);

    const [result] = await pool.query(query, params);
    if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'Admin not found' });
    res.json({ success: true, message: 'Admin updated successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to update admin', error: error.message });
  }
};

// Delete admin
exports.deleteAdmin = async (req, res) => {
  try {
    const { id } = req.params;
    const [result] = await pool.query('DELETE FROM admin WHERE id = ?', [id]);
    if (result.affectedRows === 0) return res.status(404).json({ success: false, message: 'Admin not found' });
    res.json({ success: true, message: 'Admin deleted successfully' });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to delete admin', error: error.message });
  }
};

// Update academic year in department_users and office_users
exports.updateAcademicYearForAll = async (req, res) => {
  try {
    const { newAcademicYear } = req.body;
    if (!newAcademicYear) {
      return res.status(400).json({ success: false, message: 'New academic year is required' });
    }
    // All three groups move to the new year together, or none of them do (one all-or-nothing
    // transaction). Before, a failure halfway could leave departments on the new year while the
    // office and admin/principal stayed on the old one.
    await transaction({
      lock: 'academic-year-update',
      steps: [
        { sql: 'UPDATE department_users SET academic_year = ?', params: [newAcademicYear] },
        { sql: 'UPDATE office_users SET academic_year = ?', params: [newAcademicYear] },
        // Also update admin table so frontend shows the new year immediately
        { sql: 'UPDATE admin SET academic_year = ?', params: [newAcademicYear] },
      ],
      onLockBusy: () => Object.assign(new Error('busy'), { busy: true }),
    });

    res.json({ success: true, message: 'Academic year updated for all users' });
  } catch (error) {
    if (error.busy) {
      return res.status(409).json({ success: false, message: 'The academic year is already being updated. Please wait and try again.' });
    }
    console.error('updateAcademicYearForAll error:', error);
    res.status(500).json({ success: false, message: 'Failed to update academic year. Nothing was changed.' });
  }
};

// Admin login
exports.loginAdmin = async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password are required' });
    }
    const [rows] = await pool.query('SELECT * FROM admin WHERE username = ?', [username]);
    if (rows.length === 0) {
      return res.status(401).json({ success: false, message: 'Invalid username or password' });
    }
    const user = rows[0];
    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({ success: false, message: 'Invalid username or password' });
    }
    // Generate token and respond (token generation code should be here)
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to login', error: error.message });
  }
};
