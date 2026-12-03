// Authentication / authorization helpers.
//
// Existing login tokens only carry { id, username } (no role), so the role is resolved
// by looking the token's id+username up in the user tables. This keeps every token that
// was issued before this change working, while still telling departments, office users
// and staff (admin / principal) apart.
const jwt = require('jsonwebtoken');
const { pool } = require('../config/db');

function readToken(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

async function resolveIdentity(decoded) {
  const { id, username } = decoded || {};
  if (!id || !username) return null;

  const [dept] = await pool.query(
    'SELECT id, dept_id, department, locked FROM department_users WHERE id = ? AND username = ?',
    [id, username]
  );
  const [staff] = await pool.query('SELECT id, role FROM admin WHERE id = ? AND username = ?', [id, username]);
  let office = [];
  try {
    [office] = await pool.query('SELECT id FROM office_users WHERE id = ? AND username = ?', [id, username]);
  } catch (e) { /* office_users may not exist in some environments */ }

  // A token minted for one table must not be usable as another: prefer the role the
  // token itself declares (new tokens), otherwise require exactly one table to match.
  const matches = [];
  if (dept.length) matches.push({ role: 'department', id, username, dept_id: dept[0].dept_id, locked: !!dept[0].locked });
  if (staff.length) matches.push({ role: 'staff', id, username, staffRole: staff[0].role || null });
  if (office.length) matches.push({ role: 'office', id, username });

  if (decoded.role) {
    const want = decoded.role === 'admin' || decoded.role === 'principle' ? 'staff' : decoded.role;
    return matches.find(m => m.role === want) || null;
  }
  return matches.length === 1 ? matches[0] : null;
}

// Verifies the JWT and resolves who the caller is. Sets req.identity.
async function authenticate(req, res, next) {
  const token = readToken(req);
  if (!token) return res.status(401).json({ success: false, message: 'Please log in again (no token provided).' });
  if (!process.env.JWT_SECRET) {
    console.error('JWT_SECRET is not set');
    return res.status(500).json({ success: false, message: 'Server authentication is not configured' });
  }
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
  } catch (e) {
    return res.status(401).json({ success: false, message: 'Session expired. Please log in again.' });
  }
  try {
    const identity = await resolveIdentity(decoded);
    if (!identity) return res.status(401).json({ success: false, message: 'Account not found. Please log in again.' });
    if (identity.role === 'department' && identity.locked) {
      return res.status(403).json({ success: false, message: 'Account locked by Nodal officer' });
    }
    req.user = decoded;
    req.identity = identity;
    next();
  } catch (e) {
    console.error('authenticate error:', e.message);
    res.status(500).json({ success: false, message: 'Authentication failed' });
  }
}

// requireRole('staff'), requireRole('staff', 'department') ... (implies authenticate)
function requireRole(...roles) {
  return [authenticate, (req, res, next) => {
    if (roles.includes(req.identity.role)) return next();
    return res.status(403).json({ success: false, message: 'You do not have permission for this action' });
  }];
}

// Department users may only touch their own dept_id; staff may touch any department.
// getDeptIds(req) returns every dept_id the request refers to.
function requireDeptAccess(getDeptIds) {
  return [authenticate, (req, res, next) => {
    const who = req.identity;
    if (who.role === 'staff') return next();
    if (who.role !== 'department') {
      return res.status(403).json({ success: false, message: 'You do not have permission for this action' });
    }
    const ids = (getDeptIds(req) || []).filter(v => v !== undefined && v !== null && v !== '');
    if (!ids.length) {
      return res.status(400).json({ success: false, message: 'No records sent' });
    }
    if (ids.some(d => String(d) !== String(who.dept_id))) {
      return res.status(403).json({ success: false, message: 'You can only change your own department\'s data' });
    }
    next();
  }];
}

const deptFromBodyRecords = req => (Array.isArray(req.body && req.body.records) ? req.body.records.map(r => r && r.dept_id) : []);
const deptFromBody = req => [req.body && req.body.dept_id];
const deptFromParams = req => [req.params.deptId];
const deptFromQuery = req => [req.query.deptId];

module.exports = {
  authenticate,
  requireRole,
  requireDeptAccess,
  deptFromBodyRecords,
  deptFromBody,
  deptFromParams,
  deptFromQuery,
};
