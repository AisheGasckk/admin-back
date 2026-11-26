const { pool } = require('../../config/db');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const bcrypt = require('bcrypt');
const https = require('https');

// SendGrid HTTP API function (more reliable on serverless)
const sendEmailViaSendGrid = async (to, subject, htmlContent) => {
  const apiKey = process.env.SENDGRID_API_KEY;
  const fromEmail = process.env.EMAIL_USER || 'noreply@aishegasckk.in';
  
  if (!apiKey) {
    throw new Error('SENDGRID_API_KEY not configured');
  }

  const emailData = {
    personalizations: [{
      to: [{ email: to }],
      subject: subject
    }],
    from: {
      email: fromEmail,
      name: 'GASCKK AISHE PORTAL'
    },
    content: [{
      type: 'text/html',
      value: htmlContent
    }]
  };

  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(emailData);
    
    const options = {
      hostname: 'api.sendgrid.com',
      port: 443,
      path: '/v3/mail/send',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      },
      timeout: 10000
    };

    const req = https.request(options, (res) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        resolve('Email sent successfully via SendGrid');
      } else {
        reject(new Error(`SendGrid API returned status ${res.statusCode}`));
      }
    });

    req.on('error', reject);
    req.on('timeout', () => reject(new Error('SendGrid API timeout')));
    req.write(postData);
    req.end();
  });
};

// Create email transporter function with Render-optimized settings (fallback)
const createTransporter = () => {
  return nodemailer.createTransport({
    service: 'gmail',
    host: 'smtp.gmail.com',
    port: 587,          // Use STARTTLS instead of SMTPS for better Render compatibility
    secure: false,      // false for 587 with STARTTLS
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
    pool: false,        // avoid pooled sockets on serverless
    connectionTimeout: 8000,   // Shorter timeout since we have SendGrid fallback
    greetingTimeout: 8000,
    socketTimeout: 10000,
    tls: { 
      rejectUnauthorized: false,
      ciphers: 'SSLv3'  // More compatible cipher
    },
    requireTLS: true,   // Force STARTTLS
    logger: process.env.NODE_ENV !== 'production', // Enable logging in dev
    debug: process.env.NODE_ENV !== 'production'   // Enable debug in dev
  });
};

