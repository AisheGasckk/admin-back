// Shared password-reset OTP logic for all portals (admin, department, office, principal).
//
// Protections:
//  - Codes come from crypto.randomInt (not Math.random).
//  - Requesting a new code cancels every older unused code for that email.
//  - At most MAX_REQUESTS codes per email per REQUEST_WINDOW_MS.
//  - After MAX_FAILED wrong guesses, all codes for that email are cancelled
//    and the user must request a new one.
//
// Counters live in memory (one Render instance). A restart only resets the counters;
// the 10-minute expiry and "one active code" rules are enforced in the database.
const crypto = require('crypto');
const { pool } = require('../config/db');

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_FAILED = 5;
const MAX_REQUESTS = 3;
const REQUEST_WINDOW_MS = 15 * 60 * 1000;

const failedAttempts = new Map(); // email -> count
const requestLog = new Map();     // email -> [timestamps]

const normEmail = e => (e ? String(e).trim().toLowerCase() : '');
const normOtp = o => (o ? String(o).trim() : '');

// Returns { ok: true, otp } or { ok: false, status, message }.
async function issueOtp(emailRaw) {
  const email = normEmail(emailRaw);
  const now = Date.now();
  const recent = (requestLog.get(email) || []).filter(t => now - t < REQUEST_WINDOW_MS);
  if (recent.length >= MAX_REQUESTS) {
    const waitMin = Math.ceil((REQUEST_WINDOW_MS - (now - recent[0])) / 60000);
    return { ok: false, status: 429, message: `Too many reset requests. Please try again in ${waitMin} minute(s).` };
  }
  recent.push(now);
  requestLog.set(email, recent);

  const otp = String(crypto.randomInt(100000, 1000000));
  await pool.query('UPDATE password_resets SET used = 1 WHERE email = ? AND used = 0', [email]);
  await pool.query(
    'INSERT INTO password_resets (email, otp, expires_at, used) VALUES (?, ?, ?, 0)',
    [email, otp, new Date(now + OTP_TTL_MS)]
  );
  failedAttempts.delete(email);
  return { ok: true, otp };
}

// Checks a code without using it up.
// Returns { ok: true, resetId } or { ok: false, status, message }.
async function checkOtp(emailRaw, otpRaw) {
  const email = normEmail(emailRaw);
  const otp = normOtp(otpRaw);
  if ((failedAttempts.get(email) || 0) >= MAX_FAILED) {
    return { ok: false, status: 429, message: 'Too many wrong codes. Please request a new reset code.' };
  }
  const [rows] = await pool.query(
    'SELECT id FROM password_resets WHERE email = ? AND otp = ? AND used = 0 AND expires_at > NOW() ORDER BY id DESC LIMIT 1',
    [email, otp]
  );
  if (rows.length) return { ok: true, resetId: rows[0].id };

  const fails = (failedAttempts.get(email) || 0) + 1;
  failedAttempts.set(email, fails);
  if (fails >= MAX_FAILED) {
    await pool.query('UPDATE password_resets SET used = 1 WHERE email = ? AND used = 0', [email]);
    return { ok: false, status: 429, message: 'Too many wrong codes. Please request a new reset code.' };
  }
  return { ok: false, status: 400, message: `Invalid or expired code. ${MAX_FAILED - fails} attempt(s) left.` };
}

// Marks the code as used after a successful password change.
async function consumeOtp(emailRaw, resetId) {
  const email = normEmail(emailRaw);
  await pool.query('UPDATE password_resets SET used = 1 WHERE id = ?', [resetId]);
  failedAttempts.delete(email);
}

// Fire-and-forget: never let an email failure turn a finished action into an error.
function sendInBackground(label, sendFn) {
  setImmediate(async () => {
    try { await sendFn(); } catch (e) { console.error(`${label} email failed:`, e.message); }
  });
}

// Confirmation email body: never contains the password.
function passwordChangedHtml(name, username) {
  return `
    <div style="font-family: Arial, sans-serif; max-width:700px;margin:0 auto;padding:20px;background:#f7fafc;border-radius:8px;">
      <header style="text-align:center;margin-bottom:18px;">
        <h1 style="margin:0;color:#0b3b64">GASCKK AISHE PORTAL</h1>
        <p style="margin:4px 0 0;color:#475569;font-size:14px">Password change confirmation</p>
      </header>
      <main style="background:white;padding:20px;border-radius:6px;">
        <p style="color:#334155;">Hello ${name || username || ''},</p>
        <p style="color:#334155;">The password for your account <strong>${username || ''}</strong> was changed successfully.</p>
        <p style="color:#64748b;font-size:13px;">If you did not request this change, contact the administrator immediately.</p>
      </main>
      <footer style="text-align:center;margin-top:14px;font-size:12px;color:#94a3b8;">
        © GASCKK AISHE PORTAL
      </footer>
    </div>`;
}

module.exports = { issueOtp, checkOtp, consumeOtp, sendInBackground, passwordChangedHtml, normEmail };
