/* ============================================================
   Campus Hardware Lending System – Register Page JS
   ============================================================ */

let currentRole = 'student';

const STUDENT = {
  deptOptions: `
    <option value="" disabled selected>Select your programme</option>
    <optgroup label="School of Engineering">
      <option value="civil">Civil Engineering</option>
      <option value="electrical">Electrical Engineering</option>
      <option value="mechanical">Mechanical Engineering</option>
      <option value="computer">Computer Engineering</option>
      <option value="electronic">Electronics Engineering</option>
    </optgroup>
    <optgroup label="School of Computing">
      <option value="cs">Computer Science</option>
      <option value="it">Information Technology</option>
      <option value="se">Software Engineering</option>
      <option value="ds">Data Science</option>
      <option value="cyber">Cybersecurity</option>
    </optgroup>
    <optgroup label="School of Design">
      <option value="id">Industrial Design</option>
      <option value="arch">Architecture</option>
    </optgroup>`,
};

/* ── Account type ─────────────────────────────────── */
function switchRole(btn) {
  currentRole = btn.dataset.role;
  document.querySelectorAll('.role-tab').forEach(tab => {
    tab.classList.toggle('active', tab === btn);
    tab.setAttribute('aria-selected', tab === btn ? 'true' : 'false');
  });
  const isAdmin = currentRole === 'admin';
  document.getElementById('adminCodeBox').hidden = !isAdmin;
  document.getElementById('departmentGroup').hidden = isAdmin;
  document.getElementById('emailLabel').textContent = isAdmin ? 'Work email' : 'University email';
  document.getElementById('email').placeholder = isAdmin ? 'name' + FieldRules.STAFF_DOMAINS[0] : 'yourname' + FieldRules.STUDENT_DOMAIN;
  document.getElementById('campusIdLabel').textContent = isAdmin ? 'Staff ID' : 'Student ID';
  document.getElementById('campusId').placeholder = isAdmin ? 'e.g. T98765432' : 'e.g. 21WMR12345';
  document.getElementById('fullName').placeholder = isAdmin ? 'Your full name' : 'As shown on your student card';
  document.getElementById('registerSubtitle').textContent = isAdmin
    ? 'Admin accounts need the admin code from the system administrator'
    : 'Register with your university email to rent and lend hardware';
  ['email', 'campusId', 'department', 'secretCode'].forEach(id => clearError(id, false));
  if (isAdmin) document.getElementById('secretCode').focus();
}

/* ── Field Validation ─────────────────────────────── */
// Shared with the server (js/field-rules.js), so both sides apply the same rules.
const getValue = id => document.getElementById(id).value;

const VALIDATORS = {
  fullName:   () => FieldRules.fullName(getValue('fullName')),
  email:      () => FieldRules.email(getValue('email'), currentRole),
  phone:      () => FieldRules.phone(getValue('phone')),
  campusId:   () => FieldRules.campusId(getValue('campusId'), currentRole),
  department: () => FieldRules.department(getValue('department'), currentRole),
  newPassword() {
    const v = getValue('newPassword');
    if (!v) return 'Please create a password.';
    const result = PasswordRules.validate(v, passwordContext());
    return result.valid ? '' : result.errors[0];
  },
  whatsapp() {
    const v = getValue('whatsapp');
    if (v.trim()) return FieldRules.whatsapp(v);
    // Optional: left empty, the phone number is used, so that must be a mobile number.
    if (!getValue('phone').trim() || FieldRules.phone(getValue('phone'))) return '';
    return FieldRules.whatsapp(getValue('phone'))
      ? 'Your phone number is a landline, so enter a mobile number for WhatsApp.'
      : '';
  },
  secretCode() {
    if (currentRole !== 'admin') return '';
    return getValue('secretCode').trim() ? '' : 'Enter the admin code.';
  },
  confirmPassword() {
    const v = getValue('confirmPassword');
    if (!v) return 'Please confirm your password.';
    if (v !== getValue('newPassword')) return 'Passwords do not match.';
    return '';
  },
  agreeTerms() {
    return document.getElementById('agreeTerms').checked ? '' : 'You must agree to the Terms of Use to continue.';
  },
};

