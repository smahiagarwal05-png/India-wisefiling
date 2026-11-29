/**
 * Accounts — customer sign up / login / dashboard, and staff join requests.
 *
 * Customers and staff are kept completely separate:
 *   - customers live in the `customers` table and get `kind: 'customer'` tokens
 *   - staff live in `users` and get `kind: 'staff'` tokens
 *   - auth.requireAuth (staff API) rejects customer tokens
 *
 * Privacy: a customer only ever sees leads that are linked to their account.
 * Past leads are linked automatically only after the customer verifies the
 * email address the lead was submitted with. Phone numbers are not verified,
 * so they are never used to link leads.
 */
const crypto = require('crypto');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^[6-9][0-9]{9}$/;

// Customer-friendly names for CRM pipeline statuses.
const CUSTOMER_STATUS = {
  new: 'Received', contacted: 'In discussion', quoted: 'Quote shared', paid: 'Payment received',
  in_progress: 'In progress', completed: 'Completed', lost: 'Closed'
};

// ---- tiny in-memory rate limiter (per IP + action) ----
const hits = new Map();
function limited(req, action, max, windowMs) {
  const key = action + ':' + (req.ip || 'unknown');
  const now = Date.now();
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
  return list.length > max;
}
const tooMany = (res) => res.status(429).json({ error: 'Too many attempts. Please wait a few minutes and try again.' });

const cleanEmail = (e) => String(e || '').trim().toLowerCase();
const cleanPhone = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const cleanText = (s, max) => String(s || '').trim().slice(0, max);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password must be at least 8 characters.';
  if (pw.length > 200) return 'Password is too long.';
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return 'Password must contain at least one letter and one number.';
  return null;
}

