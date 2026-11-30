import { mountBookingChat } from '../chat.js';

// Contacts are people you have a booking with. Each booking keeps its own chat.
App.ready(async () => {
  const inbox = document.getElementById('chatInbox');
  const contactsList = document.getElementById('chatContacts');
  const status = document.getElementById('chatContactsStatus');
  const conversation = document.getElementById('chatConversation');
  const query = new URLSearchParams(location.search);
  const personId = Number(query.get('person'));
  const bookingId = Number(query.get('booking'));

  function contactUrl(person, booking) {
    return `chat.html?person=${person}${booking ? `&booking=${booking}` : ''}`;
  }

  function unreadFor(contact) {
    return contact.bookings.reduce((total, booking) => total + booking.unread, 0);
  }

  function renderContacts(contacts, chosen) {
    contactsList.innerHTML = [...contacts.values()].map(contact => {
      const unread = unreadFor(contact);
      return `
        <li>
          <a class="chat-contact" href="${contactUrl(contact.peer.id)}"
             ${contact === chosen ? 'aria-current="page"' : ''}>
            ${App.avatar(contact.peer, 'sm')}
            <span class="chat-contact-name">${App.esc(contact.peer.name)}</span>
            <span class="chip-count" data-unread-for="${contact.peer.id}" ${unread ? '' : 'hidden'}>${unread}</span>
          </a>
        </li>`;
    }).join('');
  }

  function renderConversation(contact) {
    const booking = contact.bookings.find(row => row.id === bookingId)
      || contact.bookings.find(row => row.unread > 0)
      || contact.bookings.find(row => row.canSend)
      || contact.bookings[0];

    inbox.classList.add('has-conversation');
    conversation.innerHTML = `
      <header class="chat-inbox-thread-header">
        <a href="chat.html" class="chat-back">← Contacts</a>
        <h2 tabindex="-1">${App.esc(contact.peer.name)}</h2>
        ${contact.bookings.length > 1 ? `
          <label class="chat-booking-choice">Booking
            <select class="form-control">
              ${contact.bookings.map(row => `
                <option value="${row.id}" ${row.id === booking.id ? 'selected' : ''}>
                  ${App.esc(row.itemName)} · ${row.ref} · ${App.esc(App.statusLabel(row.status))}
                </option>`).join('')}
            </select>
          </label>` : `
          <p class="muted">${App.esc(booking.itemName)} · ${booking.ref} · ${App.esc(App.statusLabel(booking.status))}</p>`}
      </header>
      <div class="chat-inbox-thread"></div>`;

    conversation.querySelector('select')?.addEventListener('change', event => {
      location.assign(contactUrl(contact.peer.id, event.target.value));
    });
    conversation.querySelector('h2').focus({ preventScroll: true });

    const badge = contactsList.querySelector(`[data-unread-for="${contact.peer.id}"]`);
    const thread = conversation.querySelector('.chat-inbox-thread');
    mountBookingChat(App, thread, booking.id, showToast, unread => {
      booking.unread = unread;
      const total = unreadFor(contact);
      badge.textContent = total;
      badge.hidden = total === 0;
    });
  }

  try {
    const { threads } = await App.api('/api/loans/chat-contacts');
    const contacts = new Map();
    for (const booking of threads) {
      if (!contacts.has(booking.peer.id)) {
        contacts.set(booking.peer.id, { peer: booking.peer, bookings: [] });
      }
      contacts.get(booking.peer.id).bookings.push(booking);
    }

    const chosen = contacts.get(personId);
    renderContacts(contacts, chosen);
    status.hidden = contacts.size > 0;
    if (!contacts.size) status.textContent = 'Your booking contacts will appear here.';
    if (chosen) renderConversation(chosen);
  } catch (error) {
    status.textContent = error.message;
  }
});
