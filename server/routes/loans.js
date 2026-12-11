/* ============================================================
   Module 3 – Booking & Online Payment Management (LPM)
   Module 4 – Handover Verification & Status Tracking (HST)

   awaiting_payment → pending (paid; handover time/place negotiated)
     → confirmed (4-digit PIN issued to the borrower)
     → active (lender entered the PIN; rental fee released to lender)
     → return_pending (borrower returned it with a condition photo)
     → completed (lender inspected; deposit refunded)   or → disputed (Module 5)
   Before handover either party may cancel → cancelled (full refund).
   Declined requests/counter-offers → declined (full refund).
   Admin/system can void a meetup that never happened → voided (full refund).
   ============================================================ */

const crypto  = require('node:crypto');
const express = require('express');
const { db } = require('../db');
const {
  config, CATEGORIES, COMMITTED, OPEN, FINAL, sqlList, rm, plural, sqlTime,
  cleanText, cleanMultiline, today, addDays, daysBetween, isDateStr, isDateTimeStr, now,
  fail, handle, transaction, count, imageUrl, requireAuth, requireStudent, requireAdmin, isUserOnline, canRateInChat,
  notify, logEvent, adjustTrust, addTransaction, escrowBalance, refundAll, saveImage,
} = require('../helpers');
const { addCredit, takeCredit } = require('../wallet');

const router = express.Router();

const LOAN_SELECT = `
  SELECT l.*,
    t.name AS tool_name, t.category AS tool_category, t.location AS tool_location, t.status AS tool_status,
    (SELECT path FROM tool_photos p WHERE p.tool_id = t.id ORDER BY position, id LIMIT 1) AS tool_image,
    b.full_name AS borrower_name, b.avatar_path AS borrower_avatar, b.email AS borrower_email, b.phone AS borrower_phone, b.trust_points AS borrower_trust,
    o.full_name AS owner_name,    o.avatar_path AS owner_avatar,    o.email AS owner_email,    o.phone AS owner_phone,    o.trust_points AS owner_trust,
    (SELECT id FROM disputes d WHERE d.loan_id = l.id ORDER BY id DESC LIMIT 1) AS dispute_id,
    (SELECT status FROM disputes d WHERE d.loan_id = l.id ORDER BY id DESC LIMIT 1) AS dispute_status,
    (SELECT COALESCE(SUM(CASE WHEN x.type = 'payment' THEN x.amount ELSE -x.amount END), 0)
       FROM transactions x WHERE x.loan_id = l.id) AS escrow
  FROM loans l
  JOIN tools t ON t.id = l.tool_id
  JOIN users b ON b.id = l.borrower_id
  JOIN users o ON o.id = l.owner_id`;

const loanRef = id => 'BK-' + String(id).padStart(5, '0');
const localDate = sqlDateTime => new Date(sqlDateTime.replace(' ', 'T') + 'Z').toLocaleDateString('en-CA');
const isOverdue = row => row.status === 'active' && row.end_date < today();
const getLoanRow = id => db.get(`${LOAN_SELECT} WHERE l.id = ?`, Number(id));

function serializeLoan(row, viewer) {
  const isBorrower = viewer.id === row.borrower_id;
  const isOwner    = viewer.id === row.owner_id;
  const isAdmin    = viewer.role === 'admin';
  let myRole = 'admin';
  if (isBorrower)   myRole = 'borrower';
  else if (isOwner) myRole = 'lender';
  // Contact details only once the booking is confirmed.
  const showContact = isAdmin || [...COMMITTED, 'completed'].includes(row.status);
  const party = prefix => ({
    id: row[prefix + '_id'],
    name: row[prefix + '_name'],
    avatar: imageUrl(row[prefix + '_avatar']),
    trustPoints: row[prefix + '_trust'],
    email: showContact ? row[prefix + '_email'] : null,
    phone: showContact ? row[prefix + '_phone'] : null,
  });
  const status = isOverdue(row) ? 'overdue' : row.status;
  const pending = row.status === 'pending';
  const myTurn = pending && row.awaiting === myRole;
  const disputeOpen = row.dispute_status === 'open';
  const unread = isAdmin ? 0 : (row.unread || 0);

  return {
    id: row.id,
    ref: loanRef(row.id),
    tool: {
      id: row.tool_id,
      name: row.tool_name,
      image: imageUrl(row.tool_image),
      category: row.tool_category,
      categoryName: CATEGORIES[row.tool_category] || 'Others',
      location: row.tool_location,
    },
    borrower: party('borrower'),
    owner: party('owner'),
    viewerRole: myRole,
    startDate: row.start_date,
    endDate: row.end_date,
    days: row.days,
    daysLeft: ['active', 'confirmed'].includes(row.status) ? daysBetween(today(), row.end_date) : null,
    cost: { dailyRate: row.daily_rate, rental: row.rental_total, deposit: row.deposit, total: row.rental_total + row.deposit, escrow: row.escrow },
    message: row.message,
    status,
    awaiting: pending ? row.awaiting : null,
    handover: { time: row.handover_time, location: row.handover_location },
    pin: isBorrower && row.status === 'confirmed' ? row.pin : null,
    pinLocked: row.pin_locked_until > now(),
    ownerNote: row.owner_note,
    cancelReason: row.cancel_reason,
    dispute: row.dispute_id ? { id: row.dispute_id, status: row.dispute_status } : null,
    unread,
    timestamps: {
      created: row.created_at, paid: row.paid_at, confirmed: row.confirmed_at, handedOver: row.handed_over_at,
      returned: row.returned_at, inspected: row.inspected_at, completed: row.completed_at, updated: row.updated_at,
    },
    returnPhoto: imageUrl(row.return_photo),
    returnNote: row.return_note,
    actions: {
      pay:          isBorrower && row.status === 'awaiting_payment',
      accept:       myTurn && !isAdmin,
      counter:      myTurn && !isAdmin,
      decline:      pending && (isOwner || (isBorrower && row.awaiting === 'borrower')),
      cancel:       (isBorrower || isOwner) && ['awaiting_payment', 'pending', 'confirmed'].includes(row.status),
      verifyPin:    isOwner && row.status === 'confirmed',
      markReturned: isBorrower && row.status === 'active',
      inspect:      isOwner && row.status === 'return_pending',
      dispute:      isOwner && !disputeOpen && (row.status === 'return_pending' || isOverdue(row)),
      review:       (isBorrower || isOwner) && row.status === 'completed',
      chat:         isBorrower || isOwner || isAdmin,
      receipt:      !!row.paid_at,
      void:         isAdmin && ['confirmed', 'pending'].includes(row.status),
    },
  };
}

