/* ============================================================
   Checkout – pay for a booking with Campus Credit (Module 3)
   No real money moves: the wallet is simulated.
   ============================================================ */

App.ready(async () => {
  const { esc } = App;
  const root = document.getElementById('checkout');
  const id = Number(new URLSearchParams(location.search).get('booking'));
  if (!id) { root.innerHTML = App.emptyState('No booking selected.', '<a href="my-loans.html" class="btn-primary">My Bookings</a>'); return; }

  let loan, wallet;
  let timer = null;   // payment countdown
  try {
    [{ loan }, wallet] = await Promise.all([App.api(`/api/loans/${id}`), App.api('/api/wallet')]);
  } catch (err) { root.innerHTML = App.emptyState(err.message); return; }

  if (loan.viewerRole !== 'borrower') { root.innerHTML = App.emptyState('Only the borrower can pay for this booking.'); return; }
  if (loan.status !== 'awaiting_payment') {
    // Already paid → show the success card; closed (cancelled, declined, voided) → say it is no longer active.
    const closed = ['cancelled', 'declined', 'voided'].includes(loan.status);
    renderDone(closed ? null : loan);
    return;
  }

  const deadline = new Date(new Date(loan.timestamps.created.replace(' ', 'T') + 'Z').getTime() + loan.paymentWindowMinutes * 60000);
  const enough = wallet.balance >= loan.cost.total;

  root.innerHTML = `
    <div class="checkout-grid">
      <section class="dash-card">
        <div class="card-header"><h3>Order summary</h3><span class="loan-ref">${esc(loan.ref)}</span></div>
        <div class="checkout-item">
          <div class="thumb lg">${App.toolImage(loan.tool.image, { small: true })}</div>
          <div><strong>${esc(loan.tool.name)}</strong><span>from ${esc(loan.owner.name)}</span></div>
        </div>
        <dl class="info-list" style="margin:14px 0;">
          <dt>Rental</dt><dd>${App.fmtDate(loan.startDate)} → ${App.fmtDate(loan.endDate)} (${App.plural(loan.days, 'day')})</dd>
          <dt>Handover</dt><dd>${App.fmtHandover(loan.handover.time)} · ${esc(loan.handover.location)}</dd>
        </dl>
        ${App.costTable(loan)}
        <ul class="escrow-steps">
          <li><div><strong>Held in escrow</strong>Your ${App.money(loan.cost.total)} is held by the system, not paid to the lender yet.</div></li>
          <li><div><strong>Released at handover</strong>The ${App.money(loan.cost.rental)} rental fee goes to the lender only when they verify your 4-digit PIN.</div></li>
          <li><div><strong>Deposit refunded</strong>Your ${App.money(loan.cost.deposit)} deposit comes back to your wallet after the return is inspected.</div></li>
          <li><div><strong>Full refund</strong>If the lender declines, or either side cancels before handover.</div></li>
        </ul>
      </section>

      <section class="dash-card pay-card">
        <div class="card-header"><h3>Pay with Campus Credit</h3></div>
        <dl class="info-list" style="margin-bottom:14px;">
          <dt>Wallet balance</dt><dd><strong>${App.money(wallet.balance)}</strong></dd>
          <dt>To pay</dt><dd><strong>${App.money(loan.cost.total)}</strong></dd>
        </dl>
        ${enough ? '' : `<div class="notice warning" style="margin-bottom:14px;"><div>Your balance is too low. <a href="wallet.html">Top up your wallet</a> first.</div></div>`}
        <p class="pay-timer" id="payTimer"></p>
        <button type="button" class="btn-primary btn-full" id="payBtn" style="margin-top:10px;padding:14px;"><span class="btn-text">Pay with Campus Credit</span></button>
        <button type="button" class="link-btn" id="cancelBooking">Cancel this booking</button>
      </section>
    </div>`;

  // Countdown for the payment window
  const timerEl = root.querySelector('#payTimer');
  const tick = () => {
    const left = Math.max(0, deadline - Date.now());
    const m = Math.floor(left / 60000), s = Math.floor((left % 60000) / 1000);
    timerEl.innerHTML = left
      ? `Complete payment within <strong>${m}:${String(s).padStart(2, '0')}</strong> or the booking is released.`
      : 'The payment window has expired. Please book again.';
    if (!left) { root.querySelector('#payBtn').disabled = true; clearInterval(timer); }
  };
  tick();
  timer = setInterval(tick, 1000);

  // Pay: the server takes the total from the wallet and holds it in escrow.
  root.querySelector('#payBtn').addEventListener('click', async e => {
    await App.withLoading(e.currentTarget, async () => {
      try {
        const res = await App.api(`/api/loans/${loan.id}/pay`, {});
        showToast(res.message, 'success');
        renderDone(res.loan, res.reference);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });

  root.querySelector('#cancelBooking').addEventListener('click', async () => {
    if (!await App.confirm({ title: 'Cancel booking', danger: true, confirmText: 'Cancel Booking', message: 'Cancel this booking? Nothing has been charged yet.' })) return;
    try { await App.api(`/api/loans/${loan.id}/cancel`, {}); window.location.href = 'my-loans.html'; }
    catch (err) { showToast(err.message, 'error'); }
  });

  function renderDone(paid, reference) {
    clearInterval(timer);   // the countdown's elements are about to be replaced
    App.refreshCounts();
    root.innerHTML = paid ? `
      <div class="dash-card pay-success">
        <div class="success-circle">&check;</div>
        <h2>Payment successful</h2>
        <p>${App.money(paid.cost.total)} is held in escrow. ${esc(paid.owner.name)} has been notified and will accept your handover proposal or suggest another time.</p>
        ${reference ? `<p class="loan-ref">Receipt ${esc(reference)}</p>` : ''}
        <div class="btn-row" style="justify-content:center;margin-top:16px;">
          <button type="button" class="btn-secondary" id="viewReceipt">View receipt</button>
          <a href="my-loans.html" class="btn-primary">Go to My Bookings</a>
        </div>
      </div>` : App.emptyState('This booking was cancelled or the payment window expired.', '<a href="catalog.html" class="btn-primary">Browse Hardware</a>');
    root.querySelector('#viewReceipt')?.addEventListener('click', () => App.showReceipt(paid.id));
  }
});
