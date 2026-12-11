/* ============================================================
   API tests: escrow money flow, auth, paging.
   Run: npm test   (uses a fresh temporary database)
   ============================================================ */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs   = require('node:fs');
const os   = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chh-test-'));
process.env.DATA_DIR   = path.join(tmp, 'data');
process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
// Always use a fresh local database and local photo folder, never the real Supabase project.
delete process.env.DATABASE_URL;
delete process.env.SUPABASE_URL;
delete process.env.NODE_ENV;

const app = require('../server');
const bcrypt = require('bcryptjs');
const { db, ready } = require('../server/db');
const { addCredit, takeCredit, getBalance } = require('../server/wallet');
const { adjustTrust } = require('../server/helpers');

// The database starts empty, so the tests create their own accounts.
const TEST_USERS = [
  { role: 'admin',   fullName: 'System Admin',  email: 'admin@admin.com',            password: 'Admin#Lab2026',  campusId: 'ADMIN001',   department: 'admin' },
  { role: 'student', fullName: 'Ahmad Ridhwan', email: 'ahmad@student.tarc.edu.my',  password: 'Borrow#Tools26', campusId: '21WMR12345', department: 'electrical' },
  { role: 'student', fullName: 'Sara Wong',     email: 'sara@student.tarc.edu.my',   password: 'Lend#Gadget26',  campusId: '22WMR54321', department: 'cs' },
  { role: 'student', fullName: 'Daniel Tan',    email: 'daniel@student.tarc.edu.my', password: 'Probe#Scope26',  campusId: '23WMR77777', department: 'mechanical' },
];
async function createTestUsers() {
  for (const u of TEST_USERS) {
    await db.insert(`INSERT INTO users (role, full_name, email, phone, campus_id, department, password_hash)
                     VALUES (?, ?, ?, '011-12345678', ?, ?, ?)`,
      u.role, u.fullName, u.email, u.campusId, u.department, bcrypt.hashSync(u.password, 4));
  }
  // Demo students start with RM 100 of Campus Credit.
  for (const student of await db.all("SELECT id FROM users WHERE role = 'student'")) {
    await addCredit(student.id, 10000);
  }
}

let server, base;
after(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  await db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** A signed-in client with its own cookie. */
async function signIn(email, password) {
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `login ${email}`);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return async (url, body, method) => {
    const r = await fetch(base + url, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, data: await r.json() };
  };
}

const localDate = offset => new Date(Date.now() + offset * 86400000).toLocaleDateString('en-CA');
// Smallest byte sequence that passes the server's JPEG signature check.
const PHOTO = 'data:image/jpeg;base64,' + Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0, 0x10, 0x4A, 0x46, 0x49, 0x46]).toString('base64');

let borrower, lender, admin, tool;
before(async () => {
  await ready;
  await createTestUsers();
  server = app.listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  borrower = await signIn('ahmad@student.tarc.edu.my', 'Borrow#Tools26');
  lender   = await signIn('sara@student.tarc.edu.my', 'Lend#Gadget26');
  admin    = await signIn('admin@admin.com', 'Admin#Lab2026');
  // The database starts empty, so the lender lists a few items first.
  const listing = name => ({
    name, category: 'computing', condition: 'good', description: 'Test listing created by the API tests.',
    specs: '', location: 'Block D, Library foyer', maxDays: 14, dailyRate: 4, deposit: 50,
  });
  for (const name of ['Arduino Uno Starter Kit', 'Raspberry Pi 4', 'ESP32 Dev Board']) {
    const res = await lender('/api/tools', listing(name));
    assert.equal(res.status, 201, `create ${name}`);
    if (!tool) tool = res.data.tool;
  }
});

async function book(days = 2) {
  const { status, data } = await borrower('/api/loans', {
    toolId: tool.id,
    startDate: localDate(1),
    endDate: localDate(1 + days),
    handoverTime: `${localDate(1)} 10:00`,
    handoverLocation: 'Library foyer',
    message: 'Needed for a lab assignment.',
  });
  assert.equal(status, 201, JSON.stringify(data));
  return data.loan;
}