/** Serialize bookings, counting unread chat messages for all of them in one query. */
async function serializeLoans(rows, viewer) {
  rows = rows.filter(Boolean);
  if (rows.length && viewer.role !== 'admin') {
    const counts = await db.all(`SELECT loan_id, COUNT(*) AS n FROM messages
                                 WHERE loan_id = ANY(?::int[]) AND sender_id != ? AND read_at IS NULL GROUP BY loan_id`,
      rows.map(r => r.id), viewer.id);
    const unread = new Map(counts.map(c => [c.loan_id, c.n]));
    rows.forEach(r => { r.unread = unread.get(r.id) || 0; });
  }
  return rows.map(r => serializeLoan(r, viewer));
}
const serializeOne = async (row, viewer) => (await serializeLoans([row], viewer))[0];

/* ── Rules ────────────────────────────────────────── */
/**
 * Why this student cannot take on another booking right now, or null if they can.
 * ignoreTrustFlag: when a lender confirms a booking that was already paid, the Trust Point
 * flag is not checked, because the flag only stops new borrowing.
 */
async function borrowerBlockReason(borrowerId, { ignoreTrustFlag = false } = {}) {
  if (!ignoreTrustFlag) {
    const user = await db.get('SELECT flagged FROM users WHERE id = ?', borrowerId);
    if (user?.flagged) return 'Your account is temporarily restricted from new borrowing because it is flagged for Trust Point review. Please contact the administrator.';
  }
  const overdue = await count(`SELECT COUNT(*) AS n FROM loans WHERE borrower_id = ? AND status = 'active' AND end_date < ?`, borrowerId, today());
  if (overdue) return 'You have an overdue item. Return it before booking anything else.';
  const committed = await count(`SELECT COUNT(*) AS n FROM loans WHERE borrower_id = ? AND status IN (${sqlList(COMMITTED)})`, borrowerId);
  if (committed >= config.MAX_ACTIVE_BOOKINGS) return `You already have ${config.MAX_ACTIVE_BOOKINGS} confirmed or active bookings, which is the limit.`;
  return null;
}


/** A committed booking on this tool whose dates overlap [start, end). */
async function findConflict(toolId, start, end, exceptId = 0) {
  return db.get(`SELECT id, start_date, end_date FROM loans WHERE tool_id = ? AND id != ? AND status IN (${sqlList(COMMITTED)})
                     AND start_date < ? AND end_date > ?`, toolId, exceptId, end, start);
}

/**
 * Update a booking. Pass `fromStatus` when changing its status: the update only happens if the
 * booking is still in that status, so two requests at the same moment (paying in two tabs,
 * paying while cancelling) cannot both succeed. The loser gets a 409 and its transaction rolls back.
 */
async function setLoan(loanId, fields, fromStatus = null) {
  const sets = ["updated_at = now_text()"];
  const values = [];
  for (const [column, value] of Object.entries(fields)) {
    if (value === 'NOW') sets.push(`${column} = now_text()`);
    else { sets.push(`${column} = ?`); values.push(value); }
  }
  let where = 'id = ?';
  values.push(loanId);
  if (fromStatus) { where += ' AND status = ?'; values.push(fromStatus); }
  const { changes } = await db.run(`UPDATE loans SET ${sets.join(', ')} WHERE ${where}`, ...values);
  if (fromStatus && !changes) fail(409, 'This booking has already moved on. Refresh the page to see its current status.');
}

async function loadForAction(req, roles, statuses) {
  const row = await getLoanRow(req.params.id);
  if (!row) fail(404, 'Booking not found.');
  let role = null;
  if (req.user.id === row.borrower_id)   role = 'borrower';
  else if (req.user.id === row.owner_id) role = 'lender';
  if (!role || !roles.includes(role)) fail(403, 'You are not allowed to do this for this booking.');
  if (!statuses.includes(row.status)) fail(409, 'This booking has already moved on. Refresh the page to see its current status.');
  return { row, role };
}

const respond = async (res, req, loanId, message, extra = {}) => res.json({ message, loan: await serializeOne(await getLoanRow(loanId), req.user), ...extra });

function readHandover(body, startDate, errors) {
  const time = String(body.handoverTime || '').replace('T', ' ').slice(0, 16);
  const location = cleanText(body.handoverLocation, 120);
  if (!isDateTimeStr(time)) errors.handoverTime = 'Choose a handover date and time.';
  else {
    const date = time.slice(0, 10);
    if (new Date(time.replace(' ', 'T')) < new Date()) errors.handoverTime = 'Handover time cannot be in the past.';
    else if (date < addDays(startDate, -1) || date > startDate) errors.handoverTime = 'Handover must be on the pick-up date or the day before.';
  }
  if (location.length < 3) errors.handoverLocation = 'Enter a meeting place on campus.';
  return { time, location };
}

