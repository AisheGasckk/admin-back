// Small input checks shared by the office Basic Information controllers.
// Every failure is a BAD_INPUT error whose message is shown to the user as is.

const badRequest = message => Object.assign(new Error(message), { code: 'BAD_INPUT' });
const isBlank = v => v === null || v === undefined || String(v).trim() === '';

// 1 / 0 from 1, '1', true, 'Yes' ...; null when blank (or an error when required).
function yesNo(v, name, required = false) {
  if (isBlank(v)) {
    if (required) throw badRequest(`${name}: please choose Yes or No.`);
    return null;
  }
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes'].includes(s)) return 1;
  if (['0', 'false', 'no'].includes(s)) return 0;
  throw badRequest(`${name} must be Yes or No.`);
}

// One code from the list (upper-cased); null when blank (or an error when required).
function oneOf(v, allowed, name, required = false) {
  if (isBlank(v)) {
    if (required) throw badRequest(`${name} is required.`);
    return null;
  }
  const s = String(v).trim().toUpperCase();
  if (!allowed.includes(s)) throw badRequest(`${name} must be one of ${allowed.join(', ')}.`);
  return s;
}

// Trimmed text with single spaces; null when blank (or an error when required).
function text(v, name, max, required = true) {
  const s = isBlank(v) ? '' : String(v).trim().replace(/\s+/g, ' ');
  if (!s) {
    if (required) throw badRequest(`${name} is required.`);
    return null;
  }
  if (s.length > max) throw badRequest(`${name} must be at most ${max} characters.`);
  return s;
}

// Whole number 0..99999 (at least min); null when blank (or an error when required).
function count(v, name, { required = true, min = 0 } = {}) {
  if (isBlank(v)) {
    if (required) throw badRequest(`${name} is required.`);
    return null;
  }
  const s = String(v).trim();
  if (!/^\d{1,5}$/.test(s)) throw badRequest(`${name} must be a whole number.`);
  const n = Number(s);
  if (n < min) throw badRequest(`${name} must be at least ${min}.`);
  return n;
}

module.exports = { badRequest, isBlank, yesNo, oneOf, text, count };
