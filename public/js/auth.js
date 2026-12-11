/* ============================================================
   Campus Hardware Lending System – Auth Shared JS
   Talks to the Express API in server.js (cookies are HttpOnly,
   so the browser never stores passwords or session tokens).
   ============================================================ */

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/* ── API helper ───────────────────────────────────── */
async function apiRequest(url, data, method) {
  const verb = method || (data ? 'POST' : 'GET');
  let res;
  try {
    res = await fetch(url, {
      method: verb,
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: verb === 'GET' ? undefined : JSON.stringify(data || {}),
    });
  } catch {
    throw new Error('Cannot reach the server. Make sure it is running with "npm run dev".');
  }
  let body = {};
  try { body = await res.json(); } catch { /* empty or non-JSON response */ }
  return { ok: res.ok, status: res.status, data: body };
}

/* ── Session change broadcast ─────────────────────── */
// All tabs share one sign-in cookie. When someone signs in or out in one tab,
// tell the other open tabs so they reload as the new account instead of
// mixing the old page with the new account's data.
const SESSION_EVENT_KEY = 'chh_session_changed';
function announceSessionChange() {
  try { localStorage.setItem(SESSION_EVENT_KEY, String(Date.now())); } catch { /* storage unavailable */ }
}

/* ── Shared Utilities ─────────────────────────────── */
function showToast(message, type = 'default') {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.className = 'toast show ' + (type !== 'default' ? type : '');
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => { toast.className = 'toast'; }, 3200);
}

function togglePassword(inputId, btn) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn.textContent = show ? 'Hide' : 'Show';
  btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
}

function setError(fieldId, msg) {
  const input = document.getElementById(fieldId);
  const err   = document.getElementById(fieldId + 'Err');
  if (input) { input.classList.add('invalid'); input.classList.remove('valid'); input.setAttribute('aria-invalid', 'true'); }
  if (err)   err.textContent = msg;
}

function clearError(fieldId, markValid = true) {
  const input = document.getElementById(fieldId);
  const err   = document.getElementById(fieldId + 'Err');
  if (input) {
    input.classList.remove('invalid');
    input.classList.toggle('valid', markValid);
    input.removeAttribute('aria-invalid');
  }
  if (err) err.textContent = '';
}

function setLoading(btn, loading) {
  if (!btn) return;
  btn.classList.toggle('loading', loading);
  btn.disabled = loading;
}

function showAlert(id, message, type = 'error') {
  const box = document.getElementById(id);
  if (!box) return;
  if (!message) { box.hidden = true; return; }
  box.className = 'form-alert ' + type;
  box.textContent = message;
  box.hidden = false;
}

/* ── Password feedback (unmet rules shown in red under the box) ─── */
/** Every unmet password rule, one per line, or '' when the password is fine. */
function passwordErrors(password, context) {
  return PasswordRules.validate(password, context).errors.join('\n');
}

/**
 * Rules only appear after the form is submitted. Once they are showing, keep them
 * up to date while the user fixes the password, and clear them when all are met.
 * @param {HTMLInputElement} input
 * @param {Function} getContext - returns { email, fullName } for personal-info checks
 */
function bindPasswordFeedback(input, getContext) {
  if (!input) return () => {};
  const update = () => {
    if (!input.classList.contains('invalid') || !input.value) return;
    const errors = passwordErrors(input.value, getContext());
    if (errors) setError(input.id, errors); else clearError(input.id);
  };
  input.addEventListener('input', update);
  return update;
}

/* ── Caps Lock warning ────────────────────────────── */
function bindCapsLockWarnings() {
  document.querySelectorAll('.caps-warning').forEach(warning => {
    const input = document.getElementById(warning.dataset.for);
    if (!input) return;
    const check = e => { if (e.getModifierState) warning.hidden = !e.getModifierState('CapsLock'); };
    input.addEventListener('keydown', check);
    input.addEventListener('keyup', check);
    input.addEventListener('blur', () => { warning.hidden = true; });
  });
}

/* ── LOGIN FORM ───────────────────────────────────── */
function validateLoginEmail(email) {
  if (!email) return 'Please enter your email address.';
  if (!EMAIL_REGEX.test(email)) return 'Please enter a valid email address.';
  return '';
}

