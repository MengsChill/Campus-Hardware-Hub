/* ============================================================
   Campus Hardware Lending System – Server
   Express + PostgreSQL (Supabase) + bcrypt + HttpOnly sessions
   Run: npm run dev   →  http://localhost:3000
   ============================================================ */

// Dates like "today" and handover times are Malaysia time, whatever the host's clock is set to
// (Render runs on UTC, 8 hours behind). Must be set before anything reads the clock.
process.env.TZ = process.env.TZ || 'Asia/Kuala_Lumpur';

const path    = require('node:path');
const express = require('express');
const cookieParser = require('cookie-parser');

const { db, ready } = require('./server/db');
const storage = require('./server/storage');
const { HttpError, getSessionUser, now } = require('./server/helpers');
const auth    = require('./server/routes/auth');
const tools   = require('./server/routes/tools');
const loans   = require('./server/routes/loans');
const account = require('./server/routes/account');
const admin   = require('./server/routes/admin');
const disputes = require('./server/routes/disputes');
const reviews = require('./server/routes/reviews');
const support = require('./server/routes/support');
const wallet  = require('./server/routes/wallet');

const PORT = process.env.PORT || 3000;
const ROOT = path.join(__dirname, 'public');   // front-end files (HTML, CSS, JS)

const app = express();
app.disable('x-powered-by');
// Render puts one proxy in front of the app. Trusting it makes req.ip the visitor's real
// address, so the admin-code lockout counts each visitor separately instead of everyone together.
app.set('trust proxy', 1);
app.use(cookieParser());

// Wait for the database tables to exist before handling the first request.
app.use((req, res, next) => ready.then(() => next(), next));

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
  });
  next();
});

/* ── API ──────────────────────────────────────────── */
// CSRF protection: state-changing API calls must be JSON, which a cross-site
// HTML form cannot send. Combined with SameSite=Lax cookies.
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && !req.is('application/json')) {
    return res.status(415).json({ error: 'Requests must be sent as JSON.' });
  }
  next();
});
// API answers depend on who is signed in, so browsers must never reuse a cached copy
// (otherwise a tab could show the previous account's data after switching users).
app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.use('/api', express.json({ limit: '8mb' }));   // room for one resized photo

app.use('/api/auth',  auth.router);
app.use('/api/tools', tools.router);
app.use('/api/loans', loans.router);
app.use('/api/me',    account.router);
app.use('/api/users', account.usersRouter);
app.use('/api/disputes', disputes.router);
app.use('/api/reviews', reviews.router);
app.use('/api/support', support.router);
app.use('/api/wallet', wallet.router);
app.use('/api/admin', admin.router);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

// Errors from route handlers → consistent JSON responses.
app.use('/api', (err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, fields: err.fields });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The upload is too large.' });
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
  // 23505 = PostgreSQL "unique value already exists", e.g. two sign-ups with the same email at the
  // same moment both pass the "already registered?" check, and the database stops the second one.
  if (err.code === '23505') return res.status(409).json({ error: 'This already exists. Refresh the page and try again.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server. Please try again.' });
});

/* ── Uploaded images (signed-in users only) ───────── */
app.use('/uploads', (req, res, next) => getSessionUser(req).then(user => (user ? next() : res.status(401).end()), next),
  storage.serve);

/* ── Pages ────────────────────────────────────────── */
const sendPage = name => (req, res) => res.sendFile(path.join(ROOT, name));

const STUDENT_PAGES = ['my-tools', 'requests', 'my-loans', 'history', 'checkout', 'chat', 'wallet'];
const ADMIN_PAGES   = ['manage-tools', 'manage-users', 'bookings', 'reports'];
const SHARED_PAGES  = ['dashboard', 'catalog', 'disputes', 'notifications', 'profile', 'support'];

// Signed in → skip the auth pages.
const redirectIfSignedIn = (req, res, next) => getSessionUser(req).then(user => (user ? res.redirect('/dashboard.html') : next()), next);

// Pages behind the login; the Back button can't show them after logout.
const guardPage = role => async (req, res, next) => {
  let user;
  try { user = await getSessionUser(req); } catch (err) { return next(err); }
  if (!user) return res.redirect('/login.html');
  if (role && user.role !== role) return res.redirect('/dashboard.html');
  res.set('Cache-Control', 'no-store');
  next();
};

// The site address opens the sign-in page (or the dashboard if already signed in).
app.get(['/', '/index.html'], (req, res, next) => getSessionUser(req).then(user => res.redirect(user ? '/dashboard.html' : '/login.html'), next));
app.get('/login.html',    redirectIfSignedIn, sendPage('login.html'));
app.get('/register.html', redirectIfSignedIn, sendPage('register.html'));
SHARED_PAGES.forEach(p  => app.get(`/${p}.html`, guardPage(null),      sendPage(`${p}.html`)));
STUDENT_PAGES.forEach(p => app.get(`/${p}.html`, guardPage('student'), sendPage(`${p}.html`)));
ADMIN_PAGES.forEach(p   => app.get(`/${p}.html`, guardPage('admin'),   sendPage(`${p}.html`)));
app.get(['/favicon.ico', '/favicon.svg'], (req, res) => res.type('image/svg+xml').sendFile(path.join(ROOT, 'favicon.svg')));
app.use('/css', express.static(path.join(ROOT, 'css'), { maxAge: 0 }));  // browsers re-check for updates
app.use('/js',  express.static(path.join(ROOT, 'js'),  { maxAge: 0 }));

/* ── Background jobs ──────────────────────────────── */
async function jobs() {
  try {
    await db.run('DELETE FROM sessions WHERE expires_at <= ?', now());
    await loans.runJobs();
  } catch (err) {
    console.error('[jobs]', err.message);
  }
}

async function start() {
  try {
    await ready;
    await storage.setup();
  } catch (err) {
    console.error('Could not start:', err.message);
    process.exit(1);
  }
  await jobs();
  setInterval(jobs, 5 * 60 * 1000).unref();

  app.listen(PORT, () => {
    console.log(`Campus Hardware Lending System running at http://localhost:${PORT}`);
  });
}

// `node server.js` starts the server; tests import the app without listening.
if (require.main === module) start();

module.exports = app;