module.exports = function registerAccounts(app, { db, auth, notify, logActivity }) {
  // Base URL for links in emails (works behind Nginx with trust proxy).
  const siteUrl = (req) => (process.env.SITE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

  function issueToken(kind, accountId, hours) {
    const raw = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + hours * 3600 * 1000).toISOString();
    db.run('INSERT INTO account_tokens (kind, account_type, account_id, token_hash, expires_at) VALUES (?, ?, ?, ?, ?)',
      [kind, 'customer', accountId, sha256(raw), expires]);
    return raw;
  }

  function consumeToken(kind, raw) {
    if (!raw || typeof raw !== 'string') return null;
    const row = db.get('SELECT * FROM account_tokens WHERE token_hash = ? AND kind = ?', [sha256(raw), kind]);
    if (!row || row.used_at || new Date(row.expires_at) < new Date()) return null;
    db.run("UPDATE account_tokens SET used_at = datetime('now') WHERE id = ?", [row.id]);
    return row;
  }

  function sendVerifyEmail(req, customer) {
    const raw = issueToken('verify', customer.id, 48);
    const link = `${siteUrl(req)}/account/verify.html?token=${raw}`;
    const t = notify.templates.customerVerify(customer, link);
    notify.sendEmail(customer.email, t.subject, t.html);
  }

  /** Link un-owned leads submitted with this (verified) email to the customer. */
  function linkLeadsByEmail(customer) {
    db.run('UPDATE leads SET customer_id = ? WHERE customer_id IS NULL AND lower(email) = ?', [customer.id, customer.email]);
  }

  const publicCustomer = (c) => ({ id: c.id, name: c.name, email: c.email, phone: c.phone, email_verified: !!c.email_verified, created_at: c.created_at });

  // ============================================================
  // CUSTOMER: sign up
  // ============================================================
  app.post('/api/customer/signup', (req, res) => {
    if (limited(req, 'c-signup', 5, 60 * 60 * 1000)) return tooMany(res);
    const name = cleanText(req.body.name, 120);
    const email = cleanEmail(req.body.email);
    const phone = cleanPhone(req.body.phone);
    const password = req.body.password;
    if (!name) return res.status(400).json({ error: 'Please enter your name.' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid email address.' });
    if (!PHONE_RE.test(phone)) return res.status(400).json({ error: 'Please enter a valid 10-digit Indian mobile number.' });
    const pwErr = passwordProblem(password);
    if (pwErr) return res.status(400).json({ error: pwErr });
    if (db.get('SELECT id FROM customers WHERE email = ?', [email])) {
      return res.status(409).json({ error: 'An account with this email already exists. Try logging in or resetting your password.' });
    }
    const { lastInsertId } = db.run('INSERT INTO customers (name, email, phone, password_hash) VALUES (?, ?, ?, ?)',
      [name, email, phone, auth.hashPassword(password)]);
    const customer = db.get('SELECT * FROM customers WHERE id = ?', [lastInsertId]);
    sendVerifyEmail(req, customer);
    const t = notify.templates.newCustomerToTeam(customer);
    notify.notifyTeam(t.subject, t.html, { replyTo: customer.email });
    res.json({ token: auth.signCustomerToken(customer), customer: publicCustomer(customer) });
  });

  // ============================================================
  // CUSTOMER: log in
  // ============================================================
  app.post('/api/customer/login', (req, res) => {
    if (limited(req, 'c-login', 10, 15 * 60 * 1000)) return tooMany(res);
    const email = cleanEmail(req.body.email);
    const customer = db.get('SELECT * FROM customers WHERE email = ?', [email]);
    if (!customer || !auth.verifyPassword(String(req.body.password || ''), customer.password_hash)) {
      return res.status(401).json({ error: 'Incorrect email or password.' });
    }
    db.run("UPDATE customers SET last_login_at = datetime('now') WHERE id = ?", [customer.id]);
    res.json({ token: auth.signCustomerToken(customer), customer: publicCustomer(customer) });
  });

  // ============================================================
  // CUSTOMER: email verification
  // ============================================================
  app.post('/api/customer/verify', (req, res) => {
    if (limited(req, 'c-verify', 20, 15 * 60 * 1000)) return tooMany(res);
    const row = consumeToken('verify', req.body.token);
    if (!row) return res.status(400).json({ error: 'This link is invalid or has expired. Log in and request a new one.' });
    db.run('UPDATE customers SET email_verified = 1 WHERE id = ?', [row.account_id]);
    const customer = db.get('SELECT * FROM customers WHERE id = ?', [row.account_id]);
    linkLeadsByEmail(customer);
    res.json({ ok: true, customer: publicCustomer(customer) });
  });

  app.post('/api/customer/resend-verification', auth.requireCustomer, (req, res) => {
    if (limited(req, 'c-resend', 3, 60 * 60 * 1000)) return tooMany(res);
    if (req.customer.email_verified) return res.json({ ok: true, already: true });
    sendVerifyEmail(req, req.customer);
    res.json({ ok: true });
  });

  // ============================================================
  // CUSTOMER: password reset (always answers the same, to avoid
  // revealing which emails have accounts)
  // ============================================================
  app.post('/api/customer/forgot', (req, res) => {
    if (limited(req, 'c-forgot', 5, 60 * 60 * 1000)) return tooMany(res);
    const customer = db.get('SELECT * FROM customers WHERE email = ?', [cleanEmail(req.body.email)]);
    if (customer) {
      const raw = issueToken('reset', customer.id, 1);
      const t = notify.templates.customerReset(customer, `${siteUrl(req)}/account/reset.html?token=${raw}`);
      notify.sendEmail(customer.email, t.subject, t.html);
    }
    res.json({ ok: true });
  });

  app.post('/api/customer/reset', (req, res) => {
    if (limited(req, 'c-reset', 10, 15 * 60 * 1000)) return tooMany(res);
    const pwErr = passwordProblem(req.body.password);
    if (pwErr) return res.status(400).json({ error: pwErr });
    const row = consumeToken('reset', req.body.token);
    if (!row) return res.status(400).json({ error: 'This reset link is invalid or has expired. Please request a new one.' });
    db.run('UPDATE customers SET password_hash = ? WHERE id = ?', [auth.hashPassword(req.body.password), row.account_id]);
    // Resetting via the emailed link proves the customer controls the address.
    db.run('UPDATE customers SET email_verified = 1 WHERE id = ?', [row.account_id]);
    const customer = db.get('SELECT * FROM customers WHERE id = ?', [row.account_id]);
    linkLeadsByEmail(customer);
    res.json({ token: auth.signCustomerToken(customer), customer: publicCustomer(customer) });
  });

  // ============================================================
  // CUSTOMER: dashboard data
  // ============================================================
  app.get('/api/customer/me', auth.requireCustomer, (req, res) => {
    const c = req.customer;
    if (c.email_verified) linkLeadsByEmail(c); // pick up requests made since the last visit
    const leads = db.all(
      'SELECT id, service, status, value, message, created_at, updated_at FROM leads WHERE customer_id = ? ORDER BY id DESC', [c.id]);
    const ids = leads.map((l) => l.id);
    const orders = ids.length
      ? db.all(`SELECT id, lead_id, plan, amount, status, razorpay_payment_id, created_at FROM orders WHERE lead_id IN (${ids.map(() => '?').join(',')}) ORDER BY id DESC`, ids)
      : [];
    res.json({
      customer: publicCustomer(c),
      requests: leads.map((l) => ({
        id: l.id, service: l.service || 'General enquiry', status: l.status, status_label: CUSTOMER_STATUS[l.status] || l.status,
        quote: l.status === 'quoted' && l.value ? l.value : null, message: l.message, created_at: l.created_at, updated_at: l.updated_at
      })),
      payments: orders.map((o) => ({ id: o.id, request_id: o.lead_id, plan: o.plan, amount: o.amount, status: o.status, reference: o.razorpay_payment_id, created_at: o.created_at }))
    });
  });

  // New service request from the dashboard. Becomes a lead linked to the account.
  app.post('/api/customer/requests', auth.requireCustomer, (req, res) => {
    if (limited(req, 'c-request', 10, 60 * 60 * 1000)) return tooMany(res);
    const service = cleanText(req.body.service, 120);
    const message = cleanText(req.body.message, 2000);
    if (!service) return res.status(400).json({ error: 'Please tell us which service you need.' });
    const c = req.customer;
    const { lastInsertId } = db.run(
      'INSERT INTO leads (name, email, phone, service, message, source, customer_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [c.name, c.email, c.phone, service, message || null, 'account', c.id]);
    const lead = db.get('SELECT * FROM leads WHERE id = ?', [lastInsertId]);
    logActivity(lastInsertId, null, 'note', 'Request created from customer account');
    const t = notify.templates.newLeadToTeam(lead);
    notify.notifyTeam(t.subject, t.html, { replyTo: lead.email || undefined });
    res.json({ ok: true, request_id: lastInsertId });
  });

  // ============================================================
  // STAFF: request to join the CRM (needs admin approval)
  // ============================================================
  app.post('/api/staff/signup', (req, res) => {
    if (limited(req, 's-signup', 3, 60 * 60 * 1000)) return tooMany(res);
    const name = cleanText(req.body.name, 120);
    const email = cleanEmail(req.body.email);
    const phone = cleanPhone(req.body.phone);
    const note = cleanText(req.body.note, 500);
    if (!name) return res.status(400).json({ error: 'Please enter your name.' });
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Please enter a valid work email.' });
    if (phone && !PHONE_RE.test(phone)) return res.status(400).json({ error: 'Please enter a valid 10-digit mobile number.' });
    const pwErr = passwordProblem(req.body.password);
    if (pwErr) return res.status(400).json({ error: pwErr });
    if (db.get('SELECT id FROM users WHERE email = ?', [email])) {
      return res.status(409).json({ error: 'This email already has a CRM account or a pending request.' });
    }
    // Always created as a pending agent. Only an admin can activate or promote.
    db.run("INSERT INTO users (name, email, password_hash, role, status, phone, note) VALUES (?, ?, ?, 'agent', 'pending', ?, ?)",
      [name, email, auth.hashPassword(req.body.password), phone || null, note || null]);
    const t = notify.templates.staffRequestToTeam({ name, email, phone, note });
    notify.notifyTeam(t.subject, t.html, { replyTo: email });
    res.json({ ok: true });
  });

  // ============================================================
  // STAFF admin: approve, disable or change role
  // ============================================================
  app.patch('/api/users/:id', auth.requireAuth, auth.requireAdmin, (req, res) => {
    const id = Number(req.params.id);
    const user = db.get('SELECT * FROM users WHERE id = ?', [id]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const status = req.body.status;
    const role = req.body.role;
    if (status && !['active', 'disabled', 'rejected'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
    if (role && !['admin', 'agent'].includes(role)) return res.status(400).json({ error: 'Invalid role' });
    if (id === req.user.id && ((status && status !== 'active') || (role && role !== 'admin'))) {
      return res.status(400).json({ error: "You can't disable or demote your own account." });
    }
    if (status) db.run('UPDATE users SET status = ? WHERE id = ?', [status, id]);
    if (role) db.run('UPDATE users SET role = ? WHERE id = ?', [role, id]);
    if (status === 'active' && user.status === 'pending') {
      const t = notify.templates.staffApproved(user, `${siteUrl(req)}/crm/`);
      notify.sendEmail(user.email, t.subject, t.html);
    }
    res.json(db.get('SELECT id, name, email, role, status, phone, note, created_at FROM users WHERE id = ?', [id]));
  });

  return { CUSTOMER_STATUS };
};
