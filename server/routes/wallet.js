/* ============================================================
   Campus Credit wallet: see the balance and history, and top up.
   Simulated money: a top-up just adds credit, nothing is charged.
   ============================================================ */

const express = require('express');
const { db } = require('../db');
const { rm, fail, handle, transaction, requireStudent, addTransaction } = require('../helpers');
const { addCredit, getBalance } = require('../wallet');

const router = express.Router();

const TOPUP_AMOUNTS = [10, 20, 50, 100];   // RM

// Balance plus every money movement for this user, newest first.
// The history is the existing escrow ledger (transactions table) filtered to this user.
router.get('/', requireStudent, handle(async (req, res) => {
  const history = await db.all(`
    SELECT x.type, x.amount, x.reference, x.note, x.created_at AS "createdAt", t.name AS "toolName"
    FROM transactions x
    LEFT JOIN loans l ON l.id = x.loan_id
    LEFT JOIN tools t ON t.id = l.tool_id
    WHERE x.user_id = ?
    ORDER BY x.id DESC`, req.user.id);
  res.json({ balance: await getBalance(req.user.id), history });
}));

// Simulated top-up: only the four fixed amounts are allowed.
router.post('/topup', requireStudent, handle(async (req, res) => {
  const amountRm = Number(req.body?.amount);
  if (!TOPUP_AMOUNTS.includes(amountRm)) fail(400, 'Choose a top-up amount.');

  const amount = amountRm * 100;   // RM → sen
  // Balance and ledger row are saved together, so the history always matches the balance.
  await transaction(async () => {
    await addCredit(req.user.id, amount);
    await addTransaction(null, req.user.id, 'topup', amount, 'TOP', { note: 'Simulated top-up' });
  });
  res.json({ message: `Top-up successful. ${rm(amount)} added to your wallet.`, balance: await getBalance(req.user.id) });
}));

module.exports = { router };
