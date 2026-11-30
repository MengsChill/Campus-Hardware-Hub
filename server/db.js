/* ============================================================
   Database: schema and demo seed data
   ============================================================ */

const path   = require('node:path');
const fs     = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const config = require('./config');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE  = path.join(DATA_DIR, 'campus.db');
const SCHEMA_VERSION = 2;
const BCRYPT_ROUNDS = 12;

fs.mkdirSync(DATA_DIR, { recursive: true });

// A database from the first prototype has a different structure; keep it as a
// backup and start fresh rather than attempting a risky migration.
if (fs.existsSync(DB_FILE)) {
  const probe = new DatabaseSync(DB_FILE);
  const version = probe.prepare('PRAGMA user_version').get().user_version;
  const hasUsers = probe.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  probe.close();
  if (hasUsers && version < SCHEMA_VERSION) {
    const backup = path.join(DATA_DIR, `campus.v${version || 1}.backup.db`);
    fs.renameSync(DB_FILE, backup);
    for (const ext of ['-wal', '-shm']) fs.rmSync(DB_FILE + ext, { force: true });
    console.log(`Old database moved to ${path.relative(process.cwd(), backup)}; created a new one.`);
  }
}

const db = new DatabaseSync(DB_FILE);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  /* ── Module 1: users & Trust Points ── */
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    role          TEXT NOT NULL DEFAULT 'student',        -- student | admin
    full_name     TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    phone         TEXT,
    whatsapp      TEXT,
    campus_id     TEXT UNIQUE,
    department    TEXT,
    password_hash TEXT NOT NULL,
    avatar_path   TEXT,
    status        TEXT NOT NULL DEFAULT 'active',         -- active | suspended | deactivated
    trust_points  INTEGER NOT NULL DEFAULT ${config.TRUST_START},
    flagged       INTEGER NOT NULL DEFAULT 0,
    flagged_at    TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS trust_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delta      INTEGER NOT NULL,
    balance    INTEGER NOT NULL,
    reason     TEXT NOT NULL,
    ref_type   TEXT,
    ref_id     INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS login_attempts (
    email TEXT PRIMARY KEY, failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0, last_failed_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS admin_code_attempts (
    key TEXT PRIMARY KEY, failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until INTEGER NOT NULL DEFAULT 0, last_failed_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS password_resets (
    email TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
  );

  /* ── Module 2: listings ── */
  CREATE TABLE IF NOT EXISTS tools (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name           TEXT NOT NULL,
    category       TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    specs          TEXT NOT NULL DEFAULT '',
    condition      TEXT NOT NULL DEFAULT 'good',
    location       TEXT NOT NULL DEFAULT '',
    max_days       INTEGER NOT NULL DEFAULT 7,
    daily_rate     INTEGER NOT NULL DEFAULT 0,             -- sen (RM × 100)
    deposit        INTEGER NOT NULL DEFAULT 0,             -- sen
    status         TEXT NOT NULL DEFAULT 'available',      -- available | maintenance | removed
    removed_reason TEXT,
    created_at     TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS tool_photos (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    tool_id  INTEGER NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
    path     TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );

  /* ── Modules 3 & 4: bookings, payment, handover ──
     awaiting_payment → pending (paid, negotiating handover) → confirmed (PIN issued)
       → active (PIN verified) → return_pending → completed
     ↘ cancelled / declined / voided (full refund)     ↘ disputed → completed            */
  CREATE TABLE IF NOT EXISTS loans (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    tool_id           INTEGER NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
    borrower_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    owner_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    start_date        TEXT NOT NULL,
    end_date          TEXT NOT NULL,                       -- due date
    days              INTEGER NOT NULL,
    daily_rate        INTEGER NOT NULL,
    rental_total      INTEGER NOT NULL,
    deposit           INTEGER NOT NULL,
    message           TEXT NOT NULL DEFAULT '',
    status            TEXT NOT NULL DEFAULT 'awaiting_payment',
    awaiting          TEXT NOT NULL DEFAULT 'lender',      -- who must respond to the handover proposal
    handover_time     TEXT,
    handover_location TEXT,
    pin               TEXT,
    pin_attempts      INTEGER NOT NULL DEFAULT 0,
    pin_locked_until  INTEGER NOT NULL DEFAULT 0,
    owner_note        TEXT,
    paid_at           TEXT,
    confirmed_at      TEXT,
    handed_over_at    TEXT,
    returned_at       TEXT,
    return_photo      TEXT,
    return_note       TEXT,
    inspected_at      TEXT,
    completed_at      TEXT,
    cancelled_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
    cancel_reason     TEXT,
    created_at        TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS handover_proposals (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id       INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    proposer_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    handover_time TEXT NOT NULL,
    location      TEXT NOT NULL,
    message       TEXT,
    status        TEXT NOT NULL DEFAULT 'open',            -- open | accepted | declined | superseded
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );
  -- Escrow ledger. payment = money in from the borrower; everything else = money out.
  CREATE TABLE IF NOT EXISTS transactions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id    INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type       TEXT NOT NULL,                              -- payment | release_fee | refund | deposit_deduction
    amount     INTEGER NOT NULL,                           -- sen
    method     TEXT,                                       -- card | fpx (payments only)
    card_last4 TEXT,
    reference  TEXT NOT NULL,
    note       TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS loan_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL, note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id    INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    read_at    TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  /* ── Module 5: disputes ── */
  CREATE TABLE IF NOT EXISTS disputes (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id        INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    filed_by       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    against_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type           TEXT NOT NULL,                          -- damage | lost | not_returned
    description    TEXT NOT NULL,
    claim_amount   INTEGER NOT NULL DEFAULT 0,             -- sen requested from the deposit
    status         TEXT NOT NULL DEFAULT 'open',           -- open | resolved | dismissed | settled
    deduction      INTEGER,
    violation      INTEGER NOT NULL DEFAULT 0,
    penalty_points INTEGER NOT NULL DEFAULT 0,
    admin_note     TEXT,
    decided_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
    decided_at     TEXT,
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS dispute_evidence (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dispute_id INTEGER NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS dispute_statements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dispute_id INTEGER NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS dispute_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    dispute_id INTEGER NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL, note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  /* ── Module 6: reviews ── */
  CREATE TABLE IF NOT EXISTS reviews (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    loan_id        INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    reviewer_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_type    TEXT NOT NULL,                          -- user | tool
    target_user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    tool_id        INTEGER REFERENCES tools(id) ON DELETE CASCADE,
    rating         INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
    comment        TEXT NOT NULL DEFAULT '',
    comment_hidden INTEGER NOT NULL DEFAULT 0,
    removed        INTEGER NOT NULL DEFAULT 0,
    removed_reason TEXT,
    bonus_points   INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at     TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (loan_id, reviewer_id, target_type)
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL,
    link TEXT,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_tools_owner    ON tools(owner_id);
  CREATE INDEX IF NOT EXISTS idx_photos_tool    ON tool_photos(tool_id, position);
  CREATE INDEX IF NOT EXISTS idx_loans_tool     ON loans(tool_id, status);
  CREATE INDEX IF NOT EXISTS idx_loans_borrower ON loans(borrower_id, status);
  CREATE INDEX IF NOT EXISTS idx_loans_owner    ON loans(owner_id, status);
  CREATE INDEX IF NOT EXISTS idx_tx_loan        ON transactions(loan_id);
  CREATE INDEX IF NOT EXISTS idx_messages_loan  ON messages(loan_id, id);
  CREATE INDEX IF NOT EXISTS idx_disputes_loan  ON disputes(loan_id);
  CREATE INDEX IF NOT EXISTS idx_reviews_user   ON reviews(target_user_id);
  CREATE INDEX IF NOT EXISTS idx_reviews_tool   ON reviews(tool_id);
  CREATE INDEX IF NOT EXISTS idx_notif_user     ON notifications(user_id, is_read);
  PRAGMA user_version = ${SCHEMA_VERSION};
`);

/* ── Demo data (only on a brand-new database) ─────── */
const DEMO_USERS = [
  { key: 'admin',  role: 'admin',   fullName: 'System Admin',  email: 'admin@admin.com',            password: 'Admin#Lab2026',  campusId: 'ADMIN001',   department: 'admin' },
  { key: 'ahmad',  role: 'student', fullName: 'Ahmad Ridhwan', email: 'ahmad@student.tarc.edu.my',  password: 'Borrow#Tools26', campusId: '21WMR12345', department: 'electrical' },
  { key: 'sara',   role: 'student', fullName: 'Sara Wong',     email: 'sara@student.tarc.edu.my',   password: 'Lend#Gadget26',  campusId: '22WMR54321', department: 'cs' },
  { key: 'daniel', role: 'student', fullName: 'Daniel Tan',    email: 'daniel@student.tarc.edu.my', password: 'Probe#Scope26',  campusId: '23WMR77777', department: 'mechanical' },
];

function seed() {
  if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n > 0) return;

  const ts  = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const run = (sql, ...params) => Number(db.prepare(sql).run(...params).lastInsertRowid);

  const u = {};
  for (const x of DEMO_USERS) {
    u[x.key] = run(`INSERT INTO users (role, full_name, email, phone, whatsapp, campus_id, department, password_hash, created_at)
                    VALUES (?, ?, ?, '011-12345678', '011-12345678', ?, ?, ?, ?)`,
      x.role, x.fullName, x.email, x.campusId, x.department, bcrypt.hashSync(x.password, BCRYPT_ROUNDS), ts(-40));
  }

  // No hardware is seeded: students add their own listings from My Listings → Add a listing.
  // See ADDING-HARDWARE.md for how to add items (through the website or straight into the database).

  const trust = (user, delta, reason, refType, refId, at) => {
    const row = db.prepare('SELECT trust_points FROM users WHERE id = ?').get(user);
    const balance = row.trust_points + delta;
    db.prepare('UPDATE users SET trust_points = ? WHERE id = ?').run(balance, user);
    run('INSERT INTO trust_events (user_id, delta, balance, reason, ref_type, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', user, delta, balance, reason, refType, refId, at);
  };

  // Daniel has a poor record, so his account starts flagged for the admin to review.
  trust(u.daniel, -config.TRUST_PENALTY.damage, 'Confirmed violation: damaged item', 'dispute', null, ts(-25));
  trust(u.daniel, -config.TRUST_PENALTY.lost, 'Confirmed violation: lost item', 'dispute', null, ts(-18));
  trust(u.daniel, config.TRUST_BONUS_ON_TIME, 'Returned on time', 'loan', null, ts(-15));
  trust(u.daniel, 3, '5★ rating received', 'review', null, ts(-15));
  db.prepare("UPDATE users SET flagged = 1, flagged_at = ? WHERE id = ?").run(ts(-18), u.daniel);
  run(`INSERT INTO notifications (user_id, title, body, link) VALUES (?, ?, ?, 'manage-users.html?filter=flagged')`,
    u.admin, 'Account flagged', 'Daniel Tan dropped below 50 Trust Points and needs review.');

  console.log('Seeded demo accounts:');
  DEMO_USERS.forEach(x => console.log(`  ${x.role.padEnd(8)} ${x.email.padEnd(28)} ${x.password}`));
  console.log(`  Admin registration secret code: ${config.ADMIN_SECRET_CODE}`);
}
seed();

module.exports = { db, BCRYPT_ROUNDS, DEMO_USERS };
