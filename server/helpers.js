/* ============================================================
   Shared server helpers: sessions, guards, notifications,
   Trust Points, escrow ledger, image uploads, dates.
   ============================================================ */

const crypto = require('node:crypto');
const { db } = require('./db');
const config = require('./config');
const storage = require('./storage');
const { PROGRAMMES } = require('../public/js/field-rules.js');

const IS_PROD        = process.env.NODE_ENV === 'production';
const SESSION_COOKIE = 'chh_session';
const SESSION_HOURS  = 12;
const REMEMBER_DAYS  = 30;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const CATEGORIES = {
  electrical: 'Electrical & Electronics',
  mechanical: 'Mechanical & Hand Tools',
  measuring:  'Measuring Instruments',
  computing:  'Computing & Boards',
  others:     'Others',
};
const CONDITIONS = { new: 'Like new', good: 'Good', fair: 'Fair', worn: 'Worn' };

// Booking status groups
const COMMITTED = ['confirmed', 'active', 'return_pending', 'disputed'];          // dates are blocked for others
const OPEN      = ['awaiting_payment', 'pending', ...COMMITTED];                  // not finished yet
const FINAL     = ['completed', 'cancelled', 'declined', 'voided'];
const sqlList   = list => list.map(s => `'${s}'`).join(',');

/* ── Small utilities ──────────────────────────────── */
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const now    = () => Date.now();
const normalizeEmail = value => String(value || '').trim().toLowerCase();
const cleanText = (value, max) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const cleanMultiline = (value, max) => String(value ?? '').trim().replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').slice(0, max);
const ref = prefix => `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
const rm = sen => `RM ${(sen / 100).toFixed(2)}`;
/** plural(1, 'day') → '1 day', plural(3, 'day') → '3 days'. */
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** A moment (default: now) in the database's UTC text format 'YYYY-MM-DD HH:MM:SS'. */
const sqlTime = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const imageUrl = relPath => (relPath ? '/uploads/' + relPath : null);

const today = () => new Date().toLocaleDateString('en-CA');          // YYYY-MM-DD, server local time
function addDays(dateStr, days) {
  const d = new Date(dateStr + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString('en-CA');
}
function daysBetween(from, to) {
  return Math.round((new Date(to + 'T00:00:00') - new Date(from + 'T00:00:00')) / 86400000);
}
const isDateStr = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(value + 'T00:00:00').getTime());
const isDateTimeStr = value => /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/.test(value) && !Number.isNaN(new Date(value.replace(' ', 'T')).getTime());

class HttpError extends Error {
  constructor(status, message, fields) { super(message); this.status = status; this.fields = fields; }
}
/** Stop the request with an error message, e.g. fail(404, 'Booking not found.'). */
const fail = (status, message, fields) => { throw new HttpError(status, message, fields); };
/** Wrap an async route so any error (including fail()) goes to the error handler in server.js. */
const handle = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Run several statements atomically (fn is async; its queries join the transaction). */
const transaction = fn => db.transaction(fn);

/** Run a `SELECT COUNT(*) AS n …` (or any query returning a column named n) and return n. */
const count = async (sql, ...params) => (await db.get(sql, ...params)).n;

async function ratingSummary(where, param) {
  const row = await db.get(`SELECT ROUND(AVG(rating), 1) AS avg, COUNT(*) AS n FROM reviews WHERE ${where} AND removed = 0`, param);
  return { average: row.avg, count: row.n };
}

function publicUser(row) {
  return {
    id: row.id,
    role: row.role,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    campusId: row.campus_id,
    department: row.department,
    departmentName: PROGRAMMES[row.department] || (row.role === 'admin' ? 'Administration' : row.department),
    avatar: imageUrl(row.avatar_path),
    status: row.status,
    trustPoints: row.trust_points,
    flagged: !!row.flagged,
    createdAt: row.created_at,
  };
}

function canRateInChat(loan) {
  // Payment and pickup must both have happened, and the return must be settled.
  return loan.status === 'completed' && !!loan.paid_at && !!loan.handed_over_at && !!loan.returned_at;
}

/* ── Sessions ─────────────────────────────────────── */
// The site checks its notification count every 30 seconds while visible.
const ONLINE_FOR = 75_000;
const lastActive = new Map();

function isUserOnline(userId) {
  return (lastActive.get(userId) || 0) > now() - ONLINE_FOR;
}

setInterval(() => {
  for (const userId of lastActive.keys()) {
    if (!isUserOnline(userId)) lastActive.delete(userId);
  }
}, ONLINE_FOR).unref();

async function createSession(res, userId, remember) {
  const token  = crypto.randomBytes(32).toString('base64url');
  const maxAge = remember ? REMEMBER_DAYS * 24 * 3600 * 1000 : SESSION_HOURS * 3600 * 1000;
  await db.run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256(token), userId, now() + maxAge);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, secure: IS_PROD, sameSite: 'lax', path: '/',
    ...(remember ? { maxAge } : {}),
  });
}

/** The signed-in user for this request (or null). Looked up once, then remembered on req. */
async function getSessionUser(req) {
  if (req._user !== undefined) return req._user;
  const token = req.cookies[SESSION_COOKIE];
  req._user = null;
  if (token) {
    // Only the token's hash is stored, so a leaked database cannot be used to sign in.
    const user = await db.get(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
                               WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`, sha256(token), now());
    if (user) req._user = user;
  }
  return req._user;
}

