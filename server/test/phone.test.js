// phone.js: normalizePhone (tek biçim 90XXXXXXXXXX) ve personalize (kişiselleştirme).
const test = require('node:test');
const assert = require('node:assert');
const { normalizePhone, personalize } = require('../src/utils/phone');

test('normalizePhone: +90 önekli', () => {
  assert.equal(normalizePhone('+905321234567'), '905321234567');
});

test('normalizePhone: 0 ile başlayan 11 hane', () => {
  assert.equal(normalizePhone('05321234567'), '905321234567');
});

test('normalizePhone: başında 5 olan 10 hane', () => {
  assert.equal(normalizePhone('5321234567'), '905321234567');
});

test('normalizePhone: zaten 90XXXXXXXXXX', () => {
  assert.equal(normalizePhone('905321234567'), '905321234567');
});

test('normalizePhone: boş ve harfli girişler zarar görmez', () => {
  assert.equal(normalizePhone(''), '');
  assert.equal(normalizePhone(null), '');
  assert.equal(normalizePhone('abc'), '');
  assert.equal(normalizePhone('+90 (532) 123 45 67'), '905321234567');
});

test('personalize: {ad}, {adsoyad}, {telefon} doldurulur', () => {
  const msg = 'Merhaba {ad}, kaydınız {telefon} ile tamamlandı. Sayın {adsoyad}';
  const out = personalize(msg, { fullname: 'Ahmet Yılmaz', phone: '905321234567' });
  assert.equal(out, 'Merhaba Ahmet, kaydınız 905321234567 ile tamamlandı. Sayın Ahmet Yılmaz');
});

test('personalize: bilinmeyen yer tutucu aynen kalır, boş isim güvenli', () => {
  assert.equal(personalize('{x} {ad}', {}), '{x} ');
  assert.equal(personalize('', {}), '');
  assert.equal(personalize(null), '');
});

test('personalize: {adsoyad} yalnızca tam isim olarak gelir', () => {
  const out = personalize('{adsoyad}', { fullname: 'Ayşe Kaya' });
  assert.equal(out, 'Ayşe Kaya');
});
