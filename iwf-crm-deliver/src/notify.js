/**
 * Notifications — Email (nodemailer) + WhatsApp (provider-agnostic).
 *
 * Both are optional: if env vars aren't set, calls are logged and skipped,
 * so the CRM keeps working before you've wired up providers.
 */
const nodemailer = require('nodemailer');

// ---------- EMAIL ----------
// Team alerts go to TEAM_EMAIL (comma-separated list allowed).
// Default inbox: indiawisefilings077@gmail.com
const DEFAULT_TEAM_EMAIL = 'indiawisefilings077@gmail.com';
const CRM_URL = process.env.CRM_URL || 'https://indiawisefilings.com/crm/';

function teamEmails() {
  return (process.env.TEAM_EMAIL || DEFAULT_TEAM_EMAIL)
    .split(',').map(e => e.trim()).filter(Boolean).join(', ');
}

let mailer = null;
function getMailer() {
  if (mailer) return mailer;
  const user = process.env.SMTP_USER;
  let host = process.env.SMTP_HOST;
  // Gmail shortcut: SMTP_USER=...@gmail.com + SMTP_PASS=<16-char App Password> is enough.
  if (!host && user && /@gmail\.com$/i.test(user)) host = 'smtp.gmail.com';
  if (!host) return null;
  const port = parseInt(process.env.SMTP_PORT || (host === 'smtp.gmail.com' ? '465' : '587'), 10);
  mailer = nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
    auth: user ? { user, pass: process.env.SMTP_PASS } : undefined
  });
  return mailer;
}

function emailConfigured() { return !!getMailer(); }

// Called once at boot so a bad SMTP password shows up in the logs immediately.
async function verifyEmail() {
  const m = getMailer();
  if (!m) {
    console.log('[email] SMTP not configured: team alerts to ' + teamEmails() + ' will be logged, not sent.');
    return false;
  }
  try {
    await m.verify();
    console.log('[email] SMTP ready. Team alerts go to ' + teamEmails());
    return true;
  } catch (err) {
    console.error('[email] SMTP login failed: ' + err.message);
    return false;
  }
}

async function sendEmail(to, subject, html, opts = {}) {
  const m = getMailer();
  if (!m || !to) {
    console.log(`[email skipped] to=${to} subject="${subject}"`);
    return { skipped: true };
  }
  try {
    await m.sendMail({
      from: process.env.SMTP_FROM || (process.env.SMTP_USER ? `"IndiaWiseFilings" <${process.env.SMTP_USER}>` : '"IndiaWiseFilings" <noreply@indiawisefilings.com>'),
      to, subject, html,
      replyTo: opts.replyTo || undefined
    });
    return { sent: true };
  } catch (err) {
    console.error('[email error]', err.message);
    return { error: err.message };
  }
}

function notifyTeam(subject, html, opts = {}) {
  return sendEmail(teamEmails(), subject, html, opts);
}

