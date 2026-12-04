const { pool } = require('../../config/db');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const bcrypt = require('bcrypt');
const { issueOtp, checkOtp, consumeOtp, sendInBackground, passwordChangedHtml } = require('../../utils/otp');

// Create email transporter function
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

// Office forgot password controller
exports.forgotOfficePassword = async (req, res) => {
  try {
    const emailRaw = req.body.email;
    if (!emailRaw) return res.status(400).json({ success: false, message: 'Email is required' });
    const email = String(emailRaw).trim().toLowerCase();

    const [rows] = await pool.query('SELECT * FROM office_users WHERE email = ?', [email]);
    const user = rows[0];
    if (!user) return res.status(404).json({ success: false, message: 'No account found' });

    // generate otp (secure, rate-limited, cancels older codes)
    const issued = await issueOtp(email);
    if (!issued.ok) return res.status(issued.status).json({ success: false, message: issued.message });
    const otp = issued.otp;

    const maskedEmail = email.replace(/(.{2})(.*)(@.*)/, '$1***$3');

    // send OTP email
    const transporter = createTransporter();
    await transporter.sendMail({
      from: `"GASCKK AISHE PORTAL" <${process.env.EMAIL_USER}>`,
      to: user.email,
      subject: 'GASCKK AISHE PORTAL - Password Reset Code',
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #1a365d;">Password Reset Code</h2>
          <p>Your verification code is:</p>
          <div style="background-color: #f3f4f6; padding: 20px; border-radius: 8px; text-align: center; margin: 20px 0;">
            <h1 style="color: #1a365d; letter-spacing: 5px; font-size: 32px; margin: 0;">${otp}</h1>
          </div>
          <p>This code will expire in 10 minutes.</p>
        </div>
      `
    });

    res.json({ success: true, message: 'Reset code sent successfully', maskedEmail });
  } catch (error) {
    console.error('forgotOfficePassword error:', error);
    res.status(500).json({ success: false, message: 'Failed to send reset code' });
  }
};

// Step 2: Verify OTP (do not mark used)
exports.verifyOfficeOtp = async (req, res) => {
  try {
    const emailRaw = req.body.email;
    const otpRaw = req.body.otp;
    if (!emailRaw || !otpRaw) return res.status(400).json({ success: false, message: 'Email and OTP are required' });
    const email = String(emailRaw).trim().toLowerCase();
    const otp = String(otpRaw).trim();

    const check = await checkOtp(email, otp);
    if (!check.ok) return res.status(check.status).json({ success: false, message: check.message });

    res.json({ success: true, message: 'OTP verified successfully' });
  } catch (error) {
    console.error('verifyOfficeOtp error:', error);
    res.status(500).json({ success: false, message: 'Failed to verify OTP' });
  }
};

// Step 3: Reset password
exports.resetOfficePassword = async (req, res) => {
  try {
    let { email, otp, newPassword } = req.body;
    email = email ? String(email).trim().toLowerCase() : '';
    otp = otp ? String(otp).trim() : '';
    newPassword = newPassword ? String(newPassword) : '';

    if (!email || !otp || !newPassword) return res.status(400).json({ success: false, message: 'Email, OTP, and new password are required' });
    if (newPassword.length < 8) return res.status(400).json({ success: false, message: 'Password must be at least 8 characters' });

    const [userRows] = await pool.query('SELECT * FROM office_users WHERE email = ?', [email]);
    const user = userRows[0];
    if (!user) return res.status(404).json({ success: false, message: 'No account found' });

    const check = await checkOtp(email, otp);
    if (!check.ok) return res.status(check.status).json({ success: false, message: check.message });

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await pool.query('UPDATE office_users SET password = ? WHERE email = ?', [hashedPassword, email]);

    await consumeOtp(email, check.resetId);

    // Confirmation email (no password inside), sent in the background
    sendInBackground('office password-changed', () => createTransporter().sendMail({
      from: `"GASCKK AISHE PORTAL" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: 'GASCKK AISHE PORTAL - Password Changed',
      html: passwordChangedHtml(user.name, user.username)
    }));

    res.json({ success: true, message: 'Password reset successfully.' });
  } catch (error) {
    console.error('resetOfficePassword error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset password' });
  }
};

exports.officeLogin = async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password are required' });
    }
    const [rows] = await pool.query('SELECT * FROM office_users WHERE username = ?', [username]);
    if (rows.length === 0) {
      return res.status(401).json({ success: false, message: 'Invalid username or password' });
    }
    const user = rows[0];
    const match = await bcrypt.compare(password, user.password);
    if (!match) {
      return res.status(401).json({ success: false, message: 'Invalid username or password' });
    }
    // Only reveal the lock after the correct password was given.
    if (user.locked) {
      return res.status(403).json({ success: false, message: 'Account locked by Nodel' });
    }
    const token = jwt.sign(
      { id: user.id, username: user.username, office_id: user.office_id, role: 'office' },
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
        office_id: user.office_id,
        name: user.name,
        academic_year: user.academic_year,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: 'An error occurred during login' });
  }
};