async function handleLogin(e) {
  e.preventDefault();
  showAlert('loginAlert', '');

  const emailInput = document.getElementById('userEmail');
  const pwInput    = document.getElementById('password');
  const email      = emailInput.value.trim();
  const password   = pwInput.value;
  let valid = true;

  const emailError = validateLoginEmail(email);
  if (emailError) { setError('userEmail', emailError); valid = false; }
  else clearError('userEmail', false);

  if (!password) { setError('password', 'Please enter your password.'); valid = false; }
  else clearError('password', false);

  if (!valid) {
    (emailError ? emailInput : pwInput).focus();
    return;
  }

  const btn = document.getElementById('loginBtn');
  setLoading(btn, true);
  try {
    const remember = document.getElementById('rememberMe').checked;
    const { ok, status, data } = await apiRequest('/api/auth/login', { email, password, remember });

    if (ok) {
      announceSessionChange();
      showToast('Signed in. Opening your dashboard…', 'success');
      window.location.href = 'dashboard.html';
      return;
    }

    pwInput.value = '';
    pwInput.focus();
    if (status === 423) {
      showAlert('loginAlert', data.error, 'warning');
    } else {
      showAlert('loginAlert', data.error || 'Unable to sign in. Please try again.', 'error');
      pwInput.classList.add('invalid');
    }
  } catch (error) {
    showAlert('loginAlert', error.message, 'error');
  } finally {
    setLoading(btn, false);
  }
}

/* ── FORGOT PASSWORD ──────────────────────────────── */
// The user proves who they are with the email, ID and phone number from registration.
const RESET_FIELDS = ['resetEmail', 'resetCampusId', 'resetPhone', 'resetPassword', 'resetConfirm'];

function showForgotModal() {
  const loginEmail = document.getElementById('userEmail').value.trim();
  if (loginEmail) document.getElementById('resetEmail').value = loginEmail;
  document.getElementById('forgotModal').classList.add('open');
  setTimeout(() => document.getElementById(loginEmail ? 'resetCampusId' : 'resetEmail').focus(), 50);
}

function hideForgotModal() {
  document.getElementById('forgotModal').classList.remove('open');
  RESET_FIELDS.forEach(id => { document.getElementById(id).value = ''; clearError(id, false); });
  showAlert('resetAlert', '');
}

function closeForgotModal(e) {
  if (e.target === e.currentTarget) hideForgotModal();
}

async function submitPasswordReset(e) {
  e.preventDefault();
  showAlert('resetAlert', '');
  const value = id => document.getElementById(id).value.trim();
  const email = value('resetEmail');
  const password = document.getElementById('resetPassword').value;
  const confirm  = document.getElementById('resetConfirm').value;

  let confirmError = '';
  if (!confirm) confirmError = 'Please confirm your new password.';
  else if (confirm !== password) confirmError = 'Passwords do not match.';

  // Check the form in the browser first; the server checks everything again.
  const errors = {
    resetEmail:    validateLoginEmail(email),
    resetCampusId: value('resetCampusId') ? '' : 'Enter your Student or Staff ID.',
    resetPhone:    value('resetPhone') ? '' : 'Enter the phone number on your account.',
    resetPassword: password ? passwordErrors(password, { email }) : 'Please create a new password.',
    resetConfirm:  confirmError,
  };
  Object.entries(errors).forEach(([id, msg]) => (msg ? setError(id, msg) : clearError(id, false)));
  const firstError = RESET_FIELDS.find(id => errors[id]);
  if (firstError) { document.getElementById(firstError).focus(); return; }

  const btn = document.getElementById('resetSubmitBtn');
  setLoading(btn, true);
  try {
    const { ok, status, data } = await apiRequest('/api/auth/reset', {
      email, campusId: value('resetCampusId'), phone: value('resetPhone'), password,
    });
    if (!ok) {
      const fieldIds = { email: 'resetEmail', campusId: 'resetCampusId', phone: 'resetPhone', password: 'resetPassword' };
      if (data.fields) Object.entries(data.fields).forEach(([name, msg]) => setError(fieldIds[name], msg));
      else showAlert('resetAlert', data.error || 'Unable to reset the password.', status === 423 ? 'warning' : 'error');
      return;
    }
    hideForgotModal();
    document.getElementById('userEmail').value = email;
    document.getElementById('password').focus();
    showAlert('loginAlert', data.message, 'success');
  } catch (err) {
    showAlert('resetAlert', err.message, 'error');
  } finally {
    setLoading(btn, false);
  }
}