// Escape anything typed by website visitors before it goes into an email.
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- WHATSAPP ----------
// Works with WATI, AiSensy, or Meta Cloud API. Set WHATSAPP_PROVIDER + creds.
// Default: logs only (so you can build before wiring a provider).
async function sendWhatsApp(phone, message, templateName = null) {
  const provider = process.env.WHATSAPP_PROVIDER;
  if (!provider || !phone) {
    console.log(`[whatsapp skipped] to=${phone} msg="${message?.slice(0, 50)}..."`);
    return { skipped: true };
  }

  // Normalise Indian numbers to 91XXXXXXXXXX
  let num = String(phone).replace(/\D/g, '');
  if (num.length === 10) num = '91' + num;

  try {
    if (provider === 'meta') {
      // Meta WhatsApp Cloud API
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${process.env.WHATSAPP_PHONE_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${process.env.WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: num,
            type: 'text',
            text: { body: message }
          })
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(data));
      return { sent: true, data };
    }

    if (provider === 'wati') {
      // WATI API
      const res = await fetch(
        `${process.env.WATI_ENDPOINT}/api/v1/sendSessionMessage/${num}?messageText=${encodeURIComponent(message)}`,
        {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${process.env.WATI_TOKEN}` }
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(JSON.stringify(data));
      return { sent: true, data };
    }

    console.log(`[whatsapp] unknown provider "${provider}"`);
    return { skipped: true };
  } catch (err) {
    console.error('[whatsapp error]', err.message);
    return { error: err.message };
  }
}

// ---------- READY-MADE MESSAGES ----------
function row(label, value) {
  return `<tr><td style="padding:6px 12px 6px 0;color:#666;vertical-align:top">${label}</td><td style="padding:6px 0"><b>${esc(value) || '—'}</b></td></tr>`;
}
function wrap(title, body) {
  return `<div style="font-family:Arial,sans-serif;font-size:14px;color:#222;max-width:560px">
    <h2 style="color:#b5541c;margin:0 0 12px">${title}</h2>${body}
    <p style="color:#888;font-size:12px;margin-top:24px">IndiaWiseFilings · indiawisefilings.com</p></div>`;
}

const templates = {
  newLeadToTeam: (lead) => ({
    subject: `New lead: ${lead.name} (${lead.service || 'General enquiry'})`,
    html: wrap('New lead received', `<table>
      ${row('Name', lead.name)}${row('Phone', lead.phone)}${row('Email', lead.email)}
      ${row('Service', lead.service)}${row('Message', lead.message)}${row('Source', lead.source)}
      ${row('Received', lead.created_at)}</table>
      <p><a href="https://wa.me/91${esc(String(lead.phone).replace(/\D/g, '').slice(-10))}">WhatsApp this lead</a> ·
      <a href="${CRM_URL}">Open CRM</a></p>`)
  }),
  paymentToTeam: (lead, order) => ({
    subject: `Payment received: ₹${order.amount} from ${lead ? lead.name : 'website checkout'} (${order.plan})`,
    html: wrap('Payment received', `<table>
      ${row('Amount', '₹' + order.amount)}${row('Plan', order.plan)}
      ${row('Razorpay payment', order.razorpay_payment_id)}${row('Razorpay order', order.razorpay_order_id)}
      ${lead ? row('Customer', lead.name) + row('Phone', lead.phone) + row('Email', lead.email) : ''}</table>
      <p><a href="${CRM_URL}">Open CRM</a></p>`)
  }),
  leadConfirmationEmail: (lead) => ({
    subject: 'We have received your request | IndiaWiseFilings',
    html: wrap(`Thanks, ${esc(lead.name)}`, `<p>We have received your request for <b>${esc(lead.service || 'our services')}</b>.
      An advisor will contact you on WhatsApp or phone shortly (Mon to Sat, 9:30 am to 7:00 pm IST).</p>
      <p>Need us sooner? WhatsApp <a href="https://wa.me/919319179754">+91 93191 79754</a> or reply to this email.</p>`)
  }),
  statusEmail: (lead, status) => {
    const msg = templates.statusUpdate(lead, status);
    if (!msg) return null;
    return { subject: `Update on your ${lead.service || 'request'} | IndiaWiseFilings`, html: wrap('Status update', `<p>${esc(msg)}</p>`) };
  },
  welcomeToLead: (lead) =>
    `Hi ${lead.name}, thanks for reaching out to IndiaWiseFilings about ${lead.service || 'our services'}! ` +
    `One of our experts will call you within 30 minutes. Team IWF`,
  customerVerify: (customer, link) => ({
    subject: 'Confirm your email | IndiaWiseFilings',
    html: wrap(`Welcome, ${esc(customer.name)}`, `<p>Please confirm your email address to finish setting up your IndiaWiseFilings account.</p>
      <p><a href="${esc(link)}" style="display:inline-block;background:#1a1410;color:#fff;padding:10px 18px;border-radius:20px;text-decoration:none">Confirm my email</a></p>
      <p style="color:#666">This link works for 48 hours. If you did not create an account, you can ignore this email.</p>`)
  }),
  customerReset: (customer, link) => ({
    subject: 'Reset your password | IndiaWiseFilings',
    html: wrap('Reset your password', `<p>Hi ${esc(customer.name)}, we received a request to reset your password.</p>
      <p><a href="${esc(link)}" style="display:inline-block;background:#1a1410;color:#fff;padding:10px 18px;border-radius:20px;text-decoration:none">Choose a new password</a></p>
      <p style="color:#666">This link works for 1 hour and can be used once. If you did not ask for this, ignore this email and your password stays the same.</p>`)
  }),
  newCustomerToTeam: (customer) => ({
    subject: `New customer account: ${customer.name}`,
    html: wrap('New customer account', `<table>${row('Name', customer.name)}${row('Email', customer.email)}${row('Phone', customer.phone)}</table>
      <p><a href="${CRM_URL}">Open CRM</a></p>`)
  }),
  staffRequestToTeam: (user) => ({
    subject: `Staff access request: ${user.name}`,
    html: wrap('Someone wants to join the CRM', `<table>${row('Name', user.name)}${row('Email', user.email)}${row('Phone', user.phone)}${row('Note', user.note)}</table>
      <p>An admin can approve or reject this in the CRM under <b>Team</b>.</p><p><a href="${CRM_URL}">Open CRM</a></p>`)
  }),
  staffApproved: (user, link) => ({
    subject: 'Your CRM access is approved | IndiaWiseFilings',
    html: wrap(`You're in, ${esc(user.name)}`, `<p>Your request to join the IndiaWiseFilings CRM has been approved. Sign in with the email and password you chose.</p>
      <p><a href="${esc(link)}">Open the CRM</a></p>`)
  }),
  statusUpdate: (lead, status) => {
    const map = {
      contacted: `Hi ${lead.name}, our advisor has reviewed your request for ${lead.service}. We'll share next steps shortly.`,
      quoted: `Hi ${lead.name}, your quote for ${lead.service} is ready: ₹${lead.value}. Reply YES to proceed.`,
      paid: `Hi ${lead.name}, payment received! Your ${lead.service} filing has started. We'll keep you updated here.`,
      in_progress: `Hi ${lead.name}, good news: your ${lead.service} is now being processed by our team.`,
      completed: `Hi ${lead.name}, your ${lead.service} is complete! Documents are in your dashboard. Thank you for choosing IWF.`
    };
    return map[status] || null;
  }
};

module.exports = { sendEmail, notifyTeam, sendWhatsApp, templates, verifyEmail, emailConfigured, teamEmails };
