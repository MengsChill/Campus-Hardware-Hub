/* ============================================================
   Wallet – Campus Credit balance, simulated top-up and history.
   ============================================================ */

// What each ledger row means for the person viewing their own wallet.
const WALLET_LABEL = {
  topup:             'Top-up',
  payment:           'Paid into escrow',
  refund:            'Refund',
  release_fee:       'Rental fee received',
  deposit_deduction: 'Deposit deduction received',
};

App.ready(async () => {
  const { esc } = App;
  const balanceEl = document.getElementById('walletBalance');
  const historyEl = document.getElementById('walletHistory');

  // Draw one history row. Only a payment takes money out; everything else adds money.
  function historyRow(item) {
    const sign = item.type === 'payment' ? '−' : '+';
    const details = [item.reference, App.fmtDateTime(item.createdAt)];
    if (item.toolName) details.push(item.toolName);
    return `
      <li class="${item.type}">
        <div><strong>${esc(WALLET_LABEL[item.type] || item.type)}</strong><small>${esc(details.join(' · '))}</small></div>
        <span>${sign}${App.money(item.amount)}</span>
      </li>`;
  }

  // Load the balance and history from the server and show them.
  async function load() {
    historyEl.innerHTML = App.loading();
    try {
      const data = await App.api('/api/wallet');
      balanceEl.textContent = App.money(data.balance);
      if (data.history.length) {
        historyEl.innerHTML = `<ul class="ledger">${data.history.map(historyRow).join('')}</ul>`;
      } else {
        historyEl.innerHTML = App.emptyState('No money movements yet.');
      }
    } catch (err) {
      historyEl.innerHTML = App.emptyState(err.message);
    }
  }

  // Top-up buttons: send the chosen amount, then reload the page data.
  document.getElementById('topupButtons').addEventListener('click', async e => {
    const button = e.target.closest('[data-amount]');
    if (!button) return;
    try {
      const result = await App.withLoading(button, () => App.api('/api/wallet/topup', { amount: Number(button.dataset.amount) }));
      showToast(result.message, 'success');
      load();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  load();
});