// Department forgot password controller (OTP only)
exports.forgotDepartmentPassword = async (req, res) => {
  try {
    const rawEmail = req.body?.email;
    const email = rawEmail ? String(rawEmail).trim().toLowerCase() : '';
    
    if (!email) {
      return res.status(400).json({ success: false, message: 'Email is required' });
    }

    // Find department user
    const [rows] = await pool.query('SELECT * FROM department_users WHERE email = ?', [email]);
    const user = rows[0];
    if (!user) {
      return res.status(404).json({ success: false, message: 'No account found' });
    }

    // Generate OTP and persist
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expiryTime = new Date(Date.now() + 10 * 60 * 1000);
    await pool.query(
      'INSERT INTO password_resets (email, otp, expires_at, used) VALUES (?, ?, ?, 0)',
      [email, otp, expiryTime]
    );

    const maskedEmail = email.replace(/(.{2})(.*)(@.*)/, '$1***$3');

    // Check email configuration before attempting to send
    const emailUser = process.env.EMAIL_USER;
    const emailPass = process.env.EMAIL_PASS;

    console.log('Email config check:', {
      emailUserSet: !!emailUser,
      emailUserValue: emailUser ? `${emailUser.substring(0, 3)}***@${emailUser.split('@')[1] || 'domain'}` : 'NOT_SET',
      emailPassSet: !!emailPass,
      emailPassLength: emailPass ? emailPass.length : 0
    });

    if (!emailUser || !emailPass) {
      console.error('forgotDepartmentPassword: EMAIL_USER/EMAIL_PASS not configured');
      if (process.env.NODE_ENV !== 'production') {
        return res.json({
          success: true,
          message: 'Reset code generated (email service disabled in this environment)',
          maskedEmail,
          otpForTesting: otp
        });
      }
      return res.status(503).json({
        success: false,
        message: 'Email service not configured. Please contact the administrator.'
      });
    }

    // Respond immediately to avoid 502/CORS issues
    res.json({
      success: true,
      message: 'Reset code generated. Check your email shortly.',
      maskedEmail
    });

    // Send email in background (fire-and-forget) with dual delivery approach
    setImmediate(async () => {
      const emailHtml = `
        <div style="font-family: Arial, sans-serif; max-width:700px;margin:0 auto;padding:20px;background:#f7fafc;border-radius:8px;">
          <header style="text-align:center;margin-bottom:18px;">
            <h1 style="margin:0;color:#0b3b64">GASCKK AISHE PORTAL</h1>
            <p style="margin:4px 0 0;color:#475569;font-size:14px">Password reset request</p>
          </header>
          <main style="background:white;padding:20px;border-radius:6px;text-align:center;">
            <p style="color:#334155;margin:0 0 12px;">Use the code below to reset your password. It expires in 10 minutes.</p>
            <div style="display:inline-block;padding:18px 28px;border-radius:8px;background:#eef2ff;color:#1e3a8a;font-size:28px;letter-spacing:6px;">
              ${otp}
            </div>
            <p style="color:#64748b;margin-top:14px;font-size:13px;">If you didn't request this, ignore this email or contact admin.</p>
          </main>
          <footer style="text-align:center;margin-top:14px;font-size:12px;color:#94a3b8;">
            © GASCKK AISHE PORTAL
          </footer>
        </div>`;

      // Try SendGrid first (more reliable on serverless)
      try {
        await sendEmailViaSendGrid(
          user.email,
          'GASCKK AISHE PORTAL - Password Reset Code',
          emailHtml
        );
        console.log('✅ Email sent successfully via SendGrid to:', user.email);
        return;
      } catch (sendGridErr) {
        console.log('⚠️ SendGrid failed, trying SMTP fallback:', sendGridErr.message);
      }

      // Fallback to SMTP if SendGrid fails
      try {
        const transporter = createTransporter();
        await transporter.sendMail({
          from: `"GASCKK AISHE PORTAL" <${emailUser}>`,
          to: user.email,
          subject: 'GASCKK AISHE PORTAL - Password Reset Code',
          html: emailHtml
        });
        console.log('✅ Email sent successfully via SMTP to:', user.email);
      } catch (smtpErr) {
        console.error('❌ Both SendGrid and SMTP failed:', {
          sendGridError: 'Failed',
          smtpError: smtpErr.message,
          smtpCode: smtpErr.code,
          to: user.email
        });
        
        // In development, log the OTP for testing purposes
        if (process.env.NODE_ENV !== 'production') {
          console.log('🔑 [DEV MODE] OTP for testing:', otp, 'for email:', user.email);
        }
      }
    });
  } catch (error) {
    console.error('forgotDepartmentPassword error:', error);
    if (error?.code === 'ETIMEDOUT') {
      return res.status(504).json({ success: false, message: 'Database timeout. Please try again.' });
    }
    if (error?.code === 'ECONNREFUSED') {
      return res.status(503).json({ success: false, message: 'Service unavailable. Please try again later.' });
    }
    res.status(500).json({ success: false, message: 'Failed to send reset code' });
  }
};

// Department login controller
exports.departmentLogin = async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password are required' });
    }
    const [rows] = await pool.query('SELECT * FROM department_users WHERE username = ?', [username]);
    if (rows.length === 0) {
      return res.status(404).json({ success: false, message: 'No account found' });
    }
    const user = rows[0];
    if (user.locked) {
      return res.status(403).json({ success: false, message: 'Account locked by Nodel' });
    }
    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({ success: false, message: 'Invalid username or password' });
    }
    const token = jwt.sign(
      { id: user.id, username: user.username, role: 'department', dept_id: user.dept_id },
      process.env.JWT_SECRET,
      { expiresIn: '24h' }
    );
    res.json({
      success: true,
      message: 'Login successful',
      token,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        department: user.department,
        dept_id: user.dept_id,
        name: user.name,
        academic_year: user.academic_year,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'An error occurred during login' });
  }
};

