/* The booking card and the Chat page share the same conversation UI. */
function chatBody(App) {
  return `
      <div class="chat-presence" role="status" hidden>
        <span class="chat-status-dot" aria-hidden="true"></span>
        <span data-peer-status></span>
      </div>
      <section class="chat-rating" aria-label="Booking rating" hidden>
        <form class="chat-rating-form">
          <strong>Rate this booking</strong>
          <div class="chat-stars" role="group" aria-label="Choose a star rating">
            ${[1, 2, 3, 4, 5].map(stars => `
              <button type="button" data-rating="${stars}" aria-label="${stars} out of 5 stars"
                      aria-pressed="false">★</button>`).join('')}
          </div>
          <button type="submit" class="btn-sm primary" disabled>Save rating</button>
        </form>
        <p class="chat-rating-saved" role="status" hidden></p>
      </section>
      <div class="chat-log" role="log" aria-label="Booking messages">${App.loading()}</div>`;
}

const chatFooter = `
  <form class="chat-form">
    <input class="form-control" maxlength="1000" autocomplete="off" aria-label="Message"
           placeholder="Loading chat…" disabled />
    <button type="submit" class="btn-primary" aria-label="Send message" disabled>
      <i class="fa-solid fa-paper-plane" aria-hidden="true"></i>
    </button>
  </form>`;

export function openBookingChat(App, loanId, title, toast) {
  let stop;
  const chat = App.modal({
    title: title || 'Chat',
    size: 'chat-dialog',
    body: chatBody(App),
    footer: chatFooter,
    onClose() {
      stop?.();
      App.refreshCounts();
    },
  });
  stop = bindBookingChat(App, chat.el, loanId, toast);
}

export function mountBookingChat(App, root, loanId, toast, onRead) {
  root.innerHTML = `
    <div class="chat-thread-body">${chatBody(App)}</div>
    <div class="chat-thread-footer">${chatFooter}</div>`;
  bindBookingChat(App, root, loanId, toast, onRead);
}

