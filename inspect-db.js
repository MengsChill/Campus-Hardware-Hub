/* Temporary helper: dump existing test data from the local PGlite database. */
const { PGlite } = require('@electric-sql/pglite');

(async () => {
  const db = new PGlite('./data/pglite');
  const q = async (label, sql) => {
    try {
      const r = await db.query(sql);
      console.log('\n=== ' + label + ' ===');
      console.table(r.rows);
    } catch (e) { console.log('\n=== ' + label + ' ERROR: ' + e.message); }
  };
  await q('users', "SELECT id, full_name, email, role, trust_points, status FROM users ORDER BY id");
  await q('tools', "SELECT id, name, owner_id, daily_rate, deposit, status FROM tools ORDER BY id");
  await q('loans', "SELECT id, tool_id, borrower_id, owner_id, status, start_date, end_date, deposit, pin, pin_attempts, pin_locked_until FROM loans ORDER BY id");
  await q('disputes', "SELECT id, loan_id, type, status, claim_amount, deduction FROM disputes ORDER BY id");
  await q('notifications', "SELECT user_id, title, created_at FROM notifications ORDER BY id DESC LIMIT 15");
  await db.close();
})();
