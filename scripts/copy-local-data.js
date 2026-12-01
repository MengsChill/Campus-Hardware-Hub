/* ============================================================
   One-off: copy the old laptop database (data/campus.db, SQLite)
   and photos (uploads/) into Supabase.

   Run once, after filling in .env (see .env.example):
     node --env-file=.env scripts/copy-local-data.js              copy everything
     node --env-file=.env scripts/copy-local-data.js --skip-demo  leave out the 4 demo accounts

   It refuses to run if the Supabase database already has accounts,
   so it cannot overwrite real data.
   ============================================================ */

const path = require('node:path');
const fs   = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const ROOT    = path.join(__dirname, '..');
const SQLITE  = process.env.SQLITE_FILE || path.join(ROOT, 'data', 'campus.db');
const UPLOADS = path.join(ROOT, 'uploads');
const SKIP_DEMO = process.argv.includes('--skip-demo');

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set. Run with: node --env-file=.env scripts/copy-local-data.js'); process.exit(1); }
if (!fs.existsSync(SQLITE)) { console.error(`No old database found at ${SQLITE}`); process.exit(1); }
process.env.UPLOAD_DIR = path.join(ROOT, '.copy-tmp-unused');   // never write locally from this script

const { db, ready, DEMO_USERS } = require('../server/db');
const storage = require('../server/storage');

// Parents before children, so foreign keys are satisfied. Sessions and login attempts are not copied
// (everyone simply signs in again).
const TABLES = ['users', 'trust_events', 'tools', 'tool_photos', 'loans', 'handover_proposals', 'transactions', 'loan_events',
  'messages', 'disputes', 'dispute_evidence', 'dispute_statements', 'dispute_events', 'reviews', 'notifications'];

(async () => {
  await ready;
  if ((await db.get('SELECT COUNT(*) AS n FROM users')).n > 0) {
    console.error('The Supabase database already has accounts. Nothing was copied.');
    process.exit(1);
  }
  const old = new DatabaseSync(SQLITE, { readOnly: true });

  await db.transaction(async () => {
    for (const table of TABLES) {
      const pgColumns = new Set((await db.all('SELECT column_name FROM information_schema.columns WHERE table_name = ?', table)).map(c => c.column_name));
      const rows = old.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
      for (const row of rows) {
        const cols = Object.keys(row).filter(c => pgColumns.has(c));
        await db.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map(c => row[c]));
      }
      // Continue numbering after the copied ids.
      await db.get(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE((SELECT MAX(id) FROM ${table}), 1), (SELECT COUNT(*) > 0 FROM ${table}))`);
      console.log(`  ${table.padEnd(20)} ${rows.length}`);
    }
    if (SKIP_DEMO) {
      const removed = await db.run('DELETE FROM users WHERE email = ANY(?::text[])', DEMO_USERS.map(u => u.email));
      console.log(`  removed ${removed.changes} demo account(s) and everything linked to them`);
    }
  });

  // Photos that are still referenced.
  const used = new Set([
    ...(await db.all('SELECT avatar_path AS p FROM users WHERE avatar_path IS NOT NULL')),
    ...(await db.all('SELECT path AS p FROM tool_photos')),
    ...(await db.all('SELECT return_photo AS p FROM loans WHERE return_photo IS NOT NULL')),
    ...(await db.all('SELECT path AS p FROM dispute_evidence')),
  ].map(r => r.p));
  if (storage.remote) await storage.setup();
  let copied = 0, missing = 0;
  for (const rel of used) {
    const file = path.join(UPLOADS, rel);
    if (!fs.existsSync(file)) { missing++; continue; }
    if (storage.remote) await storage.save(rel, fs.readFileSync(file));
    copied++;
  }
  console.log(`  photos copied        ${copied}${missing ? ` (${missing} missing on disk)` : ''}`);
  if (!storage.remote) console.log('  (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set, so photos were NOT uploaded)');

  old.close();
  await db.close();
  console.log('Done.');
})().catch(err => { console.error('Copy failed, nothing was saved:', err.message); process.exit(1); });