/**
 * Close a booking with a full refund. Used by cancel, decline and void.
 * Returns a sentence about the refund (or '' if nothing was paid),
 * which the caller adds to the end of its notification.
 */
async function closeWithRefund(row, status, actorId, reason) {
  await setLoan(row.id, { status, cancelled_by: actorId, cancel_reason: reason, pin: null }, row.status);
  const refund = await refundAll(row, reason);
  if (refund) await addCredit(row.borrower_id, refund.amount);
  await db.run("UPDATE handover_proposals SET status = 'declined' WHERE loan_id = ? AND status = 'open'", row.id);

  if (!refund) {
    await logEvent(row.id, actorId, status, reason);
    return '';
  }
  await logEvent(row.id, actorId, status, `${reason} · ${rm(refund.amount)} refunded`);
  return ` ${rm(refund.amount)} has been refunded to the borrower.`;
}

/** Finish a returned booking: settle the deposit and apply Trust Point rules. */
async function completeLoan(row, { deduction = 0, actorId = null, viaDispute = false } = {}) {
  await setLoan(row.id, { status: 'completed', completed_at: 'NOW', inspected_at: row.inspected_at || 'NOW' }, row.status);
  const held = await escrowBalance(row.id);
  const toLender = Math.min(deduction, held);
  if (toLender > 0) {
    await addTransaction(row.id, row.owner_id, 'deposit_deduction', toLender, 'DED', { note: 'Deducted from deposit' });
    await addCredit(row.owner_id, toLender);
  }
  const refund = held - toLender;
  if (refund > 0) {
    await addTransaction(row.id, row.borrower_id, 'refund', refund, 'RFD', { note: 'Deposit refund' });
    await addCredit(row.borrower_id, refund);
  }

  await logEvent(row.id, actorId, 'completed', refund ? `${rm(refund)} deposit refunded` : null);

  const late = row.returned_at && localDate(row.returned_at) > row.end_date;
  if (late) await adjustTrust(row.borrower_id, -config.TRUST_PENALTY.late_return, `Late return of ${row.tool_name}`, 'loan', row.id);
  else if (!viaDispute) await adjustTrust(row.borrower_id, config.TRUST_BONUS_ON_TIME, `Returned ${row.tool_name} on time`, 'loan', row.id);
  return { refund, toLender };
}

