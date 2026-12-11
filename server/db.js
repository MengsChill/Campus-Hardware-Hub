/* ============================================================
   Database: PostgreSQL schema and query helpers

   DATABASE_URL set   → Supabase (or any PostgreSQL server).
   DATABASE_URL unset → PGlite, a local PostgreSQL stored in data/pglite
                        (for laptop development and the tests).

   Queries use `?` placeholders, like before:
     await db.get(sql, ...params)    → first row (or undefined)
     await db.all(sql, ...params)    → all rows
     await db.run(sql, ...params)    → { changes }
     await db.insert(sql, ...params) → id of the new row
   ============================================================ */

const path   = require('node:path');
const fs     = require('node:fs');
const { AsyncLocalStorage } = require('node:async_hooks');
const config = require('./config');

const BCRYPT_ROUNDS = 12;
const DATABASE_URL  = process.env.DATABASE_URL;
const DATA_DIR      = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

/* ── Driver ───────────────────────────────────────── */
// Both drivers expose query(text, params) → { rows, rowCount }.
let driver;
if (DATABASE_URL) {
  const pg = require('pg');
  // COUNT/SUM/ROUND return bigint/numeric, which pg hands back as strings.
  pg.types.setTypeParser(20, Number);
  pg.types.setTypeParser(1700, Number);
  const pool = new pg.Pool({
    connectionString: DATABASE_URL,
    max: Number(process.env.DB_POOL_SIZE) || 5,
    ssl: /localhost|127\.0\.0\.1/.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
  });
  pool.on('error', err => console.error('[db] idle client error:', err.message));
  driver = {
    query: (text, params) => pool.query(text, params),
    exec: text => pool.query(text),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({ query: (text, params) => client.query(text, params) });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
} else {
  let PGlite;
  try { ({ PGlite } = require('@electric-sql/pglite')); }
  catch { throw new Error('DATABASE_URL is not set. Set it to your Supabase connection string, or run `npm install` to use the local database.'); }
  const dir = path.join(DATA_DIR, 'pglite');
  fs.mkdirSync(dir, { recursive: true });
  const lite = new PGlite(dir, { parsers: { 20: Number, 1700: Number } });
  const wrap = q => ({ query: async (text, params) => {
    const r = await q.query(text, params);
    return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
  } });
  driver = {
    ...wrap(lite),
    exec: text => lite.exec(text),
    transaction: fn => lite.transaction(tx => fn(wrap(tx))),
    close: () => lite.close(),
  };
}

/* ── Query helpers ────────────────────────────────── */
// Remembers the open transaction (if any) for the code currently running.
// While db.transaction(fn) runs fn, every db.get/all/run/insert called inside fn
// automatically uses that transaction's connection, so route code never has
// to pass a connection around.
const txStore = new AsyncLocalStorage();

/** Turn `?` placeholders into $1, $2 … (skipping quoted text). */
function toPg(sql) {
  let n = 0, out = '', quote = null;
  for (const ch of sql) {
    if (quote) { if (ch === quote) quote = null; out += ch; continue; }
    if (ch === "'" || ch === '"') { quote = ch; out += ch; continue; }
    out += ch === '?' ? '$' + (++n) : ch;
  }
  return out;
}

/** Make one query value safe for PostgreSQL. */
function cleanParam(value) {
  // undefined and NaN (e.g. Number('abc') from a bad URL id) become NULL,
  // so a nonsense id simply finds no row (404) instead of crashing the query (500).
  if (value === undefined || Number.isNaN(value)) return null;
  if (value === true) return 1;
  if (value === false) return 0;
  return value;
}

async function query(sql, list) {
  const conn = txStore.getStore() || driver;   // inside a transaction → use it
  return conn.query(toPg(sql), list.map(cleanParam));
}

const db = {
  get:    async (sql, ...p) => (await query(sql, p)).rows[0],
  all:    async (sql, ...p) => (await query(sql, p)).rows,
  run:    async (sql, ...p) => ({ changes: (await query(sql, p)).rowCount }),
  insert: async (sql, ...p) => (await query(sql + ' RETURNING id', p)).rows[0].id,
  /** Run several statements atomically: all of them are saved, or (on any error) none. */
  transaction(fn) {
    if (txStore.getStore()) return fn();   // already inside one → just join it
    return driver.transaction(conn => txStore.run(conn, fn));
  },
  close: () => driver.close(),
};

/* ── Schema ───────────────────────────────────────── */
// Timestamps are stored as UTC text 'YYYY-MM-DD HH:MM:SS' (as before), so now_text() fills them in.
// Millisecond timestamps (expires_at, locked_until …) need BIGINT.
const SCHEMA = `
  CREATE OR REPLACE FUNCTION now_text() RETURNS text LANGUAGE sql STABLE AS
    $fn$ SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') $fn$;

  /* ── Module 1: users & Trust Points ── */
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    role          TEXT NOT NULL DEFAULT 'student',        -- student | admin
    full_name     TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    phone         TEXT,
    campus_id     TEXT UNIQUE,
    department    TEXT,
    password_hash TEXT NOT NULL,
    avatar_path   TEXT,
    status        TEXT NOT NULL DEFAULT 'active',         -- active | suspended | deactivated
    trust_points  INTEGER NOT NULL DEFAULT ${config.TRUST_START},
    flagged       INTEGER NOT NULL DEFAULT 0,
    flagged_at    TEXT,
    created_at    TEXT NOT NULL DEFAULT now_text()
  );
  CREATE TABLE IF NOT EXISTS trust_events (
    id         INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delta      INTEGER NOT NULL,
    balance    INTEGER NOT NULL,
    reason     TEXT NOT NULL,
    ref_type   TEXT,
    ref_id     INTEGER,
    created_at TEXT NOT NULL DEFAULT now_text()
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS login_attempts (
    email TEXT PRIMARY KEY, failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until BIGINT NOT NULL DEFAULT 0, last_failed_at BIGINT NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS admin_code_attempts (
    key TEXT PRIMARY KEY, failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until BIGINT NOT NULL DEFAULT 0, last_failed_at BIGINT NOT NULL DEFAULT 0
  );

  /* ── Module 2: listings ── */
  CREATE TABLE IF NOT EXISTS tools (
    id             INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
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
    created_at     TEXT NOT NULL DEFAULT now_text(),
    updated_at     TEXT NOT NULL DEFAULT now_text()
  );
  CREATE TABLE IF NOT EXISTS tool_photos (
    id       INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    tool_id  INTEGER NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
    path     TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  );

  /* ── Modules 3 & 4: bookings, payment, handover ──
     awaiting_payment → pending (paid, negotiating handover) → confirmed (PIN issued)
       → active (PIN verified) → return_pending → completed
     ↘ cancelled / declined / voided (full refund)     ↘ disputed → completed            */
  CREATE TABLE IF NOT EXISTS loans (
    id                INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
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
    pin_locked_until  BIGINT NOT NULL DEFAULT 0,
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
    created_at        TEXT NOT NULL DEFAULT now_text(),
    updated_at        TEXT NOT NULL DEFAULT now_text()
  );
  CREATE TABLE IF NOT EXISTS handover_proposals (
    id            INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    loan_id       INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    proposer_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    handover_time TEXT NOT NULL,
    location      TEXT NOT NULL,
    message       TEXT,
    status        TEXT NOT NULL DEFAULT 'open',            -- open | accepted | declined | superseded
    created_at    TEXT NOT NULL DEFAULT now_text()
  );
  -- Escrow ledger. payment = money in from the borrower; everything else = money out.
  CREATE TABLE IF NOT EXISTS transactions (
    id         INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    loan_id    INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type       TEXT NOT NULL,                              -- payment | release_fee | refund | deposit_deduction | topup
    amount     INTEGER NOT NULL,                           -- sen
    method     TEXT,                                       -- wallet (payments only; card | fpx on old rows)
    card_last4 TEXT,
    reference  TEXT NOT NULL,
    note       TEXT,
    created_at TEXT NOT NULL DEFAULT now_text()
  );
  -- Campus Credit wallet: balance in sen. Top-ups are ledger rows with no booking.
  ALTER TABLE users ADD COLUMN IF NOT EXISTS wallet_balance INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE transactions ALTER COLUMN loan_id DROP NOT NULL;

  CREATE TABLE IF NOT EXISTS loan_events (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL, note TEXT,
    created_at TEXT NOT NULL DEFAULT now_text()
  );
  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    loan_id    INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
    sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    read_at    TEXT,
    created_at TEXT NOT NULL DEFAULT now_text()
  );

  /* ── Module 5: disputes ── */
  CREATE TABLE IF NOT EXISTS disputes (
    id             INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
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
    created_at     TEXT NOT NULL DEFAULT now_text()
  );
  CREATE TABLE IF NOT EXISTS dispute_evidence (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    dispute_id INTEGER NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT now_text()
  );
  CREATE TABLE IF NOT EXISTS dispute_statements (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    dispute_id INTEGER NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT now_text()
  );
  CREATE TABLE IF NOT EXISTS dispute_events (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    dispute_id INTEGER NOT NULL REFERENCES disputes(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL, note TEXT,
    created_at TEXT NOT NULL DEFAULT now_text()
  );

  /* ── Module 6: reviews ── */
  CREATE TABLE IF NOT EXISTS reviews (
    id             INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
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
    created_at     TEXT NOT NULL DEFAULT now_text(),
    updated_at     TEXT NOT NULL DEFAULT now_text(),
    UNIQUE (loan_id, reviewer_id, target_type)
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL, body TEXT NOT NULL,
    link TEXT,
    is_read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT now_text()
  );

  /* ── Contact admin: support tickets ── */
  CREATE TABLE IF NOT EXISTS support_tickets (
    id         INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject    TEXT NOT NULL,
    message    TEXT NOT NULL,
    status     TEXT NOT NULL DEFAULT 'open',               -- open | resolved
    reply      TEXT,
    replied_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    replied_at TEXT,
    created_at TEXT NOT NULL DEFAULT now_text()
  );
  -- Sent from the sign-in page: the visitor may not have (or be able to use) an account.
  ALTER TABLE support_tickets ALTER COLUMN user_id DROP NOT NULL;
  ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS guest_name TEXT;
  ALTER TABLE support_tickets ADD COLUMN IF NOT EXISTS guest_email TEXT;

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
  CREATE INDEX IF NOT EXISTS idx_support_user   ON support_tickets(user_id, id);
`;

/** Create missing tables (safe to run on every start). The site starts empty:
 *  register the first admin with ADMIN_SECRET_CODE. */
const ready = driver.exec(SCHEMA);
ready.catch(err => console.error('[db] setup failed:', err.message));

module.exports = { db, ready, BCRYPT_ROUNDS };