test('full rental: escrow holds, PIN releases the fee, inspection refunds the deposit', async () => {
  const loan = await book(2);
  const chatUrl = `/api/loans/${loan.id}/messages`;
  const contactsUrl = '/api/loans/chat-contacts';
  const chatRating = { loanId: loan.id, targetType: 'user', rating: 3, fromChat: true };
  assert.equal((await borrower(chatUrl)).data.rating, null, 'unpaid bookings cannot be rated in chat');
  const borrowerThreads = (await borrower(contactsUrl)).data.threads;
  assert.equal(borrowerThreads.find(thread => thread.id === loan.id).peer.name, 'Sara Wong');
  assert.equal((await lender(contactsUrl)).data.threads.some(thread => thread.id === loan.id), false);
  assert.equal((await admin(contactsUrl)).status, 403);
  const hello = await borrower(chatUrl, { body: 'Hi Sara!' });
  const followUp = await borrower(chatUrl, { body: 'See you at the handover.' });
  assert.equal(hello.status, 201);
  assert.equal(followUp.status, 201);
  const lenderThread = (await lender(contactsUrl)).data.threads.find(thread => thread.id === loan.id);
  assert.equal(lenderThread.peer.name, 'Ahmad Ridhwan');
  assert.equal(lenderThread.unread, 2);
  const lenderChat = (await lender(chatUrl)).data;
  assert.equal(lenderChat.peer.online, true);
  assert.equal(lenderChat.messages.find(m => m.id === hello.data.id).createdAt.length, 19);
  assert.equal((await admin(chatUrl)).data.peer, null, 'admin view has no participant presence');
  assert.equal((await admin(`${chatUrl}/read`, { throughId: hello.data.id })).status, 403);
  assert.equal((await borrower(chatUrl)).data.lastReadId, 0, 'fetching messages does not mark them read');
  const firstRead = await lender(`${chatUrl}/read`, { throughId: hello.data.id });
  assert.equal(firstRead.status, 200);
  assert.equal(firstRead.data.unread, 1);
  const receiptOnly = (await borrower(`${chatUrl}?after=${followUp.data.id}`)).data;
  assert.deepEqual(receiptOnly.messages, []);
  assert.equal(receiptOnly.lastReadId, hello.data.id, 'only displayed messages were acknowledged');
  assert.equal((await lender(`${chatUrl}/read`, { throughId: followUp.data.id })).status, 200);
  assert.equal((await borrower(chatUrl)).data.lastReadId, followUp.data.id);

  const rental = tool.dailyRate * 2;

  const paid = await borrower(`/api/loans/${loan.id}/pay`, {});
  assert.equal(paid.status, 200, JSON.stringify(paid.data));
  let { data: { loan: l } } = await borrower(`/api/loans/${loan.id}`);
  assert.equal(l.status, 'pending');
  assert.equal(l.cost.escrow, rental + tool.deposit, 'rental + deposit held');

  assert.equal((await lender(`/api/loans/${loan.id}/accept`, {})).status, 200);
  ({ data: { loan: l } } = await borrower(`/api/loans/${loan.id}`));
  assert.match(l.pin, /^\d{4}$/, 'borrower sees the PIN');
  const { data: { loan: lenderView } } = await lender(`/api/loans/${loan.id}`);
  assert.equal(lenderView.pin, null, 'lender never sees the PIN');

  const wrong = l.pin === '0000' ? '1111' : '0000';
  assert.equal((await lender(`/api/loans/${loan.id}/verify-pin`, { pin: wrong })).status, 400);
  assert.equal((await lender(`/api/loans/${loan.id}/verify-pin`, { pin: l.pin })).status, 200);
  ({ data: { loan: l } } = await borrower(`/api/loans/${loan.id}`));
  assert.equal(l.status, 'active');
  assert.equal(l.cost.escrow, tool.deposit, 'only the deposit is still held');

  const before = (await borrower('/api/auth/me')).data.user.trustPoints;
  assert.equal((await borrower(`/api/loans/${loan.id}/return`, { photo: PHOTO })).status, 200);
  assert.equal((await borrower(chatUrl)).data.rating, null, 'a return awaiting inspection cannot be rated');
  assert.equal((await borrower('/api/reviews', chatRating)).status, 409);
  assert.equal((await lender(`/api/loans/${loan.id}/inspect`, {})).status, 200);
  ({ data: { loan: l } } = await borrower(`/api/loans/${loan.id}`));
  assert.equal(l.status, 'completed');
  assert.equal(l.cost.escrow, 0, 'escrow emptied');
  const refund = l.transactions?.find(t => t.type === 'refund');
  if (refund) assert.equal(refund.amount, tool.deposit);
  assert.equal((await borrower('/api/auth/me')).data.user.trustPoints, before + 2, '+2 Trust Points for an on-time return');

  const completedChat = (await borrower(chatUrl)).data;
  assert.equal(completedChat.canSend, false, 'completed booking keeps its chat history');
  assert.deepEqual(completedChat.rating, { stars: 0 });
  assert.equal((await borrower('/api/reviews', chatRating)).status, 200);
  assert.deepEqual((await borrower(chatUrl)).data.rating, { stars: 3 });
  assert.deepEqual((await lender(chatUrl)).data.rating, { stars: 0 }, 'each participant rates independently');
  assert.equal((await borrower('/api/reviews', chatRating)).status, 409, 'duplicate chat submission cannot overwrite a rating');
});