/* ── CONTACT ADMIN (from the sign-in page) ────────── */
const CONTACT_FIELDS = ['contactName', 'contactEmail', 'contactSubject', 'contactMessage'];

function showContactModal() {
  const loginEmail = document.getElementById('userEmail').value.trim();
  if (loginEmail && !document.getElementById('contactEmail').value) document.getElementById('contactEmail').value = loginEmail;
  document.getElementById('contactModal').classList.add('open');
  setTimeout(() => document.getElementById('contactName').focus(), 50);
}

function hideContactModal() {
  document.getElementById('contactModal').classList.remove('open');
  CONTACT_FIELDS.forEach(id => { document.getElementById(id).value = ''; clearError(id, false); });
  showAlert('contactAlert', '');
}

async function submitContact(e) {
  e.preventDefault();
  showAlert('contactAlert', '');
  const value = id => document.getElementById(id).value.trim();
  const errors = {
    contactName:    value('contactName') ? '' : 'Enter your name.',
    contactEmail:   EMAIL_REGEX.test(value('contactEmail')) ? '' : 'Enter a valid email address so the admin can reply.',
    contactSubject: value('contactSubject') ? '' : 'Enter a subject.',
    contactMessage: value('contactMessage') ? '' : 'Enter your question.',
  };
  Object.entries(errors).forEach(([id, msg]) => (msg ? setError(id, msg) : clearError(id, false)));
  const firstError = CONTACT_FIELDS.find(id => errors[id]);
  if (firstError) { document.getElementById(firstError).focus(); return; }

  const btn = document.getElementById('contactSubmitBtn');
  setLoading(btn, true);
  try {
    const { ok, data } = await apiRequest('/api/support/guest', {
      name: value('contactName'), email: value('contactEmail'), subject: value('contactSubject'), message: value('contactMessage'),
    });
    if (!ok) {
      const fieldIds = { name: 'contactName', email: 'contactEmail', subject: 'contactSubject', message: 'contactMessage' };
      if (data.fields) Object.entries(data.fields).forEach(([name, msg]) => setError(fieldIds[name], msg));
      else showAlert('contactAlert', data.error || 'Unable to send your message.', 'error');
      return;
    }
    hideContactModal();
    showAlert('loginAlert', data.message, 'success');
  } catch (err) {
    showAlert('contactAlert', err.message, 'error');
  } finally {
    setLoading(btn, false);
  }
}

/* ── Page setup ───────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  bindCapsLockWarnings();

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.getElementById('forgotModal')?.classList.contains('open')) hideForgotModal();
    if (e.key === 'Escape' && document.getElementById('contactModal')?.classList.contains('open')) hideContactModal();
  });

  const emailInput = document.getElementById('userEmail');
  const pwInput    = document.getElementById('password');
  if (!emailInput || !pwInput) return;   // not the login page

  // Always start with an empty email box so the placeholder shows.
  // Clear the email older versions saved to this browser.
  try { localStorage.removeItem('chh_remembered_email'); } catch { /* storage unavailable */ }
  emailInput.value = '';
  emailInput.focus();

  emailInput.addEventListener('input', () => {
    if (!validateLoginEmail(emailInput.value.trim())) clearError('userEmail', false);
  });
  pwInput.addEventListener('input', () => {
    if (pwInput.value) clearError('password', false);
  });

  // Show unmet password rules live once they have appeared.
  bindPasswordFeedback(document.getElementById('resetPassword'), () => ({ email: document.getElementById('resetEmail').value.trim() }));

  // Session expired / logged out notices passed from other pages
  const params = new URLSearchParams(window.location.search);
  if (params.get('registered')) showAlert('loginAlert', 'Account created successfully. Please sign in.', 'success');
  if (params.get('loggedout'))  showAlert('loginAlert', 'You have been signed out.', 'success');
  if (params.get('expired'))    showAlert('loginAlert', 'Your session has expired. Please sign in again.', 'warning');
  if (params.get('deactivated')) showAlert('loginAlert', 'Your account has been deactivated. Contact the system admin if you want it restored.', 'success');

  // Show each notice once: drop the flag from the URL so a refresh, a bookmark
  // or the address-bar suggestion doesn't bring the message back.
  if (window.location.search) history.replaceState(null, '', window.location.pathname + window.location.hash);
});