function passwordContext() {
  return { email: getValue('email').trim(), fullName: getValue('fullName').trim() };
}

function validateField(id) {
  const error = VALIDATORS[id]();
  if (error) setError(id, error);
  else clearError(id);
  return !error;
}

function validateAll() {
  const invalid = Object.keys(VALIDATORS).filter(id => !validateField(id));
  if (invalid.length) document.getElementById(invalid[0]).focus();
  return invalid.length === 0;
}

/* ── Register Submit ──────────────────────────────── */
async function handleRegister(e) {
  e.preventDefault();
  showAlert('registerAlert', '');
  if (!validateAll()) {
    showAlert('registerAlert', 'Please fix the highlighted fields before continuing.', 'error');
    return;
  }

  const btn = document.getElementById('registerBtn');
  setLoading(btn, true);
  try {
    const { ok, data } = await apiRequest('/api/auth/register', {
      role:       currentRole,
      secretCode: currentRole === 'admin' ? getValue('secretCode').trim() : undefined,
      whatsapp:   getValue('whatsapp').trim(),
      fullName:   FieldRules.cleanName(getValue('fullName')),
      email:      FieldRules.normalizeEmail(getValue('email')),
      phone:      getValue('phone').trim(),
      campusId:   FieldRules.normalizeId(getValue('campusId')),
      department: getValue('department'),
      password:   getValue('newPassword'),
    });

    if (!ok) {
      // Map server field names onto the form's input ids.
      const fieldMap = { password: 'newPassword' };
      const fields = data.fields || {};
      Object.entries(fields).forEach(([name, msg]) => setError(fieldMap[name] || name, msg));
      const first = Object.keys(fields)[0];
      if (first) document.getElementById(fieldMap[first] || first)?.focus();
      showAlert('registerAlert', data.error || 'Unable to create your account. Please try again.', 'error');
      return;
    }

    ['newPassword', 'confirmPassword'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('successModal').classList.add('open');
  } catch (error) {
    showAlert('registerAlert', error.message, 'error');
  } finally {
    setLoading(btn, false);
  }
}

/* ── Live Validation ──────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('department').innerHTML = STUDENT.deptOptions;

  const refreshPassword = bindPasswordFeedback({
    input: document.getElementById('newPassword'),
    list:  document.getElementById('pwRequirements'),
    wrap:  document.getElementById('strengthWrap'),
    fill:  document.getElementById('strengthFill'),
    label: document.getElementById('strengthLabel'),
  }, passwordContext);

  // Validate on blur; once a field shows an error, re-check it while typing.
  document.getElementById('sameAsPhone').addEventListener('click', () => {
    document.getElementById('whatsapp').value = getValue('phone');
    validateField('whatsapp');
  });

  ['fullName', 'email', 'phone', 'whatsapp', 'campusId', 'newPassword', 'confirmPassword'].forEach(id => {
    const input = document.getElementById(id);
    input.addEventListener('blur', () => { if (input.value) validateField(id); });
    input.addEventListener('input', () => { if (input.classList.contains('invalid')) validateField(id); });
  });

  // Name/email feed the "doesn't contain personal info" password rule.
  ['fullName', 'email'].forEach(id => document.getElementById(id).addEventListener('input', refreshPassword));

  // Student/Staff IDs are stored in capitals; show them that way as people type.
  document.getElementById('campusId').addEventListener('input', e => {
    const pos = e.target.selectionStart;
    e.target.value = e.target.value.toUpperCase();
    e.target.setSelectionRange(pos, pos);
  });
  // WhatsApp falls back to the phone number, so re-check it when the phone changes.
  document.getElementById('phone').addEventListener('input', () => {
    if (document.getElementById('whatsapp').classList.contains('invalid')) validateField('whatsapp');
  });

  document.getElementById('newPassword').addEventListener('input', () => {
    if (getValue('confirmPassword')) validateField('confirmPassword');
  });
  document.getElementById('department').addEventListener('change', () => validateField('department'));
  document.getElementById('agreeTerms').addEventListener('change', () => validateField('agreeTerms'));
  document.getElementById('fullName').focus();
});