test('cancelling a paid booking refunds everything', async () => {
  const loan = await book(1);
  assert.equal((await borrower(`/api/loans/${loan.id}/pay`, {})).status, 200);
  assert.equal((await borrower(`/api/loans/${loan.id}/cancel`, { reason: 'Plans changed' })).status, 200);
  const { data: { loan: l } } = await borrower(`/api/loans/${loan.id}`);
  assert.equal(l.status, 'cancelled');
  assert.equal(l.cost.escrow, 0);
});

test('wallet top-up: only RM 10, 20, 50 or 100', async () => {
  const before = (await borrower('/api/wallet')).data.balance;
  const bad = await borrower('/api/wallet/topup', { amount: 30 });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'Choose a top-up amount.');
  const ok = await borrower('/api/wallet/topup', { amount: 50 });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.message, 'Top-up successful. RM 50.00 added to your wallet.');
  const wallet = (await borrower('/api/wallet')).data;
  assert.equal(wallet.balance, before + 5000);
  assert.equal(wallet.history[0].type, 'topup');
});

test('pay with enough balance: the total moves from the wallet into escrow', async () => {
  const loan = await book(1);
  const before = (await borrower('/api/wallet')).data.balance;
  const paid = await borrower(`/api/loans/${loan.id}/pay`, {});
  assert.equal(paid.status, 200);
  assert.equal(paid.data.message, `Payment successful. RM ${(loan.cost.total / 100).toFixed(2)} is held safely in escrow until the handover.`);
  assert.equal((await borrower('/api/wallet')).data.balance, before - loan.cost.total);
  assert.equal(paid.data.loan.status, 'pending');
  assert.equal((await borrower(`/api/loans/${loan.id}/cancel`, {})).status, 200);
});

test('pay with too little balance: refused and the booking stays unpaid', async () => {
  const loan = await book(1);
  const student = await db.get("SELECT id FROM users WHERE email = 'ahmad@student.tarc.edu.my'");
  const spare = (await getBalance(student.id)) - 1000;
  await takeCredit(student.id, spare);   // leave only RM 10 in the wallet
  const res = await borrower(`/api/loans/${loan.id}/pay`, {});
  assert.equal(res.status, 402);
  assert.equal(res.data.error, `Insufficient balance. You need RM ${((loan.cost.total - 1000) / 100).toFixed(2)} more. Top up your wallet.`);
  const { data: { loan: l } } = await borrower(`/api/loans/${loan.id}`);
  assert.equal(l.status, 'awaiting_payment');
  assert.equal(l.cost.escrow, 0);
  assert.equal(await getBalance(student.id), 1000, 'nothing was taken');
  await addCredit(student.id, spare);    // put the balance back for the other tests
  assert.equal((await borrower(`/api/loans/${loan.id}/cancel`, {})).status, 200);
});

test('refund after decline: the full amount goes back to the wallet', async () => {
  const loan = await book(1);
  const before = (await borrower('/api/wallet')).data.balance;
  assert.equal((await borrower(`/api/loans/${loan.id}/pay`, {})).status, 200);
  assert.equal((await lender(`/api/loans/${loan.id}/decline`, { note: 'Not free that day' })).status, 200);
  const { data: { loan: l } } = await borrower(`/api/loans/${loan.id}`);
  assert.equal(l.status, 'declined');
  assert.equal(l.cost.escrow, 0);
  assert.equal((await borrower('/api/wallet')).data.balance, before, 'balance is back to where it was');
});

test('paying twice at the same moment (two tabs) charges only once', async () => {
  const loan = await book(1);
  const pay = () => borrower(`/api/loans/${loan.id}/pay`, {});
  const statuses = (await Promise.all([pay(), pay()])).map(r => r.status).sort();
  assert.deepEqual(statuses, [200, 409]);
  const { data: { loan: l } } = await borrower(`/api/loans/${loan.id}`);
  assert.equal(l.transactions.filter(t => t.type === 'payment').length, 1);
  assert.equal(l.cost.escrow, l.cost.total);
  assert.equal((await borrower(`/api/loans/${loan.id}/cancel`, {})).status, 200);
});

