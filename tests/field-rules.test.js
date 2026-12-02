/* ============================================================
   Account field rules (shared by the browser and the server).
   ============================================================ */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/js/field-rules.js');
const PasswordRules = require('../public/js/password-rules.js');

const ok  = (fn, values, ...args) => values.forEach(v => assert.equal(fn(v, ...args), '', `should accept ${JSON.stringify(v)}`));
const bad = (fn, values, ...args) => values.forEach(v => assert.notEqual(fn(v, ...args), '', `should reject ${JSON.stringify(v)}`));

test('full name allows Malaysian name formats and rejects junk', () => {
  ok(R.fullName, ['Ahmad Ridhwan', 'Siti Aishah binti Ahmad', 'Ravi a/l Kumar', 'Lim Mei Ling @ Mary', "D'Souza", 'Jean-Pierre Tan', 'Mohd. Faiz', 'Tan Ah Kow Jr.', '  Sara   Wong  ']);
  bad(R.fullName, ['', 'Al', 'Ahmad123', '@Ahmad', 'John!!', 'Ali --Baba', 'Ahmad /', 'x'.repeat(81)]);
});

test('student email must be the university student domain; admin email a staff domain', () => {
  ok(R.email, ['ahmad@student.tarc.edu.my', ' Ahmad.R@Student.TARC.edu.my '], 'student');
  bad(R.email, ['', 'ahmad@gmail.com', 'ahmad@tarc.edu.my', 'ahmad student.tarc.edu.my', 'ahmad@@student.tarc.edu.my', '.ahmad@student.tarc.edu.my', 'a..b@student.tarc.edu.my'], 'student');
  ok(R.email, ['lee@tarc.edu.my', 'lee.kh@tarumt.edu.my'], 'admin');
  bad(R.email, ['admin@admin.com', 'lee@gmail.com', 'lee@student.tarc.edu.my'], 'admin');
});

test('student ID is 2 digits + 3 letters + 5 digits; staff ID is a letter + 4–9 digits', () => {
  ok(R.campusId, ['21WMR12345', '21wmr12345', ' 23 WMD 00001 '], 'student');
  bad(R.campusId, ['', 'ABCD', '2WMR12345', '21WM12345', '21WMR1234', '21WMR123456', 'T98765432'], 'student');
  ok(R.campusId, ['T98765432', 't1234', 'A123456789'], 'admin');
  bad(R.campusId, ['', 'T123', 'TT98765', '98765432', '21WMR12345', 'T1234567890'], 'admin');
});

test('phone accepts Malaysian mobile or landline; WhatsApp only mobile', () => {
  const mobiles = ['011-12345678', '012-3456789', '0123456789', '+60 12-345 6789', '60123456789', '015-12345678', '(019) 765 4321'];
  const landlines = ['03-12345678', '04-1234567', '082-123456'];
  ok(R.phone, [...mobiles, ...landlines]);
  bad(R.phone, ['', '12345', '011-1234567', '012-34567890', 'abc', '+65 91234567', '0101234567890']);
  ok(R.whatsapp, mobiles);
  bad(R.whatsapp, ['', ...landlines, '12345']);
  assert.match(R.whatsapp('03-12345678'), /mobile/i, 'explains that landlines cannot use WhatsApp');
});

test('programme must be one of the list for students; admins have none', () => {
  ok(R.department, ['cs', 'civil', 'others'], 'student');
  bad(R.department, ['', 'admin', 'medicine'], 'student');
  assert.equal(R.department('', 'admin'), '');
});

test('passwords longer than bcrypt can store are rejected', () => {
  assert.equal(PasswordRules.validate('Str0ng#Passw0rd!', {}).valid, true);
  assert.equal(PasswordRules.validate('Aa1!' + 'x'.repeat(61), {}).valid, false, 'over 64 characters');
  assert.equal(PasswordRules.validate('Aa1!' + 'é'.repeat(40), {}).valid, false, 'under 64 characters but over 72 bytes');
});
