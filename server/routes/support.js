/* ============================================================
   Contact admin: students send a question (support ticket),
   an admin writes one reply and the ticket is marked resolved.
   ============================================================ */

const express = require('express');
const { db } = require('../db');
const { cleanText, cleanMultiline, fail, handle, requireAuth, requireStudent, requireAdmin } = require('../helpers');

const router = express.Router();

const SUBJECT_MAX = 100;
const MESSAGE_MAX = 2000;

const ticketRow = t => ({
  id: t.id,
  subject: t.subject,
  message: t.message,
  status: t.status,
  reply: t.reply,
  repliedAt: t.replied_at,
  createdAt: t.created_at,
  ...(t.full_name !== undefined ? { user: { id: t.user_id, name: t.full_name, email: t.email, campusId: t.campus_id } } : {}),
});

// Students see their own tickets; admins see everyone's (open ones first).
router.get('/', requireAuth, handle(async (req, res) => {
  if (req.user.role === 'admin') {
    const rows = await db.all(`
      SELECT s.*, u.full_name, u.email, u.campus_id
      FROM support_tickets s JOIN users u ON u.id = s.user_id
      ORDER BY s.status = 'open' DESC, s.id DESC`);
    return res.json({ tickets: rows.map(ticketRow) });
  }
  const rows = await db.all('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY id DESC', req.user.id);
  res.json({ tickets: rows.map(ticketRow) });
}));

router.post('/', requireStudent, handle(async (req, res) => {
  const subject = cleanText(req.body?.subject, SUBJECT_MAX);
  const message = cleanMultiline(req.body?.message, MESSAGE_MAX);
  const fields = {};
  if (!subject) fields.subject = 'Enter a subject.';
  if (!message) fields.message = 'Enter your question.';
  if (Object.keys(fields).length) fail(400, 'Please fill in both fields.', fields);

  const id = await db.insert('INSERT INTO support_tickets (user_id, subject, message) VALUES (?, ?, ?)', req.user.id, subject, message);
  res.status(201).json({ message: 'Your question has been sent to the admin.', id });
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