test('paying and cancelling at the same moment never strands money in escrow', async () => {
  const loan = await book(1);
  await Promise.all([
    borrower(`/api/loans/${loan.id}/pay`, {}),
    borrower(`/api/loans/${loan.id}/cancel`, {}),
  ]);
  let { data: { loan: l } } = await borrower(`/api/loans/${loan.id}`);
  if (l.status === 'pending') {            // payment won the race: cancelling now refunds it
    assert.equal(l.cost.escrow, l.cost.total);
    assert.equal((await borrower(`/api/loans/${loan.id}/cancel`, {})).status, 200);
    ({ data: { loan: l } } = await borrower(`/api/loans/${loan.id}`));
  }
  assert.equal(l.status, 'cancelled');
  assert.equal(l.cost.escrow, 0);
});

test('the server refuses payment after the 30-minute window, even before the expiry job runs', async () => {
  const loan = await book(1);
  await db.run("UPDATE loans SET created_at = to_char((now() - interval '31 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') WHERE id = ?", loan.id);
  const res = await borrower(`/api/loans/${loan.id}/pay`, {});
  assert.equal(res.status, 409);
  const { data: { loan: l } } = await borrower(`/api/loans/${loan.id}`);
  assert.equal(l.status, 'cancelled');
  assert.equal(l.cost.escrow, 0);
});

test('profile photo: upload, replace and remove', async () => {
  const fileOf = url => path.join(process.env.UPLOAD_DIR, url.replace('/uploads/', ''));
  // Old files are deleted in the background, so give it a moment.
  const waitGone = async file => { for (let i = 0; i < 20 && fs.existsSync(file); i++) await new Promise(r => setTimeout(r, 10)); };

  // Upload
  let res = await borrower('/api/me/avatar', { image: PHOTO });
  assert.equal(res.status, 200);
  const first = res.data.user.avatar;
  assert.match(first, /^\/uploads\/avatars\//);
  assert.ok(fs.existsSync(fileOf(first)), 'photo saved on disk');

  // Replace: the new file is saved and the old one deleted
  res = await borrower('/api/me/avatar', { image: PHOTO });
  const second = res.data.user.avatar;
  assert.notEqual(second, first);
  await waitGone(fileOf(first));
  assert.ok(!fs.existsSync(fileOf(first)), 'old photo deleted');

  // A file that is not really an image is rejected
  res = await borrower('/api/me/avatar', { image: 'data:image/jpeg;base64,' + Buffer.from('not a photo').toString('base64') });
  assert.equal(res.status, 400);

  // Remove
  res = await borrower('/api/me/avatar', {}, 'DELETE');
  assert.equal(res.status, 200);
  assert.equal(res.data.user.avatar, null);
  await waitGone(fileOf(second));
  assert.ok(!fs.existsSync(fileOf(second)), 'photo file deleted');
  assert.equal((await borrower('/api/auth/me')).data.user.avatar, null);
});

test('tool list supports paging', async () => {
  const all = (await borrower('/api/tools')).data;
  assert.ok(all.total >= 3);
  const page1 = (await borrower('/api/tools?limit=2')).data;
  const page2 = (await borrower('/api/tools?limit=2&offset=2')).data;
  assert.equal(page1.tools.length, 2);
  assert.equal(page1.total, all.total);
  assert.notDeepEqual(page1.tools.map(t => t.id), page2.tools.map(t => t.id));
});

test('role checks: students cannot use admin APIs or pages', async () => {
  assert.equal((await borrower('/api/admin/users')).status, 403);
  assert.equal((await admin('/api/admin/users')).status, 200);
  const res = await fetch(base + '/reports.html', { redirect: 'manual' });
  assert.equal(res.status, 302);
});

test('forgot password: email, ID and phone must all match, and guessing is locked out', async () => {
  const reset = body => fetch(base + '/api/auth/reset', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(async r => ({ status: r.status, data: await r.json() }));
  const daniel = await signIn('daniel@student.tarc.edu.my', 'Probe#Scope26');

  // One wrong detail → the same generic answer, nothing changes.
  const wrong = await reset({ email: 'daniel@student.tarc.edu.my', campusId: '23WMR00000', phone: '011-12345678', password: 'Fresh#Start2026' });
  assert.equal(wrong.status, 400);
  assert.match(wrong.data.error, /do not match/);

  // All three match (typed in a different format) → new password set, old sessions end.
  const ok = await reset({ email: 'Daniel@Student.tarc.edu.my', campusId: '23wmr77777', phone: '01112345678', password: 'Fresh#Start2026' });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.equal((await daniel('/api/me/profile')).status, 401);
  const again = await signIn('daniel@student.tarc.edu.my', 'Fresh#Start2026');
  assert.equal((await again('/api/me/password', { currentPassword: 'Fresh#Start2026', newPassword: 'Probe#Scope26' })).status, 200);

  // Repeated guesses lock the email, whether or not an account exists.
  const guess = { email: 'nobody@student.tarc.edu.my', campusId: '21ABC12345', phone: '0123456789', password: 'Fresh#Start2026' };
  for (let i = 0; i < 4; i++) assert.equal((await reset(guess)).status, 400);
  assert.equal((await reset(guess)).status, 423);
});

test('the site address opens sign-in, or the dashboard when signed in', async () => {
  const visitor = await fetch(base + '/', { redirect: 'manual' });
  assert.equal(visitor.status, 302);
  assert.equal(visitor.headers.get('location'), '/login.html');

  const login = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'ahmad@student.tarc.edu.my', password: 'Borrow#Tools26' }),
  });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const member = await fetch(base + '/', { redirect: 'manual', headers: { Cookie: cookie } });
  assert.equal(member.headers.get('location'), '/dashboard.html');
});

