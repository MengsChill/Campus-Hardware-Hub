const { db } = require('./db');
const { fail, rm } = require('./helpers');

async function addCredit(userId, amount) {
  await db.run('UPDATE users SET wallet_balance = wallet_balance + ? WHERE id = ?', amount, userId);
}

async function takeCredit(userId, amount) {
  const result = await db.run('UPDATE users SET wallet_balance = wallet_balance - ? WHERE id = ? AND wallet_balance >= ?', amount, userId, amount);
  if (result.changes === 0) {
    const balance = await getBalance(userId);
    fail(402, `Insufficient balance. You need ${rm(amount - balance)} more. Top up your wallet.`);
  }
}

async function getBalance(userId) {
  const user = await db.get('SELECT wallet_balance FROM users WHERE id = ?', userId);
  return user ? Number(user.wallet_balance) : 0;
}

module.exports = { addCredit, takeCredit, getBalance };
