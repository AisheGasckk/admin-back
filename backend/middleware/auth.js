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

// Each lookup is a database round-trip (a new MySQL connection in bridge mode), and a page
// load sends many API calls at once. So: look only in the table the token's role names,
// and remember the answer for a short time. A lock or delete takes effect within IDENTITY_TTL_MS.
const IDENTITY_TTL_MS = 30 * 1000;
const identityCache = new Map(); // key -> { value, expires }

async function resolveIdentity(decoded) {
  const { id, username } = decoded || {};
  if (!id || !username) return null;
  const key = `${decoded.role || ''}|${id}|${username}`;
  const hit = identityCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await lookupIdentity(decoded);
  if (identityCache.size > 5000) identityCache.clear();
  identityCache.set(key, { value, expires: Date.now() + IDENTITY_TTL_MS });
  return value;
}

async function lookupIdentity(decoded) {
  const { id, username } = decoded;
  const want = decoded.role === 'admin' || decoded.role === 'principle' ? 'staff' : decoded.role;

  // Token names its role: a single query in that table only.
  if (want === 'department') {
    const [d] = await pool.query('SELECT dept_id, locked FROM department_users WHERE id = ? AND username = ?', [id, username]);
    return d.length ? { role: 'department', id, username, dept_id: d[0].dept_id, locked: !!d[0].locked } : null;
  }
  if (want === 'staff') {
    const [s] = await pool.query('SELECT role FROM admin WHERE id = ? AND username = ?', [id, username]);
    return s.length ? { role: 'staff', id, username, staffRole: s[0].role || null } : null;
  }
  if (want === 'office') {
    const [o] = await pool.query('SELECT id FROM office_users WHERE id = ? AND username = ?', [id, username]);
    return o.length ? { role: 'office', id, username } : null;
  }
  if (decoded.role) return null; // unknown role in token

  // Old tokens without a role: check all tables, exactly one must match.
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

// The principal is stored in the admin table (role 'Principle') and resolves to 'staff',
// but has view-only rights: any change (add/edit/delete/lock) needs the Nodel admin.
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const isPrincipal = who => !!who && who.role === 'staff' && String(who.staffRole || '').toLowerCase() === 'principle';
const principalWriteBlocked = (req, res) => {
  if (isPrincipal(req.identity) && !READ_METHODS.has(req.method)) {
    res.status(403).json({ success: false, message: 'Principal access is view-only' });
    return true;
  }
  return false;
};

// requireRole('staff'), requireRole('staff', 'department') ... (implies authenticate)
function requireRole(...roles) {
  return [authenticate, (req, res, next) => {
    if (!roles.includes(req.identity.role)) {
      return res.status(403).json({ success: false, message: 'You do not have permission for this action' });
    }
    if (principalWriteBlocked(req, res)) return;
    next();
  }];
}

// Only the Nodel admin (staff who is not the principal), for every method.
function requireAdmin() {
  return [authenticate, (req, res, next) => {
    if (req.identity.role === 'staff' && !isPrincipal(req.identity)) return next();
    return res.status(403).json({ success: false, message: 'Only the Nodel admin can do this' });
  }];
}

// Department users may only touch their own dept_id; staff may touch any department.
// getDeptIds(req) returns every dept_id the request refers to.
function requireDeptAccess(getDeptIds) {
  return [authenticate, (req, res, next) => {
    const who = req.identity;
    if (who.role === 'staff') {
      if (principalWriteBlocked(req, res)) return;
      return next();
    }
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
  requireAdmin,
  isPrincipal,
  clearIdentityCache: () => identityCache.clear(),
  requireDeptAccess,
  deptFromBodyRecords,
  deptFromBody,
  deptFromParams,
  deptFromQuery,
};
