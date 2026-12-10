/* ============================================================
   Contact admin: students send a question (support ticket),
   an admin writes one reply and the ticket is marked resolved.
   Visitors on the sign-in page can also send one (/guest).
   ============================================================ */

const express = require('express');
const { db } = require('../db');
const { cleanText, cleanMultiline, normalizeEmail, fail, handle, requireAuth, requireStudent, requireAdmin } = require('../helpers');

const router = express.Router();

const SUBJECT_MAX = 100;
const MESSAGE_MAX = 2000;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Sign-in page messages need no account, so limit how many one address can send.
const GUEST_LIMIT = 5;
const GUEST_WINDOW_MS = 60 * 60 * 1000;
const guestSends = new Map();   // ip → send times (ms)

function guestAllowed(ip) {
  const cutoff = Date.now() - GUEST_WINDOW_MS;
  for (const [key, times] of guestSends) {   // forget old entries so the map stays small
    const recent = times.filter(t => t > cutoff);
    if (recent.length) guestSends.set(key, recent); else guestSends.delete(key);
  }
  const times = guestSends.get(ip) || [];
  if (times.length >= GUEST_LIMIT) return false;
  guestSends.set(ip, [...times, Date.now()]);
  return true;
}

const ticketRow = t => ({
  id: t.id,
  subject: t.subject,
  message: t.message,
  status: t.status,
  reply: t.reply,
  repliedAt: t.replied_at,
  createdAt: t.created_at,
  fromSignIn: !!t.guest_email,
  ...('full_name' in t ? {
    user: {
      id: t.user_id,
      name: t.guest_name || t.full_name,
      email: t.guest_email || t.email,
      campusId: t.campus_id,
    },
  } : {}),
});

function readQuestion(body, fields) {
  const subject = cleanText(body?.subject, SUBJECT_MAX);
  const message = cleanMultiline(body?.message, MESSAGE_MAX);
  if (!subject) fields.subject = 'Enter a subject.';
  if (!message) fields.message = 'Enter your question.';
  return { subject, message };
}

// Students see their own tickets; admins see everyone's (open ones first).
router.get('/', requireAuth, handle(async (req, res) => {
  if (req.user.role === 'admin') {
    const rows = await db.all(`
      SELECT s.*, u.full_name, u.email, u.campus_id
      FROM support_tickets s LEFT JOIN users u ON u.id = s.user_id
      ORDER BY s.status = 'open' DESC, s.id DESC`);
    return res.json({ tickets: rows.map(ticketRow) });
  }
  const rows = await db.all('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY id DESC', req.user.id);
  res.json({ tickets: rows.map(ticketRow) });
}));

router.post('/', requireStudent, handle(async (req, res) => {
  const fields = {};
  const { subject, message } = readQuestion(req.body, fields);
  if (Object.keys(fields).length) fail(400, 'Please fill in both fields.', fields);

  const id = await db.insert('INSERT INTO support_tickets (user_id, subject, message) VALUES (?, ?, ?)', req.user.id, subject, message);
  res.status(201).json({ message: 'Your question has been sent to the admin.', id });
}));

// From the sign-in page. If the email belongs to an account, the reply also shows on
// that account's Contact Admin page. The answer is the same either way, so this
// can't be used to find out which emails are registered.
router.post('/guest', handle(async (req, res) => {
  const fields = {};
  const name = cleanText(req.body?.name, 80);
  const email = normalizeEmail(req.body?.email).slice(0, 120);
  if (!name) fields.name = 'Enter your name.';
  if (!EMAIL_REGEX.test(email)) fields.email = 'Enter a valid email address so the admin can reply.';
  const { subject, message } = readQuestion(req.body, fields);
  if (Object.keys(fields).length) fail(400, 'Please fill in all fields.', fields);
  if (!guestAllowed(req.ip)) fail(429, 'Too many messages sent. Please try again later.');

  const account = await db.get('SELECT id FROM users WHERE email = ?', email);
  await db.insert('INSERT INTO support_tickets (user_id, guest_name, guest_email, subject, message) VALUES (?, ?, ?, ?, ?)',
    account?.id ?? null, name, email, subject, message);
  res.status(201).json({ message: `Your message has been sent. The admin will reply to ${email}.` });
}));

router.post('/:id/reply', requireAdmin, handle(async (req, res) => {
  const reply = cleanMultiline(req.body?.reply, MESSAGE_MAX);
  if (!reply) fail(400, 'Enter a reply.', { reply: 'Enter a reply.' });
  const ticket = await db.get('SELECT id, status FROM support_tickets WHERE id = ?', Number(req.params.id));
  if (!ticket) fail(404, 'Request not found.');
  if (ticket.status !== 'open') fail(409, 'This request has already been answered.');

  await db.run(`UPDATE support_tickets SET reply = ?, status = 'resolved', replied_by = ?, replied_at = now_text() WHERE id = ?`,
    reply, req.user.id, ticket.id);
  res.json({ message: 'Reply sent.' });
}));

module.exports = { router };