test('registration and profile updates enforce the field formats on the server', async () => {
  const register = async body => {
    const res = await fetch(base + '/api/auth/register', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  const valid = {
    role: 'student', fullName: 'Nur Aina binti Hassan', email: 'aina@student.tarc.edu.my', phone: '03-12345678',
    campusId: '24wmr54321', department: 'cs', password: 'Solder#Iron2026',
  };

  const badFields = await register({ ...valid, fullName: 'Aina99', email: 'aina@gmail.com', campusId: 'ABCD', phone: '12345', department: 'medicine' });
  assert.equal(badFields.status, 400);
  assert.deepEqual(Object.keys(badFields.data.fields).sort(), ['campusId', 'department', 'email', 'fullName', 'phone']);

  assert.equal((await register(valid)).status, 201, 'a correctly formatted student registers');
  const stored = (await (await signIn('aina@student.tarc.edu.my', 'Solder#Iron2026'))('/api/me/profile')).data.user;
  assert.equal(stored.campusId, '24WMR54321', 'IDs are stored in capitals');

  const adminGmail = await register({ ...valid, role: 'admin', email: 'boss@gmail.com', campusId: 'T1234567', secretCode: 'CHH-ADMIN-2026' });
  assert.equal(adminGmail.status, 400);
  assert.ok(adminGmail.data.fields.email, 'admins need a staff email');

  const profile = await borrower('/api/me/profile', { fullName: 'Ahmad Ridhwan', phone: '011-1234567', department: 'electrical' }, 'PUT');
  assert.equal(profile.status, 400);
  assert.deepEqual(Object.keys(profile.data.fields), ['phone']);
});

test('contact admin: a student asks a question and the admin replies once', async () => {
  const empty = await borrower('/api/support', { subject: '', message: '' });
  assert.equal(empty.status, 400);
  assert.ok(empty.data.fields.subject && empty.data.fields.message);

  const sent = await borrower('/api/support', { subject: 'Extending a booking', message: 'Can I keep the multimeter one more day?' });
  assert.equal(sent.status, 201);
  assert.equal((await admin('/api/support', { subject: 'x', message: 'y' })).status, 403, 'admins do not open tickets');

  const mine = await borrower('/api/support');
  assert.equal(mine.data.tickets[0].status, 'open');
  assert.ok(!(await lender('/api/support')).data.tickets.some(t => t.id === sent.data.id), 'students only see their own');

  const all = await admin('/api/support');
  const ticket = all.data.tickets.find(t => t.id === sent.data.id);
  assert.equal(ticket.user.name, 'Ahmad Ridhwan');

  assert.equal((await borrower(`/api/support/${ticket.id}/reply`, { reply: 'hi' })).status, 403);
  assert.equal((await admin(`/api/support/${ticket.id}/reply`, { reply: '' })).status, 400);
  assert.equal((await admin(`/api/support/${ticket.id}/reply`, { reply: 'Yes, ask the lender to extend it.' })).status, 200);
  assert.equal((await admin(`/api/support/${ticket.id}/reply`, { reply: 'again' })).status, 409);

  const answered = (await borrower('/api/support')).data.tickets[0];
  assert.equal(answered.status, 'resolved');
  assert.equal(answered.reply, 'Yes, ask the lender to extend it.');
});

test('contact admin from the sign-in page: no account needed, linked when the email matches', async () => {
  const send = body => fetch(base + '/api/support/guest', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(async r => ({ status: r.status, data: await r.json() }));

  const bad = await send({ name: '', email: 'nope', subject: '', message: '' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.data.fields).sort(), ['email', 'message', 'name', 'subject']);

  const stranger = await send({ name: 'Visitor', email: 'visitor@example.com', subject: 'Who can join?', message: 'Is this open to staff?' });
  const member   = await send({ name: 'Sara', email: 'SARA@student.tarc.edu.my', subject: 'Locked out', message: 'I cannot sign in.' });
  assert.equal(stranger.status, 201);
  assert.equal(member.status, 201);
  assert.equal(stranger.data.message.replace('visitor@example.com', ''), member.data.message.replace('sara@student.tarc.edu.my', ''),
    'same answer whether or not the email has an account');

  const all = (await admin('/api/support')).data.tickets;
  const s1 = all.find(t => t.subject === 'Who can join?');
  const s2 = all.find(t => t.subject === 'Locked out');
  assert.ok(s1.fromSignIn && s1.user.id === null && s1.user.email === 'visitor@example.com');
  assert.ok(s2.fromSignIn && s2.user.id);
  assert.ok((await lender('/api/support')).data.tickets.some(t => t.subject === 'Locked out'), 'shows on the matching account');

  for (let i = 0; i < 5; i++) await send({ name: 'Spam', email: 'spam@example.com', subject: 'x', message: 'y' });
  assert.equal((await send({ name: 'Spam', email: 'spam@example.com', subject: 'x', message: 'y' })).status, 429);
});

/** A paid booking by `who` for `toolId`, starting tomorrow. */
async function paidBooking(who, toolId, days = 2) {
  const created = await who('/api/loans', {
    toolId, startDate: localDate(1), endDate: localDate(1 + days),
    handoverTime: `${localDate(1)} 10:00`, handoverLocation: 'Library foyer', message: 'Needed for a lab assignment.',
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal((await who(`/api/loans/${created.data.loan.id}/pay`, {})).status, 200);
  return created.data.loan;
}

test('a nonsense id or limit in the URL gives a normal answer, not a server error', async () => {
  assert.equal((await borrower('/api/loans/abc')).status, 404);
  assert.equal((await borrower('/api/tools/abc')).status, 404);
  assert.equal((await borrower('/api/users/abc')).status, 404);
  assert.equal((await borrower('/api/me/notifications?limit=-5')).status, 200);
});

test('removing a listing declines its paid bookings and refunds the borrower', async () => {
  const daniel = await signIn('daniel@student.tarc.edu.my', 'Probe#Scope26');
  const { data: { tools } } = await lender('/api/tools?scope=mine');
  const item = tools.find(t => t.name === 'Raspberry Pi 4');
  const before = (await daniel('/api/wallet')).data.balance;
  const loan = await paidBooking(daniel, item.id);
  assert.ok((await daniel('/api/wallet')).data.balance < before, 'payment taken');

  assert.equal((await lender(`/api/tools/${item.id}`, { reasonCode: 'broken' }, 'DELETE')).status, 200);
  const { data: { loan: l } } = await daniel(`/api/loans/${loan.id}`);
  assert.equal(l.status, 'declined');
  assert.equal(l.cost.escrow, 0);
  assert.equal((await daniel('/api/wallet')).data.balance, before, 'full refund to the wallet');
});

test('dispute: the admin deducts from the deposit, refunds the rest and applies the penalty', async () => {
  const daniel = await signIn('daniel@student.tarc.edu.my', 'Probe#Scope26');
  const { data: { tools } } = await lender('/api/tools?scope=mine');
  const item = tools.find(t => t.name === 'ESP32 Dev Board');
  const loan = await paidBooking(daniel, item.id);
  assert.equal((await lender(`/api/loans/${loan.id}/accept`, {})).status, 200);
  const { data: { loan: { pin } } } = await daniel(`/api/loans/${loan.id}`);
  assert.equal((await lender(`/api/loans/${loan.id}/verify-pin`, { pin })).status, 200);
  assert.equal((await daniel(`/api/loans/${loan.id}/return`, { photo: PHOTO })).status, 200);

  const filed = await lender('/api/disputes', {
    loanId: loan.id, type: 'damage', claimAmount: 20, evidence: [PHOTO],
    description: 'The screen was cracked when the board came back.',
  });
  assert.equal(filed.status, 201, JSON.stringify(filed.data));

  const walletBefore = (await daniel('/api/wallet')).data.balance;
  const trustBefore = (await daniel('/api/auth/me')).data.user.trustPoints;
  const tooMuch = await admin(`/api/disputes/${filed.data.id}/resolve`, { deduction: 999, note: 'Photos show damage.' });
  assert.equal(tooMuch.status, 400, 'cannot deduct more than the held deposit');
  const resolved = await admin(`/api/disputes/${filed.data.id}/resolve`, { deduction: 20, violation: true, note: 'Photos show damage.' });
  assert.equal(resolved.status, 200, JSON.stringify(resolved.data));
  assert.equal((await admin(`/api/disputes/${filed.data.id}/dismiss`, { note: 'Second try.' })).status, 409, 'decided only once');

  const { data: { loan: l } } = await daniel(`/api/loans/${loan.id}`);
  assert.equal(l.status, 'completed');
  assert.equal(l.cost.escrow, 0);
  assert.equal((await daniel('/api/wallet')).data.balance, walletBefore + item.deposit - 2000, 'deposit minus RM 20 refunded');
  assert.equal((await daniel('/api/auth/me')).data.user.trustPoints, trustBefore - 20, 'damage penalty applied');
});


test('listing prices: a blank price is an error, a typed RM 0 is allowed, at most 2 decimal places', async () => {
  const listing = (dailyRate, deposit) => lender('/api/tools', {
    name: 'Price check kit', category: 'others', condition: 'good', description: 'Checking how prices are read.',
    specs: '', location: 'Library foyer', maxDays: 7, dailyRate, deposit,
  });
  const blank = await listing('', '');
  assert.equal(blank.status, 400, 'an empty price box must not become RM 0');
  assert.ok(blank.data.fields.dailyRate && blank.data.fields.deposit);
  assert.equal((await listing('5.555', '10')).status, 400, 'more than 2 decimal places');
  assert.equal((await listing('-1', '10')).status, 400, 'negative');
  assert.equal((await listing('200.01', '10')).status, 400, 'over the maximum daily rate');

  const free = await listing('0', '0');
  assert.equal(free.status, 201, 'lending for free is allowed when typed on purpose');
  const priced = await listing('5.50', '20');
  assert.equal(priced.data.tool.dailyRate, 550, 'RM 5.50 is stored as 550 sen');
  for (const t of [free, priced]) await lender(`/api/tools/${t.data.tool.id}`, { reasonCode: 'other' }, 'DELETE');
});

test('two sign-ups with the same email at the same moment: one succeeds, the other gets a clear 409', async () => {
  const body = {
    role: 'student', fullName: 'Lim Wei Jie', email: 'weijie@student.tarc.edu.my', phone: '012-3456789',
    campusId: '24WMR99999', department: 'cs', password: 'Gadget#Lab2026',
  };
  const send = () => fetch(base + '/api/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }).then(r => r.status);
  const statuses = (await Promise.all([send(), send()])).sort();
  assert.deepEqual(statuses, [201, 409], 'never a 500 server error');
});

test('wrong handover PINs sent at the same moment all count towards the 5-try limit', async () => {
  const loan = await book(1);
  await borrower(`/api/loans/${loan.id}/pay`, {});
  await lender(`/api/loans/${loan.id}/accept`, {});
  const realPin = (await borrower(`/api/loans/${loan.id}`)).data.loan.pin;
  const wrong = ['0000', '1111', '2222', '3333', '4444', '5555', '6666', '7777'].filter(p => p !== realPin).slice(0, 7);

  const results = await Promise.all(wrong.map(pin => lender(`/api/loans/${loan.id}/verify-pin`, { pin })));
  const checked = results.filter(r => /Wrong PIN/.test(r.data.error)).length;
  assert.equal(checked, 5, 'only 5 guesses are checked, the rest are refused while locked');
  assert.equal((await lender(`/api/loans/${loan.id}/verify-pin`, { pin: realPin })).status, 423, 'even the right PIN waits for the lock');
  await borrower(`/api/loans/${loan.id}/cancel`, { reason: 'Test cleanup' });
});
test('Trust Point threshold flags a student, blocks new borrowing and unpaid payment, and admin review restores eligibility', async () => {
  const student = await db.get(
    'SELECT id FROM users WHERE email = ?',
    'ahmad@student.tarc.edu.my'
  );

  // This test lists its own three items, so earlier tests that remove listings cannot affect it.
  const tools = [];
  for (const name of ['Logic Analyser', 'Soldering Station', 'Bench Power Supply']) {
    const res = await lender('/api/tools', {
      name, category: 'electrical', condition: 'good', description: 'Listed by the Trust Point test.',
      specs: '', location: 'Block D, Library foyer', maxDays: 14, dailyRate: 4, deposit: 50,
    });
    assert.equal(res.status, 201, `create ${name}`);
    tools.push(res.data.tool);
  }

  // Helper to create a booking using a selected hardware item.
  const makeBooking = async toolId => {
    const { status, data } = await borrower('/api/loans', {
      toolId,
      startDate: localDate(1),
      endDate: localDate(2),
      handoverTime: `${localDate(1)} 10:00`,
      handoverLocation: 'Library foyer',
      message: 'Needed for a lab assignment.',
    });

    assert.equal(status, 201, JSON.stringify(data));
    return data.loan;
  };

  // Create and pay for an existing booking.
  const paidLoan = await makeBooking(tools[0].id);

  const paid = await borrower(`/api/loans/${paidLoan.id}/pay`, {});
  assert.equal(paid.status, 200, JSON.stringify(paid.data));

  // Create another booking which remains unpaid.
  const unpaidLoan = await makeBooking(tools[1].id);

  // Exactly 50 points should not trigger the flag.
  await db.run(
    'UPDATE users SET trust_points = 50, flagged = 0 WHERE id = ?',
    student.id
  );

  const atThreshold = await borrower('/api/loans/eligibility');
  assert.equal(atThreshold.data.blocked, null);

  // Drop the student's Trust Points from 50 to 49.
  await adjustTrust(
    student.id,
    -1,
    'Test: dropped below Trust Point threshold'
  );

  // Verify automatic flagging.
  const flaggedUser = await db.get(
    'SELECT trust_points, flagged FROM users WHERE id = ?',
    student.id
  );

  assert.equal(flaggedUser.trust_points, 49);
  assert.ok(flaggedUser.flagged);

  // Verify borrowing eligibility is blocked.
  const eligibility = await borrower('/api/loans/eligibility');

  assert.match(
    eligibility.data.blocked,
    /temporarily restricted/i
  );

  // A flagged student cannot create another borrowing request.
  const blockedBooking = await borrower('/api/loans', {
    toolId: tools[2].id,
    startDate: localDate(1),
    endDate: localDate(2),
    handoverTime: `${localDate(1)} 10:00`,
    handoverLocation: 'Library foyer',
    message: 'Needed for a lab assignment.',
  });

  assert.equal(blockedBooking.status, 409);
  assert.match(blockedBooking.data.error, /temporarily restricted/i);

  // A flagged student cannot pay for an existing unpaid booking.
  const walletBefore = await getBalance(student.id);

  const blockedPayment = await borrower(
    `/api/loans/${unpaidLoan.id}/pay`,
    {}
  );

  assert.equal(blockedPayment.status, 409);
  assert.match(blockedPayment.data.error, /temporarily restricted/i);
  assert.equal(await getBalance(student.id), walletBefore);

  const stillUnpaid = await borrower(`/api/loans/${unpaidLoan.id}`);

  assert.equal(stillUnpaid.data.loan.status, 'awaiting_payment');
  assert.equal(stillUnpaid.data.loan.cost.escrow, 0);

  // A previously paid booking can still be accepted.
  const accepted = await lender(`/api/loans/${paidLoan.id}/accept`, {});

  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));

  // Administrator reviews and clears the flag.
  const reviewed = await admin(
    `/api/admin/users/${student.id}/flag-review`,
    {
      action: 'clear',
      note: 'Reviewed the account and cleared the restriction.',
    }
  );

  assert.equal(reviewed.status, 200, JSON.stringify(reviewed.data));

  // Borrowing eligibility is restored.
  const restoredEligibility = await borrower('/api/loans/eligibility');

  assert.equal(restoredEligibility.data.blocked, null);

  // The student can create a new booking again.
  const restoredLoan = await makeBooking(tools[2].id);

  assert.ok(restoredLoan.id);

  // Clean up test bookings.
  await borrower(`/api/loans/${unpaidLoan.id}/cancel`, {
    reason: 'Test cleanup',
  });

  await borrower(`/api/loans/${paidLoan.id}/cancel`, {
    reason: 'Test cleanup',
  });

  await borrower(`/api/loans/${restoredLoan.id}/cancel`, {
    reason: 'Test cleanup',
  });
});
