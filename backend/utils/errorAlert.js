// Sends server error alerts by email, using the same Gmail account the portal already
// uses for OTP mail (EMAIL_USER / EMAIL_PASS). It is deliberately defensive: alerting must
// NEVER crash the server or slow a request, so every failure here is swallowed and logged.
const nodemailer = require('nodemailer');

// Where alerts go. Can be overridden with ALERT_EMAIL on Render; defaults to the owner.
const ALERT_TO = process.env.ALERT_EMAIL || 'ramprasath109@gmail.com';
// Alerts are sent FROM this Gmail account (separate from the OTP account).
// Its Gmail App Password must be set on Render as ALERT_SENDER_PASS (never put it in code).
// If ALERT_SENDER_PASS is missing, alerts fall back to the OTP account (EMAIL_USER / EMAIL_PASS).
const ALERT_SENDER = process.env.ALERT_SENDER_USER || 'buddies4002@gmail.com';
const FROM = process.env.ALERT_SENDER_PASS ? ALERT_SENDER : process.env.EMAIL_USER;
const PASS = process.env.ALERT_SENDER_PASS || process.env.EMAIL_PASS;

let transporter = null;
function getTransporter() {
  if (!FROM || !PASS) return null; // email not configured -> skip alerting silently
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: 'gmail',
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      auth: { user: FROM, pass: PASS },
      tls: { rejectUnauthorized: false },
    });
  }
  return transporter;
}

// Throttle: the same error is emailed at most once per window, so a repeating fault
// (e.g. the bridge being down) can't flood the inbox or hit Gmail's sending limit.
const COOLDOWN_MS = 10 * 60 * 1000; // 10 minutes
const lastSent = new Map();

function signatureOf(context, err) {
  const msg = (err && (err.message || err.code)) || String(err);
  return `${context}::${msg}`.slice(0, 200);
}

function errText(err) {
  if (!err) return 'Unknown error';
  if (err.stack) return err.stack;
  if (err.message) return err.message;
  return String(err);
}

/**
 * Email an alert about a server error. Fire-and-forget: callers do not await it.
 *   reportServerError('Unhandled request error', err, { method, url })
 */
function reportServerError(context, err, extra = {}) {
  // Run async, but never let it reject into the caller.
  (async () => {
    try {
      const t = getTransporter();
      if (!t) return;

      const sig = signatureOf(context, err);
      const now = Date.now();
      const prev = lastSent.get(sig);
      if (prev && now - prev < COOLDOWN_MS) return; // already alerted recently
      lastSent.set(sig, now);
      if (lastSent.size > 500) lastSent.clear();

      const when = new Date().toISOString();
      const message = (err && (err.message || err.code)) || String(err);
      const body = [
        'AISHE Portal — server error alert',
        '',
        `When:    ${when} (UTC)`,
        `Where:   ${context}`,
        `Message: ${message}`,
        extra.method ? `Request: ${extra.method} ${extra.url || ''}` : null,
        extra.mode ? `DB mode: ${extra.mode}` : null,
        '',
        'Details:',
        errText(err),
        '',
        'This is an automatic message from the AISHE backend on Render.',
      ].filter(v => v !== null).join('\n');

      await t.sendMail({
        from: `AISHE Portal <${FROM}>`,
        to: ALERT_TO,
        subject: `AISHE server error: ${context}`,
        text: body,
      });
      console.log(`📧 Error alert emailed to ${ALERT_TO} (${context})`);
    } catch (e) {
      console.error('errorAlert failed (email not sent):', e.message);
    }
  })();
}

module.exports = { reportServerError, ALERT_TO };