/* ── Read ─────────────────────────────────────────── */
// as=borrower | owner | all (admin);  status=open | history | action | overdue | <status>
router.get('/', requireAuth, handle(async (req, res) => {
  const as = String(req.query.as || 'borrower');
  const where = [];
  const params = [];
  if (as === 'all') {
    if (req.user.role !== 'admin') fail(403, 'Admin access only.');
  } else {
    where.push(as === 'owner' ? 'l.owner_id = ?' : 'l.borrower_id = ?');
    params.push(req.user.id);
  }
  const status = String(req.query.status || '');
  const inList = list => { where.push(`l.status IN (${list.map(() => '?').join(',')})`); params.push(...list); };
  if (status === 'open') inList(OPEN);
  else if (status === 'history') inList(FINAL);
  else if (status === 'overdue') { where.push("l.status = 'active' AND l.end_date < ?"); params.push(today()); }
  else if (status) inList([status]);

  const q = cleanText(req.query.q, 60);
  if (q) { where.push('(t.name ILIKE ? OR b.full_name ILIKE ? OR o.full_name ILIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }

  const rows = await db.all(`${LOAN_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.updated_at DESC, l.id DESC LIMIT 300`, ...params);
  res.json({ loans: await serializeLoans(rows, req.user) });
}));

router.get('/chat-contacts', requireStudent, handle(async (req, res) => {
  // A lender only sees unpaid bookings here after a chat has started.
  // $1 (instead of ?) is the signed-in user's id; it is used four times, so it is passed only once.
  const rows = await db.all(`
    SELECT l.id, l.status, t.name AS "itemName",
           p.id AS "peerId", p.full_name AS "peerName", p.avatar_path AS "peerAvatar",
           (SELECT COUNT(*) FROM messages m
            WHERE m.loan_id = l.id AND m.sender_id != $1 AND m.read_at IS NULL) AS unread
    FROM loans l
    JOIN tools t ON t.id = l.tool_id
    JOIN users p ON p.id = CASE WHEN l.borrower_id = $1 THEN l.owner_id ELSE l.borrower_id END
    WHERE l.borrower_id = $1 OR (
      l.owner_id = $1 AND (l.status != 'awaiting_payment' OR
        EXISTS (SELECT 1 FROM messages m WHERE m.loan_id = l.id))
    )
    ORDER BY GREATEST(l.updated_at, COALESCE(
      (SELECT m.created_at FROM messages m WHERE m.loan_id = l.id ORDER BY m.id DESC LIMIT 1),
      l.updated_at
    )) DESC, l.id DESC
  `, req.user.id);

  res.set('Cache-Control', 'no-store').json({
    threads: rows.map(row => ({
      id: row.id,
      ref: loanRef(row.id),
      itemName: row.itemName,
      status: row.status,
      canSend: !FINAL.includes(row.status),
      unread: row.unread,
      peer: { id: row.peerId, name: row.peerName, avatar: imageUrl(row.peerAvatar) },
    })),
  });
}));

router.get('/eligibility', requireStudent, handle(async (req, res) => {
  res.json({
    blocked: await borrowerBlockReason(req.user.id),
    maxLoanDays: config.MAX_LOAN_DAYS, maxStartAheadDays: config.MAX_START_AHEAD_DAYS, today: today(),
  });
}));

router.get('/:id', requireAuth, handle(async (req, res) => {
  const row = await getLoanRow(req.params.id);
  if (!row || (req.user.role !== 'admin' && ![row.borrower_id, row.owner_id].includes(req.user.id))) fail(404, 'Booking not found.');
  const loan = await serializeOne(row, req.user);
  loan.paymentWindowMinutes = config.PAYMENT_WINDOW_MINUTES;   // checkout shows a countdown
  loan.events = await db.all(`SELECT e.action, e.note, e.created_at AS "createdAt", u.full_name AS actor
                            FROM loan_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.loan_id = ? ORDER BY e.id`, row.id);
  loan.proposals = await db.all(`SELECT p.handover_time AS time, p.location, p.message, p.status, p.created_at AS "createdAt",
                                      p.proposer_id AS "proposerId", u.full_name AS proposer
                               FROM handover_proposals p JOIN users u ON u.id = p.proposer_id WHERE p.loan_id = ? ORDER BY p.id`, row.id);
  loan.transactions = await db.all(`SELECT t.type, t.amount, t.reference, t.note, t.created_at AS "createdAt", u.full_name AS party
                                  FROM transactions t JOIN users u ON u.id = t.user_id WHERE t.loan_id = ? ORDER BY t.id`, row.id);
  if (row.status === 'completed') {
    loan.myReviews = await db.all(`SELECT id, target_type AS "targetType", rating, comment, created_at AS "createdAt" FROM reviews
                                 WHERE loan_id = ? AND reviewer_id = ? AND removed = 0`, row.id, req.user.id);
    loan.reviewEditDays = config.REVIEW_EDIT_DAYS;
  }
  res.json({ loan });
}));

/* ── Create: book + choose handover proposal ──────── */
router.post('/', requireStudent, handle(async (req, res) => {
  const body = req.body || {};
  const toolId    = Number(body.toolId);
  const startDate = String(body.startDate || '');
  const endDate   = String(body.endDate || '');
  const message   = cleanMultiline(body.message, 500);

  const tool = await db.get(`SELECT t.*, u.status AS owner_status FROM tools t JOIN users u ON u.id = t.owner_id WHERE t.id = ?`, toolId);
  if (!tool || tool.status === 'removed' || tool.owner_status !== 'active') fail(404, 'This listing is not available.');
  if (tool.status === 'maintenance') fail(409, 'This item is under maintenance and cannot be booked right now.');
  if (tool.owner_id === req.user.id) fail(400, 'You cannot book your own item.');

  const blocked = await borrowerBlockReason(req.user.id);
  if (blocked) fail(409, blocked);
  const open = await count(`SELECT COUNT(*) AS n FROM loans WHERE borrower_id = ? AND status IN ('awaiting_payment', 'pending')`, req.user.id);
  if (open >= config.MAX_PENDING_REQUESTS) fail(409, `You can have at most ${config.MAX_PENDING_REQUESTS} unconfirmed bookings at a time.`);
  if (await db.get(`SELECT 1 FROM loans WHERE tool_id = ? AND borrower_id = ? AND status IN ('awaiting_payment', 'pending')`, toolId, req.user.id)) {
    fail(409, 'You already have an unconfirmed booking for this item. Check My Bookings.');
  }

  const errors = {};
  const maxDays = Math.min(tool.max_days, config.MAX_LOAN_DAYS);
  if (!isDateStr(startDate)) errors.startDate = 'Choose a pick-up date.';
  else if (startDate < today()) errors.startDate = 'Pick-up date cannot be in the past.';
  else if (startDate > addDays(today(), config.MAX_START_AHEAD_DAYS)) errors.startDate = `Pick-up must be within ${config.MAX_START_AHEAD_DAYS} days.`;
  if (!isDateStr(endDate)) errors.endDate = 'Choose a return date.';
  else if (isDateStr(startDate)) {
    const days = daysBetween(startDate, endDate);
    if (days < 1) errors.endDate = 'Return date must be after the pick-up date.';
    else if (days > maxDays) errors.endDate = `The lender allows at most ${plural(maxDays, 'day')} for this item.`;
  }
  if (message.length < 5) errors.message = 'Tell the lender briefly what you need it for.';
  const handover = isDateStr(startDate) ? readHandover(body, startDate, errors) : null;
  if (Object.keys(errors).length) fail(400, 'Please fix the highlighted fields.', errors);

  const conflict = await findConflict(toolId, startDate, endDate);
  if (conflict) fail(409, `These dates overlap another confirmed booking (${conflict.start_date} → ${conflict.end_date}). Choose different dates.`, { startDate: 'Dates unavailable.' });

  const days = daysBetween(startDate, endDate);
  const loanId = await transaction(async () => {
    const id = await db.insert(`INSERT INTO loans (tool_id, borrower_id, owner_id, start_date, end_date, days, daily_rate, rental_total, deposit, message,
                                  handover_time, handover_location) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, toolId, req.user.id, tool.owner_id, startDate, endDate, days, tool.daily_rate, tool.daily_rate * days, tool.deposit, message, handover.time, handover.location);
    await db.run('INSERT INTO handover_proposals (loan_id, proposer_id, handover_time, location) VALUES (?, ?, ?, ?)', id, req.user.id, handover.time, handover.location);
    await logEvent(id, req.user.id, 'requested');
    return id;
  });
  res.status(201).json({ message: 'Booking created. Complete the payment to send it to the lender.', loan: await serializeOne(await getLoanRow(loanId), req.user) });
}));

/* ── Payment with Campus Credit ───────────────────── */
// The borrower pays rental fee + deposit from their wallet into escrow.
router.post('/:id/pay', requireStudent, handle(async (req, res) => {
  const { row } = await loadForAction(req, ['borrower'], ['awaiting_payment']);
  // A student who was flagged (or went overdue) after booking cannot finish paying.
  const blocked = await borrowerBlockReason(req.user.id);
  if (blocked) fail(409, blocked);
  // The server enforces the payment window itself; the page's countdown is only a display,
  // and the expiry job may not have run yet (it runs every few minutes, not while the server sleeps).
  const deadline = Date.parse(row.created_at.replace(' ', 'T') + 'Z') + config.PAYMENT_WINDOW_MINUTES * 60000;
  if (Date.now() > deadline) {
    await skipIfMovedOn(() => expireUnpaid(row));
    fail(409, 'The payment window has expired and this booking was released. Please book again.');
  }

  const total = row.rental_total + row.deposit;
  const reference = await transaction(async () => {
    // Mark the booking paid first: if it was already paid (e.g. a second tab), this stops here.
    await setLoan(row.id, { status: 'pending', awaiting: 'lender', paid_at: 'NOW' }, 'awaiting_payment');
    // If the balance is too low this fails and the whole transaction is undone.
    await takeCredit(row.borrower_id, total);
    const txRef = await addTransaction(row.id, row.borrower_id, 'payment', total, 'PAY', { method: 'wallet' });
    await logEvent(row.id, req.user.id, 'paid', `${rm(total)} held in escrow`);
    await notify(row.owner_id, 'New booking request', `${req.user.full_name} booked your ${row.tool_name} for ${row.start_date} → ${row.end_date} and paid ${rm(total)} into escrow.`, 'requests.html');
    return txRef;
  });
  await respond(res, req, row.id, `Payment successful. ${rm(total)} is held safely in escrow until the handover.`, { reference });
}));

/* ── Lender / borrower negotiation ────────────────── */
router.post('/:id/accept', requireStudent, handle(async (req, res) => {
  const { row, role } = await loadForAction(req, ['borrower', 'lender'], ['pending']);
  if (row.awaiting !== role) fail(409, 'Waiting for the other party to respond.');
  if (row.tool_status !== 'available') fail(409, 'This item is not available (under maintenance or removed).');
  const conflict = await findConflict(row.tool_id, row.start_date, row.end_date, row.id);
  if (conflict) fail(409, 'Another booking for overlapping dates was already confirmed. Decline this one instead.');
  const blockReason = await borrowerBlockReason(row.borrower_id, { ignoreTrustFlag: true });
  if (blockReason) fail(409, `${row.borrower_name} cannot be confirmed: ${blockReason}`);

  const pin = String(crypto.randomInt(0, 10000)).padStart(4, '0');
  const note = cleanText(req.body?.note, 300) || row.owner_note;
  await transaction(async () => {
    await setLoan(row.id, { status: 'confirmed', confirmed_at: 'NOW', pin, pin_attempts: 0, owner_note: note || null }, 'pending');
    await db.run("UPDATE handover_proposals SET status = 'accepted' WHERE loan_id = ? AND status = 'open'", row.id);
    await logEvent(row.id, req.user.id, 'confirmed', `Handover ${row.handover_time} at ${row.handover_location}`);

    // Overlapping unconfirmed requests for the same item are declined and refunded.
    const overlapping = await db.all(`SELECT * FROM loans WHERE tool_id = ? AND id != ? AND status IN ('awaiting_payment', 'pending')
                                    AND start_date < ? AND end_date > ?`, row.tool_id, row.id, row.end_date, row.start_date);
    for (const other of overlapping) {
      const refundText = await closeWithRefund(other, 'declined', row.owner_id, 'Dates taken by another confirmed booking');
      await notify(other.borrower_id, 'Booking declined', `Your booking for ${row.tool_name} was declined because those dates were confirmed for someone else.${refundText}`, 'my-loans.html');
    }
  });
  const when = `${row.handover_time} at ${row.handover_location}`;
  await notify(row.borrower_id, 'Booking confirmed – your handover PIN is ready', `Meet ${row.owner_name} on ${when}. Show your 4-digit PIN from My Bookings only when you receive the item.`, 'my-loans.html');
  await notify(row.owner_id, 'Booking confirmed', `Meet ${row.borrower_name} on ${when}. Ask for their 4-digit PIN at the handover.`, 'requests.html');
  await respond(res, req, row.id, 'Booking confirmed. A handover PIN has been issued to the borrower.');
}));

router.post('/:id/counter', requireStudent, handle(async (req, res) => {
  const { row, role } = await loadForAction(req, ['borrower', 'lender'], ['pending']);
  if (row.awaiting !== role) fail(409, 'Waiting for the other party to respond.');
  const errors = {};
  const handover = readHandover(req.body || {}, row.start_date, errors);
  const message = cleanText(req.body?.message, 300);
  if (Object.keys(errors).length) fail(400, 'Please fix the highlighted fields.', errors);
  if (handover.time === row.handover_time && handover.location === row.handover_location) fail(400, 'Change the time or the place to make a counter-offer.');

  const other = role === 'lender' ? 'borrower' : 'lender';
  await transaction(async () => {
    await db.run("UPDATE handover_proposals SET status = 'superseded' WHERE loan_id = ? AND status = 'open'", row.id);
    await db.run('INSERT INTO handover_proposals (loan_id, proposer_id, handover_time, location, message) VALUES (?, ?, ?, ?, ?)', row.id, req.user.id, handover.time, handover.location, message || null);
    await setLoan(row.id, { awaiting: other, handover_time: handover.time, handover_location: handover.location }, 'pending');
    await logEvent(row.id, req.user.id, 'counter_offer', `${handover.time} at ${handover.location}${message ? ' – ' + message : ''}`);
  });
  await notify(other === 'lender' ? row.owner_id : row.borrower_id, 'New handover proposal',
    `${req.user.full_name} proposed ${handover.time} at ${handover.location} for ${row.tool_name}. Accept, counter or decline.`,
    other === 'lender' ? 'requests.html' : 'my-loans.html');
  await respond(res, req, row.id, 'Counter-offer sent.');
}));

router.post('/:id/decline', requireStudent, handle(async (req, res) => {
  const { row, role } = await loadForAction(req, ['borrower', 'lender'], ['pending']);
  if (role === 'borrower' && row.awaiting !== 'borrower') fail(409, 'You can cancel this booking instead.');
  const note = cleanText(req.body?.note, 300);
  let reason = role === 'lender' ? 'Declined by lender' : 'Borrower declined the counter-offer';
  if (note) reason += ': ' + note;

  const refundText = await transaction(() => closeWithRefund(row, 'declined', req.user.id, reason));
  // Tell the other person. The lender declining → tell the borrower, and the other way round.
  const target = role === 'lender' ? row.borrower_id : row.owner_id;
  const link = role === 'lender' ? 'my-loans.html' : 'requests.html';
  await notify(target, 'Booking declined', `${req.user.full_name} declined the booking for ${row.tool_name}.${note ? ' Note: ' + note : ''}${refundText}`, link);
  await respond(res, req, row.id, 'Booking declined. Any payment has been fully refunded.');
}));

router.post('/:id/cancel', requireStudent, handle(async (req, res) => {
  const { row, role } = await loadForAction(req, ['borrower', 'lender'], ['awaiting_payment', 'pending', 'confirmed']);
  const note = cleanText(req.body?.reason, 300);
  let reason = `Cancelled by ${role}`;
  if (note) reason += ': ' + note;

  const refundText = await transaction(() => closeWithRefund(row, 'cancelled', req.user.id, reason));
  // An unpaid booking was never shown to the lender, so there is nobody to tell.
  if (row.status !== 'awaiting_payment') {
    const target = role === 'lender' ? row.borrower_id : row.owner_id;
    const link = role === 'lender' ? 'my-loans.html' : 'requests.html';
    await notify(target, 'Booking cancelled', `${req.user.full_name} cancelled the booking for ${row.tool_name}.${note ? ' Reason: ' + note : ''}${refundText}`, link);
  }
  await respond(res, req, row.id, row.paid_at ? 'Booking cancelled. The payment has been fully refunded.' : 'Booking cancelled.');
}));

/* ── Handover PIN ─────────────────────────────────── */
router.post('/:id/verify-pin', requireStudent, handle(async (req, res) => {
  const { row } = await loadForAction(req, ['lender'], ['confirmed']);
  if (row.pin_locked_until > now()) {
    const minutes = Math.ceil((row.pin_locked_until - now()) / 60000);
    fail(423, `Too many wrong PINs. Try again in ${plural(minutes, 'minute')}.`);
  }
  if (today() < addDays(row.start_date, -1)) fail(409, 'The handover is not due yet. You can verify the PIN from the day before the pick-up date.');
  if (today() >= row.end_date) fail(409, 'The rental period has already ended. Cancel this booking so the borrower is refunded.');

  const pin = String(req.body?.pin || '');
  const ok = /^\d{4}$/.test(pin) && crypto.timingSafeEqual(Buffer.from(pin), Buffer.from(row.pin));
  if (!ok) {
    // Count the wrong try inside the database (not row.pin_attempts + 1), so several guesses sent
    // at the same moment all count towards the limit. Same idea as adjustTrust in helpers.js.
    const { pin_attempts: attempts } = await db.get('UPDATE loans SET pin_attempts = pin_attempts + 1 WHERE id = ? RETURNING pin_attempts', row.id);
    if (attempts >= config.PIN_MAX_ATTEMPTS) {
      await setLoan(row.id, { pin_attempts: 0, pin_locked_until: now() + config.PIN_LOCK_MINUTES * 60000 });
      await logEvent(row.id, req.user.id, 'pin_locked');
      await notify(row.borrower_id, 'Handover PIN locked', `Several wrong PINs were entered for ${row.tool_name}. PIN entry is locked for ${config.PIN_LOCK_MINUTES} minutes.`, 'my-loans.html');
      fail(423, `Wrong PIN. PIN entry is locked for ${config.PIN_LOCK_MINUTES} minutes.`);
    }
    const left = config.PIN_MAX_ATTEMPTS - attempts;
    fail(400, `Wrong PIN. ${plural(left, 'attempt')} left.`, { pin: 'Wrong PIN.' });
  }

  await transaction(async () => {
    await setLoan(row.id, { status: 'active', handed_over_at: 'NOW', pin_attempts: 0 }, 'confirmed');
    await addTransaction(row.id, row.owner_id, 'release_fee', row.rental_total, 'REL', { note: 'Rental fee released after PIN verification' });
    await addCredit(row.owner_id, row.rental_total);
    await logEvent(row.id, req.user.id, 'handed_over', `PIN verified · ${rm(row.rental_total)} released to lender`);
  });
  await notify(row.borrower_id, 'Handover verified', `You now have ${row.tool_name}. Return it by ${row.end_date}. Your ${rm(row.deposit)} deposit stays in escrow until the return is inspected.`, 'my-loans.html');
  await notify(row.owner_id, 'Rental fee released', `${rm(row.rental_total)} for ${row.tool_name} has been released to you.`, 'requests.html');
  await respond(res, req, row.id, `PIN verified – handover complete. ${rm(row.rental_total)} has been released to you.`);
}));

/* ── Return & inspection ──────────────────────────── */
router.post('/:id/return', requireStudent, handle(async (req, res) => {
  const { row } = await loadForAction(req, ['borrower'], ['active']);
  if (!req.body?.photo) fail(400, 'Upload a photo showing the condition of the item.', { photo: 'A condition photo is required.' });
  const note  = cleanMultiline(req.body?.note, 300) || null;
  const photo = await saveImage(req.body.photo, 'returns');
  await setLoan(row.id, { status: 'return_pending', returned_at: 'NOW', return_photo: photo, return_note: note }, 'active');
  await logEvent(row.id, req.user.id, 'return_submitted', note);
  await notify(row.owner_id, 'Item returned – please inspect', `${req.user.full_name} returned ${row.tool_name}. Inspect it and confirm, or report a problem within ${config.AUTO_COMPLETE_INSPECTION_DAYS} days.`, 'requests.html');
  await respond(res, req, row.id, 'Return confirmed on your side. The lender will inspect the item and release your deposit.');
}));

router.post('/:id/inspect', requireStudent, handle(async (req, res) => {
  const { row } = await loadForAction(req, ['lender'], ['return_pending']);
  const note = cleanText(req.body?.note, 300) || null;
  const result = await transaction(async () => {
    if (note) await setLoan(row.id, { owner_note: note });
    await logEvent(row.id, req.user.id, 'inspected', note || 'No issues found');
    return await completeLoan(await getLoanRow(row.id), { actorId: req.user.id });
  });
  await notify(row.borrower_id, 'Return confirmed – deposit refunded', `${req.user.full_name} confirmed ${row.tool_name} is fine. ${rm(result.refund)} deposit has been refunded. You can now rate this booking.`, 'history.html');
  await respond(res, req, row.id, 'Return confirmed. The deposit has been refunded and the booking is complete.');
}));

/* ── Admin: void a meetup that did not take place ─── */
router.post('/:id/void', requireAdmin, handle(async (req, res) => {
  const row = await getLoanRow(req.params.id);
  if (!row) fail(404, 'Booking not found.');
  if (!['confirmed', 'pending'].includes(row.status)) fail(409, 'Only bookings that have not been handed over can be voided.');
  const reason = cleanText(req.body?.reason, 300);
  if (reason.length < 5) fail(400, 'Give a reason for voiding this handover.', { reason: 'Enter a reason.' });
  const refundText = await transaction(() => closeWithRefund(row, 'voided', req.user.id, `Voided by admin: ${reason}`));
  const text = `The handover for ${row.tool_name} was voided by an admin. Reason: ${reason}.${refundText}`;
  await notify(row.borrower_id, 'Handover voided', text, 'history.html');
  await notify(row.owner_id, 'Handover voided', text, 'history.html');
  res.json({ message: 'Handover voided and the borrower fully refunded. The record stays in the transaction history.' });
}));

/* ── In-web chat ──────────────────────────────────── */
async function chatLoan(req) {
  const row = await db.get(`SELECT id, borrower_id, owner_id, status, paid_at, handed_over_at, returned_at
                          FROM loans WHERE id = ?`, Number(req.params.id));
  if (!row || (req.user.role !== 'admin' && ![row.borrower_id, row.owner_id].includes(req.user.id))) fail(404, 'Booking not found.');
  return row;
}

async function chatRating(loan, userId) {
  if (!canRateInChat(loan)) return null;

  const review = await db.get(`SELECT rating, removed FROM reviews
                              WHERE loan_id = ? AND reviewer_id = ? AND target_type = 'user'`, loan.id, userId);
  if (review?.removed) return null;
  return { stars: review?.rating || 0 };
}

router.get('/:id/messages', requireAuth, handle(async (req, res) => {
  const row = await chatLoan(req);
  const cursor = Number(req.query.after);
  const after = Number.isSafeInteger(cursor) && cursor > 0 ? cursor : 0;
  const messages = (await db.all(`SELECT m.id, m.body, m.created_at AS "createdAt", m.sender_id AS "senderId", u.full_name AS sender, u.avatar_path AS avatar
                               FROM messages m JOIN users u ON u.id = m.sender_id WHERE m.loan_id = ? AND m.id > ? ORDER BY m.id LIMIT 200`, row.id, after))
    .map(m => ({ ...m, avatar: imageUrl(m.avatar), mine: m.senderId === req.user.id }));

  res.set('Cache-Control', 'no-store');
  if (req.user.role === 'admin') {
    return res.json({ messages, canSend: false, peer: null, lastReadId: 0, rating: null });
  }

  const otherId = req.user.id === row.borrower_id ? row.owner_id : row.borrower_id;
  const other = await db.get('SELECT full_name AS name FROM users WHERE id = ?', otherId);
  const receipt = await db.get(`SELECT MAX(id) AS "lastReadId" FROM messages
                               WHERE loan_id = ? AND sender_id = ? AND read_at IS NOT NULL`, row.id, req.user.id);
  res.json({
    messages,
    canSend: !FINAL.includes(row.status),
    peer: { name: other.name, online: isUserOnline(otherId) },
    lastReadId: receipt.lastReadId || 0,
    rating: await chatRating(row, req.user.id),
  });
}));

router.post('/:id/messages/read', requireStudent, handle(async (req, res) => {
  const loan = await chatLoan(req);
  const throughId = Number(req.body?.throughId);
  if (!Number.isSafeInteger(throughId) || throughId < 1) fail(400, 'Choose a message from this chat.');
  const message = await db.get('SELECT id FROM messages WHERE loan_id = ? AND id = ?', loan.id, throughId);
  if (!message) fail(400, 'Choose a message from this chat.');

  // Only acknowledge the other person's messages, up to the one shown on screen.
  await db.run(`UPDATE messages SET read_at = now_text()
               WHERE loan_id = ? AND id <= ? AND sender_id != ? AND read_at IS NULL`, loan.id, throughId, req.user.id);
  const unread = await count('SELECT COUNT(*) AS n FROM messages WHERE loan_id = ? AND sender_id != ? AND read_at IS NULL', loan.id, req.user.id);
  res.json({ throughId, unread });
}));

router.post('/:id/messages', requireStudent, handle(async (req, res) => {
  const row = await chatLoan(req);
  if (FINAL.includes(row.status)) fail(409, 'This booking is closed. The chat is read-only.');
  const body = cleanMultiline(req.body?.body, 1000);
  if (!body) fail(400, 'Type a message first.');
  const id = await db.insert('INSERT INTO messages (loan_id, sender_id, body) VALUES (?, ?, ?)', row.id, req.user.id, body);
  // Notify at most once per conversation until the other person opens it.
  const other = req.user.id === row.borrower_id ? row.owner_id : row.borrower_id;
  const unreadBefore = await count('SELECT COUNT(*) AS n FROM messages WHERE loan_id = ? AND sender_id = ? AND read_at IS NULL AND id != ?', row.id, req.user.id, id);
  if (!unreadBefore) {
    await notify(other, 'New message', `${req.user.full_name}: ${body.slice(0, 80)}${body.length > 80 ? '…' : ''}`,
      `chat.html?person=${req.user.id}&booking=${row.id}`);
  }
  res.status(201).json({ id });
}));

/* ── Background jobs ──────────────────────────────── */
/** Cancel an unpaid booking whose payment window has passed (no-op if it was paid meanwhile). */
async function expireUnpaid(row) {
  await transaction(async () => {
    await setLoan(row.id, { status: 'cancelled', cancel_reason: 'Payment not completed in time' }, 'awaiting_payment');
    await logEvent(row.id, null, 'cancelled', 'Payment window expired');
  });
}

/** Run one job step; if a user changed that booking at the same moment (409), skip it. */
async function skipIfMovedOn(fn) {
  try { return await fn(); }
  catch (err) { if (err.status === 409) return null; throw err; }
}

async function runJobs() {
  // Unpaid bookings expire.
  const cutoff = sqlTime(Date.now() - config.PAYMENT_WINDOW_MINUTES * 60000);
  for (const row of await db.all(`${LOAN_SELECT} WHERE l.status = 'awaiting_payment' AND l.created_at < ?`, cutoff)) {
    await skipIfMovedOn(() => expireUnpaid(row));
  }

  // Confirmed meetups that never happened are voided and refunded.
  for (const row of await db.all(`${LOAN_SELECT} WHERE l.status = 'confirmed' AND l.start_date < ?`, addDays(today(), -config.AUTO_VOID_AFTER_DAYS))) {
    const refundText = await skipIfMovedOn(() => transaction(() => closeWithRefund(row, 'voided', null, 'Handover did not take place')));
    if (refundText === null) continue;   // someone changed this booking at the same moment
    const text = `No handover was recorded for ${row.tool_name} by ${addDays(row.start_date, config.AUTO_VOID_AFTER_DAYS)}.${refundText}`;
    await notify(row.borrower_id, 'Handover voided automatically', text, 'history.html');
    await notify(row.owner_id, 'Handover voided automatically', text, 'history.html');
  }

  // Returns the lender never inspected are completed (deposit back to borrower).
  const inspectCutoff = sqlTime(Date.now() - config.AUTO_COMPLETE_INSPECTION_DAYS * 86400000);
  for (const row of await db.all(`${LOAN_SELECT} WHERE l.status = 'return_pending' AND l.returned_at < ?`, inspectCutoff)) {
    const result = await skipIfMovedOn(() => transaction(() => completeLoan(row)));
    if (!result) continue;
    await notify(row.borrower_id, 'Deposit refunded', `The lender did not report any problem with ${row.tool_name}. ${rm(result.refund)} has been refunded.`, 'history.html');
    await notify(row.owner_id, 'Booking completed automatically', `${row.tool_name} was not inspected within ${config.AUTO_COMPLETE_INSPECTION_DAYS} days, so the deposit was refunded to the borrower.`, 'history.html');
  }

  // Due-date reminders (once each).
  const remindOnce = async (row, action, title, body) => {
    if (await db.get('SELECT 1 FROM loan_events WHERE loan_id = ? AND action = ?', row.id, action)) return;
    await logEvent(row.id, null, action);
    await notify(row.borrower_id, title, body, 'my-loans.html');
  };
  for (const row of await db.all(`${LOAN_SELECT} WHERE l.status = 'active' AND l.end_date <= ?`, addDays(today(), 1))) {
    if (row.end_date < today()) {
      await remindOnce(row, 'reminder_overdue', 'Item overdue', `${row.tool_name} was due on ${row.end_date}. Return it to ${row.owner_name} now – late returns cost ${config.TRUST_PENALTY.late_return} Trust Points.`);
    } else {
      await remindOnce(row, 'reminder_due', 'Return reminder', `${row.tool_name} is due on ${row.end_date}.`);
    }
  }
}

module.exports = { router, serializeLoans, LOAN_SELECT, getLoanRow, closeWithRefund, completeLoan, runJobs, borrowerBlockReason, loanRef, setLoan };
