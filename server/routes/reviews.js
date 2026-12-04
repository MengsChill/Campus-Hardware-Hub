/* ============================================================
   Module 6 – Rating, Review & Feedback Management (RFM)
   ============================================================ */

const express = require('express');
const { db } = require('../db');
const {
  config, cleanMultiline, cleanText, fail, handle, imageUrl, transaction, ratingSummary,
  requireAuth, requireStudent, requireAdmin, notify, adjustTrust, canRateInChat,
} = require('../helpers');

const router = express.Router();

const bonusFor = rating => config.TRUST_RATING_BONUS[rating] || 0;
const editableUntil = createdAt => new Date(new Date(createdAt.replace(' ', 'T') + 'Z').getTime() + config.REVIEW_EDIT_DAYS * 86400000);

function serialize(r, viewer) {
  const isAdmin = viewer.role === 'admin';
  return {
    id: r.id,
    loanId: r.loan_id,
    targetType: r.target_type,
    rating: r.rating,
    comment: r.comment_hidden && !isAdmin ? null : r.comment,
    commentHidden: !!r.comment_hidden,
    reviewer: { id: r.reviewer_id, name: r.reviewer_name, avatar: imageUrl(r.reviewer_avatar) },
    toolName: r.tool_name || null,
    bonusPoints: isAdmin ? r.bonus_points : undefined,
    createdAt: r.created_at,
    edited: r.updated_at !== r.created_at,
    editableUntil: editableUntil(r.created_at).toISOString(),
    canEdit: r.reviewer_id === viewer.id && editableUntil(r.created_at) > new Date(),
  };
}

const REVIEW_SELECT = `
  SELECT r.*, u.full_name AS reviewer_name, u.avatar_path AS reviewer_avatar, t.name AS tool_name
  FROM reviews r JOIN users u ON u.id = r.reviewer_id
  LEFT JOIN loans l ON l.id = r.loan_id LEFT JOIN tools t ON t.id = l.tool_id`;

/* ── Read ─────────────────────────────────────────── */
router.get('/', requireAuth, handle(async (req, res) => {
  let rows, summary;
  if (req.query.userId) {
    rows = await db.all(`${REVIEW_SELECT} WHERE r.target_type = 'user' AND r.target_user_id = ? AND r.removed = 0 ORDER BY r.id DESC`, Number(req.query.userId));
    summary = await ratingSummary("target_type = 'user' AND target_user_id = ?", Number(req.query.userId));
  } else if (req.query.toolId) {
    rows = await db.all(`${REVIEW_SELECT} WHERE r.target_type = 'tool' AND r.tool_id = ? AND r.removed = 0 ORDER BY r.id DESC`, Number(req.query.toolId));
    summary = await ratingSummary("target_type = 'tool' AND tool_id = ?", Number(req.query.toolId));
  } else fail(400, 'Specify userId or toolId.');
  res.json({ reviews: rows.map(r => serialize(r, req.user)), summary });
}));

