/**
 * Auth — JWT-based. Protects the CRM API and dashboard.
 */
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');

const JWT_SECRET = process.env.JWT_SECRET || 'CHANGE_ME_IN_PRODUCTION';

function hashPassword(plain) {
  return bcrypt.hashSync(plain, 10);
}

function verifyPassword(plain, hash) {
  return bcrypt.compareSync(plain, hash);
}

function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name, kind: 'staff' },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

/** Customer tokens are a different kind and never pass staff checks. */
function signCustomerToken(customer) {
  return jwt.sign({ cid: customer.id, kind: 'customer' }, JWT_SECRET, { expiresIn: '30d' });
}

function bearer(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : null;
}

/** Express middleware: require a valid STAFF token for an active account. */
function requireAuth(req, res, next) {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  if (payload.kind === 'customer' || !payload.id) {
    return res.status(403).json({ error: 'Staff access only' });
  }
  // Re-check the account so disabled or removed staff lose access immediately.
  const user = db.get('SELECT id, name, email, role, status FROM users WHERE id = ?', [payload.id]);
  if (!user || user.status !== 'active') {
    return res.status(401).json({ error: 'Account is not active' });
  }
  req.user = { id: user.id, name: user.name, email: user.email, role: user.role };
  next();
}

/** Express middleware: require a valid CUSTOMER token. */
function requireCustomer(req, res, next) {
  const token = bearer(req);
  if (!token) return res.status(401).json({ error: 'Please log in' });
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.kind !== 'customer' || !payload.cid) throw new Error('wrong kind');
    const customer = db.get('SELECT id, name, email, phone, email_verified, created_at FROM customers WHERE id = ?', [payload.cid]);
    if (!customer) throw new Error('missing');
    req.customer = customer;
    next();
  } catch {
    return res.status(401).json({ error: 'Your session has expired. Please log in again.' });
  }
}

/** Express middleware: require admin role. */
function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

/** Create the first admin if no users exist. */
function ensureSeedAdmin() {
  const count = db.get('SELECT COUNT(*) AS c FROM users');
  if (count.c === 0) {
    const email = process.env.ADMIN_EMAIL || 'admin@indiawisefiling.com';
    const password = process.env.ADMIN_PASSWORD || 'changeme123';
    db.run(
      'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
      ['Admin', email, hashPassword(password), 'admin']
    );
    console.log(`\n  Seed admin created:\n    email: ${email}\n    password: ${password}\n  (change this immediately via env vars)\n`);
  }
}

module.exports = {
  hashPassword, verifyPassword, signToken, signCustomerToken,
  requireAuth, requireAdmin, requireCustomer, ensureSeedAdmin
};