async function requireAuth(req, res, next) {
  let user;
  try { user = await getSessionUser(req); } catch (err) { return next(err); }
  if (!user) return res.status(401).json({ error: 'Please sign in to continue.' });
  req.user = user;
  if (user.role === 'student') lastActive.set(user.id, now());
  next();
}
function requireAdmin(req, res, next) {
  requireAuth(req, res, () => (req.user.role === 'admin' ? next() : res.status(403).json({ error: 'Admin access only.' })));
}
function requireStudent(req, res, next) {
  requireAuth(req, res, () => (req.user.role === 'student' ? next() : res.status(403).json({ error: 'Only student accounts can borrow or lend hardware.' })));
}

/* ── Notifications & history ──────────────────────── */
async function notify(userId, title, body, link = null) {
  await db.run('INSERT INTO notifications (user_id, title, body, link) VALUES (?, ?, ?, ?)', userId, title, body, link);
}
async function notifyAdmins(title, body, link) {
  for (const admin of await db.all("SELECT id FROM users WHERE role = 'admin' AND status = 'active'")) {
    await notify(admin.id, title, body, link);
  }
}
async function logEvent(loanId, actorId, action, note = null) {
  await db.run('INSERT INTO loan_events (loan_id, actor_id, action, note) VALUES (?, ?, ?, ?)', loanId, actorId, action, note);
}

/* ── Trust Points ─────────────────────────────────── */
/** Change a user's Trust Points, record why, and flag the account if it drops too low. */
async function adjustTrust(userId, delta, reason, refType = null, refId = null) {
  if (!delta) return;
  // Add in one statement (not read-then-write), so two changes at the same moment both count.
  const user = await db.get(`UPDATE users SET trust_points = trust_points + ? WHERE id = ? AND role = 'student'
                             RETURNING trust_points, flagged, full_name`, delta, userId);
  if (!user) return;
  const balance = user.trust_points;
  await db.run('INSERT INTO trust_events (user_id, delta, balance, reason, ref_type, ref_id) VALUES (?, ?, ?, ?, ?, ?)', userId, delta, balance, reason, refType, refId);
  await notify(userId, delta > 0 ? `+${delta} Trust Points` : `${delta} Trust Points`, `${reason}. Your balance is now ${balance}.`, 'profile.html');

  if (balance < config.TRUST_FLAG_BELOW && !user.flagged) {
    await db.run("UPDATE users SET flagged = 1, flagged_at = now_text() WHERE id = ?", userId);
    await notifyAdmins('Account flagged', `${user.full_name} dropped to ${balance} Trust Points and needs review.`, 'manage-users.html?filter=flagged');
  }
}

/* ── Escrow ledger ────────────────────────────────── */
async function addTransaction(loanId, userId, type, amount, prefix, extra = {}) {
  if (amount <= 0) return null;
  const reference = ref(prefix);
  await db.run(`INSERT INTO transactions (loan_id, user_id, type, amount, method, card_last4, reference, note)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, loanId, userId, type, amount, extra.method || null, extra.last4 || null, reference, extra.note || null);
  return reference;
}

/** Money still held in escrow for a booking (sen). */
async function escrowBalance(loanId) {
  const row = await db.get(`SELECT
      COALESCE(SUM(CASE WHEN type = 'payment' THEN amount END), 0) AS paid_in,
      COALESCE(SUM(CASE WHEN type != 'payment' THEN amount END), 0) AS paid_out
    FROM transactions WHERE loan_id = ?`, loanId);
  return row.paid_in - row.paid_out;
}

/** Refund everything still held for a booking to the borrower. */
async function refundAll(loan, note) {
  const amount = await escrowBalance(loan.id);
  return amount > 0 ? { amount, reference: await addTransaction(loan.id, loan.borrower_id, 'refund', amount, 'RFD', { note }) } : null;
}

/* ── Image uploads ────────────────────────────────── */
const SIGNATURES = {
  jpg:  buf => buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF,
  png:  buf => buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])),
  webp: buf => buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP',
};

async function saveImage(dataUrl, folder) {
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!match) fail(400, 'Please upload a JPG, PNG or WebP image.');
  const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > MAX_IMAGE_BYTES) fail(400, 'Image is too large (max 5 MB).');
  if (!SIGNATURES[ext](buffer)) fail(400, 'The file is not a valid image.');
  const relPath = `${folder}/${crypto.randomBytes(16).toString('hex')}.${ext}`;
  await storage.save(relPath, buffer);
  return relPath;
}

const deleteImage = relPath => storage.remove(relPath);

module.exports = {
  config, IS_PROD, SESSION_COOKIE, CATEGORIES, CONDITIONS,
  COMMITTED, OPEN, FINAL, sqlList,
  sha256, now, normalizeEmail, cleanText, cleanMultiline, ref, rm, plural, sqlTime, today, addDays, daysBetween, isDateStr, isDateTimeStr,
  HttpError, fail, handle, transaction, count, ratingSummary, publicUser, canRateInChat,
  createSession, getSessionUser, requireAuth, requireAdmin, requireStudent, isUserOnline,
  notify, notifyAdmins, logEvent, adjustTrust, addTransaction, escrowBalance, refundAll,
  saveImage, deleteImage, imageUrl,
};
