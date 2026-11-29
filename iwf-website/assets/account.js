/* IndiaWiseFilings customer accounts: sign up, log in, password reset,
   email verification and the "My account" dashboard.
   Talks to the CRM API on the same domain (/api/customer/...). */
(function () {
  var API = location.origin + '/api/customer';
  var TOKEN_KEY = 'iwf_customer_token', ME_KEY = 'iwf_customer';
  var page = document.body.getAttribute('data-account-page') ||
    (document.querySelector('[data-account-page]') || {}).getAttribute && document.querySelector('[data-account-page]').getAttribute('data-account-page');

  function token() { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } }
  function save(d) { try { localStorage.setItem(TOKEN_KEY, d.token); localStorage.setItem(ME_KEY, JSON.stringify(d.customer)); } catch (e) {} }
  function clear() { try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(ME_KEY); } catch (e) {} }
  function qs(name) { return new URLSearchParams(location.search).get(name); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function show(el, kind, text) { if (!el) return; el.className = 'iwf-msg ' + (kind === 'ok' ? 'iwf-ok' : 'iwf-err'); el.textContent = text; }
  function busy(btn, on, label) { if (!btn) return; if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || 'Please wait…'; btn.disabled = true; } else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; } }
  function fmtDate(s) { if (!s) return ''; var d = new Date(String(s).replace(' ', 'T') + (String(s).indexOf('Z') > -1 ? '' : 'Z')); return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); }
  function money(n) { return n ? '₹' + Number(n).toLocaleString('en-IN') : ''; }

  async function post(path, body, auth) {
    var headers = { 'Content-Type': 'application/json' };
    if (auth) headers.Authorization = 'Bearer ' + token();
    var r = await fetch(API + path, { method: 'POST', headers: headers, body: JSON.stringify(body || {}) });
    var d = {}; try { d = await r.json(); } catch (e) {}
    if (!r.ok) { var err = new Error(d.error || 'Something went wrong. Please try again.'); err.status = r.status; throw err; }
    return d;
  }

  // Show / hide password toggles
  document.querySelectorAll('[data-toggle-pw]').forEach(function (b) {
    b.addEventListener('click', function () {
      var i = document.getElementById(b.getAttribute('data-toggle-pw'));
      i.type = i.type === 'password' ? 'text' : 'password'; b.textContent = i.type === 'password' ? 'Show' : 'Hide';
    });
  });

  var next = qs('next'); if (next && !/^\/[^/]/.test(next)) next = null; // same-site paths only
  var home = '/account/';

  // ---------------- SIGN UP ----------------
  if (page === 'signup') {
    if (token()) location.replace(home);
    var f = document.getElementById('signupForm');
    f.addEventListener('submit', async function (e) {
      e.preventDefault();
      var msg = f.querySelector('.iwf-msg'), btn = f.querySelector('button[type=submit]');
      if (!f.agree.checked) return show(msg, 'err', 'Please accept the Terms and Privacy Policy to continue.');
      busy(btn, true, 'Creating account…');
      try {
        var d = await post('/signup', { name: f.elements['name'].value, email: f.elements['email'].value, phone: f.phone.value, password: f.password.value });
        save(d); location.href = (next || home) + ((next || home).indexOf('?') > -1 ? '&' : '?') + 'welcome=1';
      } catch (err) { show(msg, 'err', err.message); busy(btn, false); }
    });
  }

  // ---------------- LOG IN ----------------
  if (page === 'login') {
    if (token()) location.replace(next || home);
    var lf = document.getElementById('loginForm');
    if (qs('reset') === '1') show(lf.querySelector('.iwf-msg'), 'ok', 'Password updated. You are logged in.');
    lf.addEventListener('submit', async function (e) {
      e.preventDefault();
      var msg = lf.querySelector('.iwf-msg'), btn = lf.querySelector('button[type=submit]');
      busy(btn, true, 'Logging in…');
      try { var d = await post('/login', { email: lf.email.value, password: lf.password.value }); save(d); location.href = next || home; }
      catch (err) { show(msg, 'err', err.message); busy(btn, false); }
    });
  }

  // ---------------- FORGOT ----------------
  if (page === 'forgot') {
    var ff = document.getElementById('forgotForm');
    ff.addEventListener('submit', async function (e) {
      e.preventDefault();
      var msg = ff.querySelector('.iwf-msg'), btn = ff.querySelector('button[type=submit]');
      busy(btn, true, 'Sending…');
      try { await post('/forgot', { email: ff.email.value }); show(msg, 'ok', 'If an account exists for that email, a reset link is on its way. It works for 1 hour.'); ff.reset(); }
      catch (err) { show(msg, 'err', err.message); }
      busy(btn, false);
    });
  }

  // ---------------- RESET ----------------
  if (page === 'reset') {
    var rf = document.getElementById('resetForm'), t = qs('token');
    if (!t) show(rf.querySelector('.iwf-msg'), 'err', 'This link is missing its token. Please use the link from your email.');
    rf.addEventListener('submit', async function (e) {
      e.preventDefault();
      var msg = rf.querySelector('.iwf-msg'), btn = rf.querySelector('button[type=submit]');
      if (rf.password.value !== rf.confirm.value) return show(msg, 'err', 'The two passwords do not match.');
      busy(btn, true, 'Saving…');
      try { var d = await post('/reset', { token: t, password: rf.password.value }); save(d); location.href = home + '?reset=1'; }
      catch (err) { show(msg, 'err', err.message); busy(btn, false); }
    });
  }

  // ---------------- VERIFY ----------------
  if (page === 'verify') {
    var box = document.getElementById('verifyResult');
    (async function () {
      try {
        var d = await post('/verify', { token: qs('token') });
        try { if (token()) localStorage.setItem(ME_KEY, JSON.stringify(d.customer)); } catch (e) {}
        box.innerHTML = '<h2>Email <em>confirmed</em> ✓</h2><p class="sub">Thanks, ' + esc(d.customer.name) + '. Requests you made earlier with this email now appear in your account.</p><a class="btn btn-primary" href="/account/">Go to my account →</a>';
      } catch (err) {
        box.innerHTML = '<h2>Link <em>not valid</em></h2><p class="sub">' + esc(err.message) + '</p><a class="btn btn-primary" href="/account/">Go to my account →</a>';
      }
    })();
  }

  // ---------------- DASHBOARD ----------------
  if (page === 'dashboard') {
    if (!token()) { location.replace('/account/login.html?next=' + encodeURIComponent('/account/')); return; }
    var STEPS = ['new', 'contacted', 'quoted', 'paid', 'in_progress', 'completed'];
    var STEP_LABEL = { new: 'Received', contacted: 'In discussion', quoted: 'Quote shared', paid: 'Paid', in_progress: 'In progress', completed: 'Completed' };

    async function load() {
      var r = await fetch(API + '/me', { headers: { Authorization: 'Bearer ' + token() } });
      if (r.status === 401) { clear(); location.replace('/account/login.html?next=' + encodeURIComponent('/account/')); return; }
      var d = await r.json();
      try { localStorage.setItem(ME_KEY, JSON.stringify(d.customer)); } catch (e) {}
      render(d);
    }

    function render(d) {
      var c = d.customer;
      document.getElementById('hello').textContent = c.name.split(' ')[0];
      document.getElementById('profile').innerHTML =
        '<dl class="kv"><dt>Name</dt><dd>' + esc(c.name) + '</dd><dt>Email</dt><dd>' + esc(c.email) +
        (c.email_verified ? ' <span class="chip-ok">Verified</span>' : ' <span class="chip-warn">Not verified</span>') +
        '</dd><dt>Mobile</dt><dd>' + esc(c.phone) + '</dd><dt>Member since</dt><dd>' + fmtDate(c.created_at) + '</dd></dl>';
      var banner = document.getElementById('verifyBanner');
      banner.style.display = c.email_verified ? 'none' : 'flex';
      if (qs('welcome') === '1') { var w = document.getElementById('welcome'); w.style.display = 'block'; }
      if (qs('reset') === '1') { var rs = document.getElementById('resetOk'); rs.style.display = 'block'; }

      var list = document.getElementById('requests');
      document.getElementById('reqCount').textContent = d.requests.length;
      if (!d.requests.length) {
        list.innerHTML = '<div class="acc-empty"><strong>No requests yet.</strong><span>' +
          (c.email_verified ? 'Start one below, or browse our services.' : 'Confirm your email to see requests you made earlier with ' + esc(c.email) + '. Or start a new one below.') + '</span></div>';
      } else {
        list.innerHTML = d.requests.map(function (q) {
          var idx = STEPS.indexOf(q.status), closed = q.status === 'lost';
          var track = closed ? '<div class="acc-closed">This request was closed. Contact us if you would like to reopen it.</div>' :
            '<ol class="acc-track">' + STEPS.map(function (s, i) { return '<li class="' + (i < idx ? 'done' : i === idx ? 'now' : '') + '">' + STEP_LABEL[s] + '</li>'; }).join('') + '</ol>';
          return '<div class="acc-req"><div class="acc-req-top"><div><span class="kicker">Request #' + q.id + ' · ' + fmtDate(q.created_at) + '</span><h3>' + esc(q.service) + '</h3></div>' +
            '<span class="acc-status s-' + esc(q.status) + '">' + esc(q.status_label) + '</span></div>' + track +
            (q.quote ? '<p class="acc-quote">Your quote: <b>' + money(q.quote) + '</b>. Your advisor will share the payment link on WhatsApp.</p>' : '') +
            (q.message ? '<p class="acc-note">“' + esc(q.message) + '”</p>' : '') +
            '<div class="acc-req-foot">Last update ' + fmtDate(q.updated_at) + ' · <a href="https://wa.me/919319179754?text=' + encodeURIComponent('Hi, I have a question about request #' + q.id + ' (' + q.service + ')') + '" target="_blank" rel="noopener">Ask about this on WhatsApp</a></div></div>';
        }).join('');
      }
      var pay = document.getElementById('payments');
      pay.innerHTML = d.payments.length ? '<table class="acc-table"><thead><tr><th>Date</th><th>Plan</th><th>Amount</th><th>Status</th></tr></thead><tbody>' +
        d.payments.map(function (p) { return '<tr><td>' + fmtDate(p.created_at) + '</td><td>' + esc(p.plan || 'Service') + '</td><td>' + money(p.amount) + '</td><td><span class="acc-status s-' + (p.status === 'paid' ? 'completed' : 'new') + '">' + esc(p.status) + '</span></td></tr>'; }).join('') + '</tbody></table>'
        : '<div class="acc-empty"><span>No payments yet.</span></div>';
      document.getElementById('dash').style.display = 'block';
      document.getElementById('dashLoading').style.display = 'none';
    }

    document.getElementById('resend').addEventListener('click', async function () {
      var btn = this; busy(btn, true, 'Sending…');
      try { var d = await post('/resend-verification', {}, true); btn.textContent = d.already ? 'Already verified' : 'Sent. Check your inbox'; }
      catch (err) { btn.textContent = err.message.length < 40 ? err.message : 'Try again later'; }
      btn.disabled = true;
    });

    var nf = document.getElementById('newRequest');
    nf.addEventListener('submit', async function (e) {
      e.preventDefault();
      var msg = nf.querySelector('.iwf-msg'), btn = nf.querySelector('button[type=submit]');
      busy(btn, true, 'Sending…');
      try { await post('/requests', { service: nf.service.value, message: nf.message.value }, true); show(msg, 'ok', '✓ Request sent. An advisor will contact you shortly.'); nf.reset(); await load(); }
      catch (err) { show(msg, 'err', err.message); }
      busy(btn, false);
    });

    document.querySelectorAll('[data-logout]').forEach(function (b) { b.addEventListener('click', function (e) { e.preventDefault(); clear(); location.href = '/account/login.html'; }); });
    load().catch(function () { document.getElementById('dashLoading').textContent = 'Could not load your account. Please refresh.'; });
  }
})();