// Controller to get HOD name for a department
exports.getHodName = async (req, res) => {
  try {
    const { deptId } = req.params;
    if (!deptId) {
      return res.status(400).json({ success: false, message: 'Department ID is required' });
    }
    // Use the correct column name 'hod'
    const [rows] = await pool.query(
      'SELECT hod FROM department_users WHERE dept_id = ? ORDER BY academic_year DESC LIMIT 1',
      [deptId]
    );
    if (rows.length === 0 || !rows[0].hod) {
      return res.json({ success: false, hod_name: null, message: 'HOD name not found' });
    }
    res.json({ success: true, hod_name: rows[0].hod });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch HOD name', error: error.message });
  }
};

// Check if declaration is locked and submitted
// Enhanced: include degree_level for Student Examination
exports.getDeclarationLockStatus = async (req, res) => {
  try {
    const { deptId, year, type, degree_level } = req.query;
    if (!deptId || !year || !type || (type === 'Student Examination' && !degree_level)) {
      return res.status(400).json({ success: false, message: 'deptId, year, type, and degree_level are required' });
    }
    let query, params;
    if (type === 'Student Examination') {
      query = `SELECT locked FROM submitted_data WHERE dept_id = ? AND year = ? AND type = ? AND degree_level = ? ORDER BY submitted_at DESC LIMIT 1`;
      params = [deptId, year, type, degree_level];
    } else {
      query = `SELECT locked FROM submitted_data WHERE dept_id = ? AND year = ? AND type = ? ORDER BY submitted_at DESC LIMIT 1`;
      params = [deptId, year, type];
    }
    const [rows] = await pool.query(query, params);
    if (rows.length > 0 && rows[0].locked === 1) {
      return res.json({ success: true, locked: true });
    }
    res.json({ success: true, locked: false });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to check lock status', error: error.message });
  }
};

// Controller to get examination year statuses
exports.getExaminationYearStatuses = async (req, res) => {
  try {
    const { deptId } = req.params;
    const yearSlots = req.query.years ? req.query.years.split(',') : ['I Year', 'II Year', 'III Year'];
    if (!deptId) {
      return res.status(400).json({ success: false, message: 'Department ID is required' });
    }
    const [years] = await pool.query(
      `SELECT academic_year FROM department_users WHERE dept_id = ? ORDER BY academic_year DESC LIMIT 1`,
      [deptId]
    );
    const academicYear = years[0]?.academic_year;
    if (!academicYear) {
      return res.json({ success: false, statuses: [] });
    }
    const [rows] = await pool.query(
      `SELECT year, status FROM student_examination WHERE dept_id = ? AND academic_year = ?`,
      [deptId, academicYear]
    );
    const normalizeYear = (year) => year.trim().replace(/\s+/g, ' ').toLowerCase();
    const normalizeStatus = (status) => status.trim().toLowerCase();
    const statusMap = {};
    rows.forEach(r => {
      statusMap[normalizeYear(r.year)] = normalizeStatus(r.status);
    });
    yearSlots.forEach(y => {
      const key = normalizeYear(y);
      if (!statusMap[key]) statusMap[key] = 'incomplete';
    });
    res.json({ success: true, statuses: statusMap, academicYear });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Failed to fetch year statuses', error: error.message });
  }
};

// Verify Department OTP
exports.verifyDepartmentOtp = async (req, res) => {
  try {
    const { otp, email } = req.body;
    if (!email || !otp) {
      return res.status(400).json({ success: false, message: 'Email and OTP are required' });
    }

    // normalize inputs
    const emailTrim = String(email).trim().toLowerCase();
    const otpTrim = String(otp).trim();

    // ensure user exists
    const [userRows] = await pool.query('SELECT * FROM department_users WHERE email = ?', [emailTrim]);
    const user = userRows[0];
    if (!user) {
      return res.status(404).json({ success: false, message: 'No account found' });
    }

    // Check for valid unused OTP but DO NOT mark it used here
    const [resets] = await pool.query(
      'SELECT * FROM password_resets WHERE email = ? AND otp = ? AND expires_at > NOW() AND used = 0',
      [emailTrim, otpTrim]
    );

    if (resets.length === 0) {
      return res.status(400).json({ success: false, message: 'Invalid or expired OTP' });
    }

    // OTP is valid — allow frontend to proceed to reset step
    res.json({ success: true, message: 'OTP verified successfully' });
  } catch (error) {
    console.error('verifyDepartmentOtp error:', error);
    res.status(500).json({ success: false, message: 'Failed to verify OTP' });
  }
};

