const express = require('express');
const { db } = require('../db');
const { rm, fail, handle, transaction, requireStudent, addTransaction } = require('../helpers');
const { addCredit, getBalance } = require('../wallet');

const router = express.Router();

const TOPUP_AMOUNTS = [10, 20, 50, 100];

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

router.post('/topup', requireStudent, handle(async (req, res) => {
  const amountRm = Number(req.body?.amount);
  if (!TOPUP_AMOUNTS.includes(amountRm)) fail(400, 'Choose a top-up amount.');

  const amount = amountRm * 100;
  await transaction(async () => {
    await addCredit(req.user.id, amount);
    await addTransaction(null, req.user.id, 'topup', amount, 'TOP', { note: 'Simulated top-up' });
  });
  res.json({ message: `Top-up successful. ${rm(amount)} added to your wallet.`, balance: await getBalance(req.user.id) });
}));

module.exports = { router };
