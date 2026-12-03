#!/usr/bin/env node
/*
 * Check the Hostinger DB bridge BEFORE switching Render to DB_MODE=bridge.
 *
 *   BRIDGE_URL=https://aishegasckk.in/aishe-bridge/index.php BRIDGE_SECRET=<secret> node scripts/bridge-check.js
 *
 * It only READS (counts rows); it never changes data.
 */
process.env.DB_MODE = 'bridge';
const { pool, close } = require('../config/db');

(async () => {
  const t0 = Date.now();
  const steps = [
    ['Bridge reachable + secret accepted', 'SELECT 1 AS ok FROM admin LIMIT 1'],
    ['Department users', 'SELECT COUNT(*) AS n FROM department_users'],
    ['Enrollment rows', 'SELECT COUNT(*) AS n FROM student_enrollment'],
    ['Examination rows', 'SELECT COUNT(*) AS n FROM student_examination'],
    ['Dates come back correctly', 'SELECT MAX(submitted_at) AS last FROM submitted_data'],
  ];
  let ok = true;
  for (const [label, sql] of steps) {
    const s = Date.now();
    try {
      const [rows] = await pool.query(sql);
      const v = rows[0] ? Object.values(rows[0])[0] : null;
      console.log(`✔ ${label}: ${v instanceof Date ? v.toISOString() : v}  (${Date.now() - s} ms)`);
    } catch (e) {
      ok = false;
      const hint = {
        BRIDGE_BAD_SIGNATURE: 'BRIDGE_SECRET here does not match "secret" in aishe-bridge-config.php',
        BRIDGE_STALE_REQUEST: 'clock difference too big between this computer and Hostinger',
        BRIDGE_BRIDGE_NOT_CONFIGURED: 'aishe-bridge-config.php not found (must be ONE folder above public_html)',
        BRIDGE_BRIDGE_SECRET_TOO_WEAK: 'secret in aishe-bridge-config.php is still CHANGE_ME or shorter than 32 characters',
        BRIDGE_DB_CONNECT_FAILED: 'db_user / db_pass / db_name in aishe-bridge-config.php are wrong',
        BRIDGE_BAD_RESPONSE: 'got a web page instead of the bridge (wrong URL, or Hostinger firewall blocked the request)',
        BRIDGE_UNREACHABLE: 'cannot reach the URL (check BRIDGE_URL / internet)',
      }[e.code] || '';
      console.log(`✘ ${label}: ${e.code}${hint ? '  ->  ' + hint : ''}`);
      break;
    }
  }
  console.log(ok ? `\nBridge OK (${Date.now() - t0} ms total). Safe to set DB_MODE=bridge on Render.` : '\nBridge NOT ready. Fix the problem above first.');
  process.exitCode = ok ? 0 : 1;
  await close();
})();