/* ── Create / update (one per person or item per booking) ── */
router.post('/', requireStudent, handle(async (req, res) => {
  const loan = await db.get(`SELECT l.*, t.name AS tool_name FROM loans l JOIN tools t ON t.id = l.tool_id WHERE l.id = ?`, Number(req.body?.loanId));
  if (!loan || ![loan.borrower_id, loan.owner_id].includes(req.user.id)) fail(404, 'Booking not found.');
  if (loan.status !== 'completed') fail(409, 'You can rate a booking after it is completed.');

  const fromChat = req.body?.fromChat === true;
  const targetType = req.body?.targetType === 'tool' ? 'tool' : 'user';
  if (fromChat && (!canRateInChat(loan) || targetType !== 'user')) {
    fail(409, 'Chat ratings are available after the item is returned and the booking is complete.');
  }
  const isBorrower = req.user.id === loan.borrower_id;
  if (targetType === 'tool' && !isBorrower) fail(400, 'Only the borrower can rate the hardware.');
  const rating = Number(req.body?.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) fail(400, 'Choose 1 to 5 stars.', { rating: 'Choose 1 to 5 stars.' });
  const comment = cleanMultiline(req.body?.comment, 600);
  const targetUser = isBorrower ? loan.owner_id : loan.borrower_id;

  const existing = await db.get('SELECT * FROM reviews WHERE loan_id = ? AND reviewer_id = ? AND target_type = ?', loan.id, req.user.id, targetType);
  if (fromChat && existing) fail(409, 'You already rated this booking.');
  if (existing?.removed) fail(409, 'This review was removed by an admin and cannot be edited.');
  if (existing && editableUntil(existing.created_at) <= new Date()) fail(409, `Reviews can only be edited within ${config.REVIEW_EDIT_DAYS} days.`);

  const message = await transaction(async () => {
    if (targetType === 'tool') {
      if (existing) await db.run("UPDATE reviews SET rating = ?, comment = ?, updated_at = now_text() WHERE id = ?", rating, comment, existing.id);
      else await db.run("INSERT INTO reviews (loan_id, reviewer_id, target_type, tool_id, rating, comment) VALUES (?, ?, 'tool', ?, ?, ?)", loan.id, req.user.id, loan.tool_id, rating, comment);
      return existing ? 'Item review updated.' : 'Thanks for rating the item.';
    }

    // Person reviews: Trust Point bonus follows the stars (recalculated on edit).
    const newBonus = bonusFor(rating);
    let reviewId;
    if (existing) {
      await db.run("UPDATE reviews SET rating = ?, comment = ?, bonus_points = ?, updated_at = now_text() WHERE id = ?", rating, comment, newBonus, existing.id);
      reviewId = existing.id;
      const delta = newBonus - existing.bonus_points;
      if (delta) await adjustTrust(targetUser, delta, `Rating changed from ${existing.rating}★ to ${rating}★`, 'review', reviewId);
    } else {
      reviewId = await db.insert("INSERT INTO reviews (loan_id, reviewer_id, target_type, target_user_id, rating, comment, bonus_points) VALUES (?, ?, 'user', ?, ?, ?, ?)", loan.id, req.user.id, targetUser, rating, comment, newBonus);
      if (newBonus) await adjustTrust(targetUser, newBonus, `${rating}★ rating received`, 'review', reviewId);
      else await notify(targetUser, 'New rating', `${req.user.full_name} rated you ${rating}★ for ${loan.tool_name}.`, 'profile.html');
    }
    const wasLow = existing && existing.rating <= config.LOW_RATING_WARNING_AT;
    if (rating <= config.LOW_RATING_WARNING_AT && !wasLow) {
      await notify(targetUser, 'Reputation warning', `You received a ${rating}★ rating for ${loan.tool_name}. Repeated low ratings may affect your standing in the community.`, 'profile.html');
    }
    return existing ? 'Review updated.' : 'Thanks for your review.';
  });
  res.json({ message });
}));

/* ── Admin moderation ─────────────────────────────── */
router.post('/:id/hide', requireAdmin, handle(async (req, res) => {
  const review = await db.get('SELECT * FROM reviews WHERE id = ? AND removed = 0', Number(req.params.id));
  if (!review) fail(404, 'Review not found.');
  const hidden = req.body?.hidden !== false;
  await db.run('UPDATE reviews SET comment_hidden = ? WHERE id = ?', hidden ? 1 : 0, review.id);
  if (hidden) await notify(review.reviewer_id, 'Review comment hidden', 'An admin hid the comment on one of your reviews because it broke the community rules. Your star rating still counts.');
  res.json({ message: hidden ? 'Comment hidden. The star rating and any bonus it earned are kept.' : 'Comment is visible again.' });
}));

router.delete('/:id', requireAdmin, handle(async (req, res) => {
  const review = await db.get('SELECT * FROM reviews WHERE id = ? AND removed = 0', Number(req.params.id));
  if (!review) fail(404, 'Review not found.');
  const reason = cleanText(req.body?.reason, 200);
  if (reason.length < 3) fail(400, 'Give a reason (e.g. fake or spam).', { reason: 'Enter a reason.' });
  await transaction(async () => {
    await db.run('UPDATE reviews SET removed = 1, removed_reason = ?, bonus_points = 0 WHERE id = ?', reason, review.id);
    if (review.bonus_points && review.target_user_id) await adjustTrust(review.target_user_id, -review.bonus_points, 'Bonus reversed: a review you received was removed', 'review', review.id);
  });
  await notify(review.reviewer_id, 'Review removed', `An admin removed one of your reviews. Reason: ${reason}`);
  res.json({ message: `Review removed and excluded from the average${review.bonus_points ? `; ${review.bonus_points} bonus Trust Points reversed` : ''}.` });
}));

module.exports = { router, serialize, REVIEW_SELECT };
