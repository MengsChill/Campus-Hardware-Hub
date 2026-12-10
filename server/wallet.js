/* ============================================================
   Campus Credit wallet (simulated money, no real payments).
   Amounts are in sen (RM 1.00 = 100), like every other amount in the database.
   These three functions are the only code that reads or changes wallet_balance.
   ============================================================ */

const { db } = require('./db');
const { fail, rm } = require('./helpers');

// Add money to a user's balance (top-up, refund, or money released to a lender).
async function addCredit(userId, amount) {
  await db.run('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?', amount, userId);
}

// Take money from a user's balance (paying for a booking).
// The WHERE check and the subtraction happen in one statement, so two payments
// at the same moment can never take the balance below zero.
async function takeCredit(userId, amount) {
  const result = await db.run('UPDATE users SET wallet_balance = wallet_balance - ? WHERE id = ? AND wallet_balance >= ?', amount, userId, amount);
  if (result.changes === 0) {
    const balance = await getBalance(userId);
    fail(402, `Insufficient balance. You need ${rm(amount - balance)} more. Top up your wallet.`);
  }
}

// Read a user's current balance.
async function getBalance(userId) {
  const user = await db.get('SELECT wallet_balance FROM users WHERE id = ?', userId);
  return user ? Number(user.wallet_balance) : 0;
}

module.exports = { addCredit, takeCredit, getBalance };
