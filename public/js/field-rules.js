/* ============================================================
   Campus Hardware Lending System – Shared Account Field Rules
   Loaded by the browser (window.FieldRules) and by the server
   (require) so registration and profile forms are checked with
   exactly the same rules on both sides.

   Every check returns '' when the value is fine, or the message to show.
   ============================================================ */

(function (root) {
  const STUDENT_DOMAIN = '@student.tarc.edu.my';
  const STAFF_DOMAINS  = ['@tarc.edu.my', '@tarumt.edu.my'];

  const PROGRAMMES = {
    civil: 'Civil Engineering', electrical: 'Electrical Engineering', mechanical: 'Mechanical Engineering',
    computer: 'Computer Engineering', electronic: 'Electronics Engineering', cs: 'Computer Science',
    it: 'Information Technology', se: 'Software Engineering', ds: 'Data Science', cyber: 'Cybersecurity',
    id: 'Industrial Design', arch: 'Architecture', others: 'Others',
  };

  const NAME_MIN = 3;
  const NAME_MAX = 80;
  const EMAIL_MAX = 120;
  // Letters (any language) and the symbols used in Malaysian names: "Siti Aishah binti Ahmad",
  // "Ravi a/l Kumar", "Lim Mei Ling @ Mary", "O'Neil", "Jean-Pierre", "Mohd. Faiz".
  const NAME_REGEX = /^[\p{L}][\p{L}\p{M} .'@/-]*$/u;
  // One @, no spaces, a dot in the domain, no dots at the edges or in a row.
  const EMAIL_REGEX = /^[a-z0-9](?:[a-z0-9._%+-]*[a-z0-9])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
  const STUDENT_ID_REGEX = /^\d{2}[A-Z]{3}\d{5}$/;      // e.g. 21WMR12345
  const STAFF_ID_REGEX   = /^[A-Z]\d{4,9}$/;           // e.g. T98765432

  const clean = value => String(value ?? '').trim();
  const cleanName = value => clean(value).replace(/\s+/g, ' ');
  const normalizeEmail = value => clean(value).toLowerCase();
  const normalizeId = value => clean(value).replace(/\s+/g, '').toUpperCase();

  /** Malaysian number → national form (0…) with separators removed, or null if not digits. */
  function nationalNumber(value) {
    const compact = clean(value).replace(/[\s().-]/g, '');
    if (!/^\+?\d+$/.test(compact)) return null;
    if (compact.startsWith('+60')) return '0' + compact.slice(3);
    if (compact.startsWith('60')) return '0' + compact.slice(2);
    return compact;
  }
  // 011 and 015 numbers have 8 digits after the prefix; other 01x mobiles have 7.
  const isMobile   = n => /^01(?:[15]\d{8}|[02-46-9]\d{7})$/.test(n);
  const isLandline = n => /^0[3-9]\d{7,8}$/.test(n);

  function fullName(value) {
    const v = cleanName(value);
    if (!v) return 'Please enter your full name.';
    if (v.length < NAME_MIN) return `Full name must be at least ${NAME_MIN} characters.`;
    if (v.length > NAME_MAX) return `Full name must be at most ${NAME_MAX} characters.`;
    if (!NAME_REGEX.test(v)) return "Full name can only contain letters, spaces and . ' - / @";
    if (/[.'@/-]{2,}/.test(v.replace(/\s/g, ''))) return 'Full name has symbols in a row. Check for typos.';
    if (!/\p{L}$/u.test(v.replace(/[.\s]+$/, ''))) return 'Full name must end with a letter.';
    return '';
  }

  function email(value, role) {
    const v = normalizeEmail(value);
    if (!v) return 'Please enter your email.';
    if (v.length > EMAIL_MAX) return `Email must be at most ${EMAIL_MAX} characters.`;
    if (!EMAIL_REGEX.test(v) || v.includes('..')) return 'Please enter a valid email address.';
    if (role === 'admin') {
      if (!STAFF_DOMAINS.some(domain => v.endsWith(domain))) return `Admins must use a university staff email (${STAFF_DOMAINS.join(' or ')}).`;
    } else if (!v.endsWith(STUDENT_DOMAIN)) {
      return `Students must use their university email (${STUDENT_DOMAIN}).`;
    }
    return '';
  }

  function campusId(value, role) {
    const v = normalizeId(value);
    const label = role === 'admin' ? 'Staff ID' : 'Student ID';
    if (!v) return `Please enter your ${label}.`;
    if (role === 'admin') {
      if (!STAFF_ID_REGEX.test(v)) return 'Staff ID must be one letter followed by 4–9 digits, e.g. T98765432.';
    } else if (!STUDENT_ID_REGEX.test(v)) {
      return 'Student ID must be 2 digits, 3 letters and 5 digits, e.g. 21WMR12345.';
    }
    return '';
  }

  function phone(value) {
    if (!clean(value)) return 'Please enter your phone number.';
    const n = nationalNumber(value);
    if (!n || !(isMobile(n) || isLandline(n))) return 'Enter a valid Malaysian number, e.g. 012-3456789, 011-12345678 or 03-12345678.';
    return '';
  }

  function whatsapp(value) {
    if (!clean(value)) return 'Please enter your WhatsApp number.';
    const n = nationalNumber(value);
    if (n && isLandline(n) && !isMobile(n)) return 'WhatsApp needs a mobile number (starting with 01), not a landline.';
    if (!n || !isMobile(n)) return 'Enter a valid Malaysian mobile number, e.g. 012-3456789 or 011-12345678.';
    return '';
  }

  function department(value, role) {
    if (role === 'admin') return '';
    return PROGRAMMES[value] ? '' : 'Please select your programme.';
  }

  const api = {
    STUDENT_DOMAIN, STAFF_DOMAINS, PROGRAMMES, NAME_MAX, EMAIL_MAX,
    cleanName, normalizeEmail, normalizeId, nationalNumber,
    fullName, email, campusId, phone, whatsapp, department,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.FieldRules = api;
})(typeof window !== 'undefined' ? window : globalThis);