function bindBookingChat(App, root, loanId, toast, onRead) {
  const messagesUrl = `/api/loans/${loanId}/messages`;
  let lastMessageId = 0;
  let lastAcknowledgedId = 0;
  let hasLoaded = false;
  let polling = false;
  let markingRead = false;
  let canSend = false;
  let sending = false;
  let selectedStars = 0;
  let savedStars = 0;

  const presence = root.querySelector('.chat-presence');
  const peerStatus = presence.querySelector('[data-peer-status]');
  const log = root.querySelector('.chat-log');
  const messageForm = root.querySelector('.chat-form');
  const messageInput = messageForm.querySelector('input');
  const sendButton = messageForm.querySelector('button');
  const ratingCard = root.querySelector('.chat-rating');
  const ratingForm = ratingCard.querySelector('form');
  const starButtons = ratingForm.querySelectorAll('[data-rating]');
  const saveRating = ratingForm.querySelector('button[type="submit"]');
  const ratingResult = ratingCard.querySelector('.chat-rating-saved');

  function updatePresence(peer) {
    presence.hidden = !peer;
    if (!peer) return;
    presence.classList.toggle('is-online', peer.online);
    const text = `${peer.name} · ${peer.online ? 'Online' : 'Offline'}`;
    if (peerStatus.textContent !== text) peerStatus.textContent = text;
  }

  function updateRating(rating) {
    ratingCard.hidden = !rating;
    if (!rating) return;
    const stars = rating.stars || savedStars;
    ratingForm.hidden = stars > 0;
    ratingResult.hidden = stars === 0;
    const text = stars ? `Your rating: ${stars} / 5 stars` : '';
    if (ratingResult.textContent !== text) ratingResult.textContent = text;
  }

  function updateComposer() {
    sendButton.disabled = !canSend || sending;
    messageInput.disabled = !canSend;
    messageInput.placeholder = canSend ? 'Write a message…' : 'This chat is read-only.';
  }

  function nearBottom() {
    return log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  }

  function messageHtml(message, lastReadId) {
    const read = message.mine && message.id <= lastReadId;
    const sentAt = message.createdAt.replace(' ', 'T') + 'Z';
    return `
      <div class="chat-msg ${message.mine ? 'mine' : ''}">
        ${message.mine ? '' : App.avatar({ name: message.sender, avatar: message.avatar }, 'sm')}
        <div>
          <div class="chat-bubble">${App.esc(message.body)}</div>
          <div class="chat-meta">
            ${message.mine ? '' : App.esc(message.sender) + ' · '}
            <time datetime="${App.esc(sentAt)}">${App.fmtDateTime(message.createdAt)}</time>
            ${message.mine ? `<span class="chat-receipt ${read ? 'is-read' : ''}" data-message-id="${message.id}">${read ? 'Read' : 'Sent'}</span>` : ''}
          </div>
        </div>
      </div>`;
  }

  // A message is acknowledged only once the chat is visible and scrolled to the latest messages.
  async function markMessagesRead() {
    if (App.user.role === 'admin' || document.hidden || !root.isConnected ||
        markingRead || !nearBottom() || lastMessageId <= lastAcknowledgedId) return;

    markingRead = true;
    const throughId = lastMessageId;
    try {
      const { unread } = await App.api(`${messagesUrl}/read`, { throughId });
      lastAcknowledgedId = throughId;
      if (root.isConnected) onRead?.(unread);
    } catch {
      // Retry on the next refresh if the connection drops.
    } finally {
      markingRead = false;
    }
  }

  async function loadMessages() {
    if (polling || document.hidden || !root.isConnected) return;
    polling = true;
    try {
      const data = await App.api(`${messagesUrl}?after=${lastMessageId}`);
      if (!root.isConnected || document.hidden) return;

      const followLatest = !hasLoaded || nearBottom();
      if (!hasLoaded) {
        log.innerHTML = data.messages.length ? '' : '<p class="chat-empty">No messages yet.</p>';
        hasLoaded = true;
      }
      if (data.messages.length) {
        log.querySelector('.chat-empty')?.remove();
        log.insertAdjacentHTML('beforeend', data.messages.map(message => messageHtml(message, data.lastReadId)).join(''));
        lastMessageId = data.messages[data.messages.length - 1].id;
      }
      for (const receipt of log.querySelectorAll('.chat-receipt:not(.is-read)')) {
        if (Number(receipt.dataset.messageId) > data.lastReadId) continue;
        receipt.textContent = 'Read';
        receipt.classList.add('is-read');
      }
      updatePresence(data.peer);
      updateRating(data.rating);
      canSend = data.canSend;
      updateComposer();
      if (followLatest) log.scrollTop = log.scrollHeight;
      await markMessagesRead();
    } catch {
      if (!hasLoaded) log.innerHTML = '<p class="chat-empty">Could not load the chat. Retrying…</p>';
    } finally {
      polling = false;
    }
  }

  messageForm.addEventListener('submit', async event => {
    event.preventDefault();
    const body = messageInput.value.trim();
    if (!body || !canSend || sending) return;

    sending = true;
    updateComposer();
    try {
      await App.api(messagesUrl, { body });
      if (messageInput.value.trim() === body) messageInput.value = '';
      log.scrollTop = log.scrollHeight;
      await loadMessages();
    } catch (error) {
      toast(error.message, 'error');
      await loadMessages();
    } finally {
      sending = false;
      updateComposer();
    }
  });

  for (const button of starButtons) {
    button.addEventListener('click', () => {
      selectedStars = Number(button.dataset.rating);
      for (const star of starButtons) {
        const value = Number(star.dataset.rating);
        star.classList.toggle('is-picked', value <= selectedStars);
        star.setAttribute('aria-pressed', value === selectedStars);
      }
      saveRating.disabled = false;
    });
  }
  ratingForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selectedStars || saveRating.disabled) return;

    saveRating.disabled = true;
    for (const star of starButtons) star.disabled = true;
    const stars = selectedStars;
    try {
      await App.api('/api/reviews', { loanId, targetType: 'user', rating: stars, fromChat: true });
      savedStars = stars;
      updateRating({ stars });
    } catch (error) {
      toast(error.message, 'error');
      saveRating.disabled = false;
      for (const star of starButtons) star.disabled = false;
      await loadMessages();
    }
  });

  log.addEventListener('scroll', markMessagesRead);
  document.addEventListener('visibilitychange', loadMessages);
  const timer = setInterval(loadMessages, 4000);
  loadMessages();

  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', loadMessages);
    log.removeEventListener('scroll', markMessagesRead);
  };
}