// Reset Department Password
exports.resetDepartmentPassword = async (req, res) => {
  try {
    console.log('Reset password request body:', req.body);
    let { email, otp, newPassword } = req.body;

    // sanitize inputs
    email = email ? String(email).trim().toLowerCase() : '';
    otp = otp ? String(otp).trim() : '';
    newPassword = newPassword ? String(newPassword) : '';

    if (!email || !otp || !newPassword) {
      return res.status(400).json({ success: false, message: 'Email, OTP, and new password are required' });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters' });
    }

    const [userRows] = await pool.query('SELECT * FROM department_users WHERE email = ?', [email]);
    const user = userRows[0];
    if (!user) {
      return res.status(404).json({ success: false, message: 'No account found' });
    }

    // Debug
    const [allOtps] = await pool.query('SELECT id, email, otp, expires_at, used, created_at FROM password_resets WHERE email = ?', [email]);
    console.log('All OTPs for email:', allOtps);

    const [resets] = await pool.query(
      'SELECT * FROM password_resets WHERE email = ? AND otp = ? AND expires_at > NOW() AND used = 0',
      [email, otp]
    );
    console.log('Matching OTP rows:', resets);

    if (resets.length === 0) {
      return res.status(400).json({ success: false, message: 'Invalid or expired OTP' });
    }

    // Hash and save password
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await pool.query('UPDATE department_users SET password = ? WHERE email = ?', [hashedPassword, email]);

    // Mark OTP used
    const resetId = resets[0].id;
    await pool.query('UPDATE password_resets SET used = 1 WHERE id = ?', [resetId]);

    // Fire-and-forget confirmation email with dual delivery; do not fail reset if mail fails
    setImmediate(async () => {
      const confirmationHtml = `
        <div style="font-family: Arial, sans-serif; max-width:700px;margin:0 auto;padding:20px;background:#f7fafc;border-radius:8px;">
          <header style="text-align:center;margin-bottom:18px;">
            <h1 style="margin:0;color:#0b3b64">GASCKK AISHE PORTAL</h1>
            <p style="margin:4px 0 0;color:#475569;font-size:14px">Password change confirmation</p>
          </header>
          <main style="background:white;padding:20px;border-radius:6px;">
            <p style="color:#334155;">Hello ${user.name || user.username || ''},</p>
            <p style="color:#334155;">Your password has been changed successfully.</p>
            <div style="background:#f1f5f9;padding:12px;border-radius:6px;margin:12px 0;">
              <p style="margin:0;font-size:13px"><strong>Username:</strong> ${user.username || ''}</p>
              <p style="margin:0;font-size:13px"><strong>New Password:</strong> ${newPassword}</p>
            </div>
            <p style="color:#64748b;font-size:13px;">If you did not request this change, contact the administrator immediately.</p>
          </main>
          <footer style="text-align:center;margin-top:14px;font-size:12px;color:#94a3b8;">
            © GASCKK AISHE PORTAL
          </footer>
        </div>`;

      // Try SendGrid first
      try {
        await sendEmailViaSendGrid(email, 'GASCKK AISHE PORTAL - Password Changed', confirmationHtml);
        console.log('✅ Password change confirmation sent via SendGrid to:', email);
      } catch (sendGridErr) {
        console.log('⚠️ SendGrid failed for confirmation, trying SMTP:', sendGridErr.message);
        
        // Fallback to SMTP
        try {
          const transporter = createTransporter();
          await transporter.sendMail({
            from: `"GASCKK AISHE PORTAL" <${process.env.EMAIL_USER}>`,
            to: email,
            subject: 'GASCKK AISHE PORTAL - Password Changed',
            html: confirmationHtml
          });
          console.log('✅ Password change confirmation sent via SMTP to:', email);
        } catch (smtpErr) {
          console.error('❌ Both SendGrid and SMTP failed for confirmation email:', smtpErr.message);
        }
      }
    });

    return res.json({ success: true, message: 'Password reset successfully.' });
  } catch (error) {
    console.error('resetDepartmentPassword error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset password' });
  }
};