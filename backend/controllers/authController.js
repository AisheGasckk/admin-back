const { pool, executeQuery } = require('../config/db');
const nodemailer = require('nodemailer');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { issueOtp, checkOtp, consumeOtp, sendInBackground, passwordChangedHtml, normEmail } = require('../utils/otp');

// Update the createTransporter function
const createTransporter = () => {
  return nodemailer.createTransport({
    service: 'gmail',
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    },
    tls: {
      rejectUnauthorized: false
    }
  });
};

exports.login = async (req, res) => {
  try {
    const { username, password } = req.body;

    // Validate input
    if (!username || !password) {
      return res.status(400).json({
        success: false,
        message: 'Username and password are required'
      });
    }

    // Get user from database with retry logic
    const [rows] = await executeQuery(
      'SELECT * FROM admin WHERE username = ?',
      [username]
    );

    if (rows.length === 0) {
      return res.status(401).json({
        success: false,
        message: 'Invalid username or password'
      });
    }

    const user = rows[0];

    // Use bcrypt.compare to check password
    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({
        success: false,
        message: 'Invalid username or password'
      });
    }

    // The principal has a separate portal and must not get an admin (Nodel) session.
    if (String(user.role || '').toLowerCase() === 'principle') {
      return res.status(403).json({
        success: false,
        message: 'Please use the Principal login.'
      });
    }

    // Generate JWT token
    const token = jwt.sign(
      { id: user.id, username: user.username, role: 'admin' },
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
        email: user.email
      }
    });

  } catch (error) {
    console.error('Login error:', error);
    
    // Handle specific database connection errors
    if (error.code === 'ETIMEDOUT') {
      return res.status(503).json({
        success: false,
        message: 'Database connection timeout. Please try again in a moment.'
      });
    }
    
    if (error.code === 'ECONNREFUSED') {
      return res.status(503).json({
        success: false,
        message: 'Database server is currently unavailable. Please try again later.'
      });
    }
    
    res.status(500).json({
      success: false,
      message: 'An error occurred during login'
    });
  }
};

// Send OTP to admin email (email only)
exports.forgotPassword = async (req, res) => {
  try {
    const email = normEmail(req.body.email);
    if (!email) return res.status(400).json({ success: false, message: 'Email is required' });

    const [rows] = await pool.query('SELECT * FROM admin WHERE email = ?', [email]);
    const user = rows[0];
    if (!user) return res.status(404).json({ success: false, message: 'No account found' });

    // Generate OTP (secure, rate-limited, cancels older codes)
    const issued = await issueOtp(email);
    if (!issued.ok) return res.status(issued.status).json({ success: false, message: issued.message });
    const otp = issued.otp;

    // Mask email for UI
    const maskedEmail = email.replace(/(.{2})(.*)(@.*)/, '$1***$3');

    // Send OTP email (branded layout)
    const transporter = createTransporter();
    await transporter.sendMail({
      from: `"GASCKK AISHE PORTAL" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: 'GASCKK AISHE PORTAL - Password Reset Code',
      html: `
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
        </div>
      `
    });

    res.json({ success: true, message: 'Reset code sent successfully', maskedEmail });
  } catch (error) {
    console.error('forgotPassword error:', error);
    res.status(500).json({ success: false, message: 'Failed to send reset code' });
  }
};

// Verify OTP: Checks if OTP is valid but does NOT mark it as used
exports.verifyOtp = async (req, res) => {
  try {
    const { email, otp } = req.body;
    if (!email || !otp) return res.status(400).json({ success: false, message: 'Email and OTP are required' });

    const check = await checkOtp(email, otp);
    if (!check.ok) {
      return res.status(check.status).json({ success: false, message: check.message });
    }

    // OTP is valid, allow frontend to proceed. DO NOT mark as used here.
    res.json({ success: true, message: 'OTP verified' });
  } catch (error) {
    console.error('verifyOtp error:', error);
    res.status(500).json({ success: false, message: 'Failed to verify OTP' });
  }
};

// Reset password: Re-verifies OTP, resets password, THEN marks OTP as used
exports.resetPassword = async (req, res) => {
  try {
    let { email, otp, newPassword } = req.body;
    email = email ? String(email).trim().toLowerCase() : '';
    otp = otp ? String(otp).trim() : '';
    newPassword = newPassword ? String(newPassword) : '';

    if (!email || !otp || !newPassword) {
      return res.status(400).json({ success: false, message: 'Email, OTP and new password are required' });
    }
    if (newPassword.length < 8) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters' });
    }

    // Re-verify the OTP to ensure it's still valid and unused
    const check = await checkOtp(email, otp);
    if (!check.ok) {
      return res.status(check.status).json({ success: false, message: check.message });
    }
    const resetId = check.resetId;

    // Update password
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    const [result] = await pool.query('UPDATE admin SET password = ? WHERE email = ?', [hashedPassword, email]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Account not found' });
    }

    // NOW, mark the OTP as used so it cannot be reused
    await consumeOtp(email, resetId);

    // Get username for confirmation email
    const [userRows] = await pool.query('SELECT username, name FROM admin WHERE email = ?', [email]);
    const user = userRows[0] || {};

    // Confirmation email (no password inside), sent in the background so a mail
    // problem never reports an error for a password that was already changed.
    sendInBackground('admin password-changed', () => createTransporter().sendMail({
      from: `"GASCKK AISHE PORTAL" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: 'GASCKK AISHE PORTAL - Password Changed',
      html: passwordChangedHtml(user.name, user.username)
    }));

    res.json({ success: true, message: 'Password reset successfully.' });
  } catch (error) {
    console.error('resetPassword error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset password' });
  }
};
