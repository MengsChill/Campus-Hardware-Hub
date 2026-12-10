/* ============================================================
   Contact Admin – students ask questions, admins reply.
   ============================================================ */

const SUPPORT_STATUS = {
  open:     ['badge-orange', 'Waiting for admin'],
  resolved: ['badge-green',  'Answered'],
};

App.ready(async user => {
  const { esc } = App;
  const isAdmin = user.role === 'admin';
  const list = document.getElementById('supportList');
  const tabs = document.getElementById('supportTabs');
  const form = document.getElementById('supportForm');
  let tickets = [];
  let filter = 'open';

  if (isAdmin) {
    document.getElementById('supportTitle').textContent = 'Support Requests';
    document.getElementById('supportIntro').textContent = 'Questions sent by students. Reply to answer and close a request.';
    document.title = 'Support Requests – Campus Hardware Lending System';
    tabs.hidden = false;
  } else {
    form.hidden = false;
    document.getElementById('supportListTitle').hidden = false;
  }

  function card(t) {
    const [cls, label] = SUPPORT_STATUS[t.status];
    return `
      <article class="loan-card support-card">
        <div>
          <span class="loan-ref">${isAdmin ? `${esc(t.user.name)} · <a href="mailto:${esc(t.user.email)}?subject=${encodeURIComponent('Re: ' + t.subject)}">${esc(t.user.email)}</a> · ` : ''}${App.fmtDateTime(t.createdAt)}</span>
          <div class="loan-card-head"><span class="loan-card-title">${esc(t.subject)}</span><span class="badge ${cls}">${label}</span>
            ${isAdmin && t.fromSignIn ? `<span class="badge badge-gray">From sign-in page${t.user.id ? '' : ' · no account'}</span>` : ''}</div>
          <div class="loan-message">${esc(t.message)}</div>
          ${t.reply ? `<div class="loan-message owner"><strong>Admin reply</strong> · ${App.fmtDateTime(t.repliedAt)}<br />${esc(t.reply)}</div>` : ''}
        </div>
        ${isAdmin && t.status === 'open' ? `<div class="loan-actions"><button type="button" class="btn-primary" data-reply="${t.id}">Reply</button></div>` : ''}
      </article>`;
  }

  function render() {
    let shown = tickets;
    if (isAdmin) {
      tabs.querySelectorAll('[data-tab]').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.tab === filter);
        tab.querySelector('.tab-count').textContent = tickets.filter(t => t.status === tab.dataset.tab).length;
      });
      shown = tickets.filter(t => t.status === filter);
    }
    list.innerHTML = shown.length
      ? shown.map(card).join('')
      : App.emptyState(isAdmin ? (filter === 'open' ? 'No open requests.' : 'No answered requests yet.') : "You haven't asked anything yet.");
  }

  async function load() {
    list.innerHTML = App.loading();
    try {
      ({ tickets } = await App.api('/api/support'));
      render();
    } catch (err) {
      list.innerHTML = App.emptyState(err.message);
    }
  }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    App.clearFieldErrors(form);
    const btn = form.querySelector('button[type=submit]');
    try {
      const res = await App.withLoading(btn, () => App.api('/api/support', {
        subject: document.getElementById('subject').value,
        message: document.getElementById('message').value,
      }));
      form.reset();
      showToast(res.message, 'success');
      load();
    } catch (err) {
      if (!App.showFieldErrors(err)) showToast(err.message, 'error');
    }
  });

  function openReply(id) {
    const t = tickets.find(x => x.id === id);
    const m = App.modal({
      title: `Reply to ${t.user.name}`,
      body: `
        <p class="loan-hint"><strong>${esc(t.subject)}</strong></p>
        <div class="loan-message" style="margin-bottom:14px;">${esc(t.message)}</div>
        ${t.fromSignIn ? `<p class="loan-hint">Sent from the sign-in page${t.user.id ? '. The reply also shows on their Contact Admin page when they sign in' : ' by someone without an account, so they can\'t see replies here'}. Email your answer to <a href="mailto:${esc(t.user.email)}?subject=${encodeURIComponent('Re: ' + t.subject)}">${esc(t.user.email)}</a> too, then record it below.</p>` : ''}
        <div class="form-group">
          <label for="reply">Your reply</label>
          <textarea id="reply" class="form-control" rows="5" maxlength="2000"></textarea>
          <span class="error-msg" id="replyErr"></span>
        </div>`,
      footer: `<button type="button" class="btn-secondary" data-close>Cancel</button>
               <button type="button" class="btn-primary" id="sendReply"><span class="btn-text">Send Reply</span></button>`,
    });
    const btn = m.el.querySelector('#sendReply');
    btn.addEventListener('click', async () => {
      App.clearFieldErrors(m.el);
      try {
        const res = await App.withLoading(btn, () => App.api(`/api/support/${id}/reply`, { reply: m.el.querySelector('#reply').value }));
        m.close();
        showToast(res.message, 'success');
        load();
      } catch (err) {
        if (!App.showFieldErrors(err)) showToast(err.message, 'error');
      }
    });
  }

  list.addEventListener('click', e => { const b = e.target.closest('[data-reply]'); if (b) openReply(Number(b.dataset.reply)); });
  tabs.addEventListener('click', e => { const t = e.target.closest('[data-tab]'); if (t) { filter = t.dataset.tab; render(); } });
  load();
});
