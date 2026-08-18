// smsMeta: GSM7/UCS2 kodlama ve segment (SMS parçası) sayısı hesaplamaları.
const test = require('node:test');
const assert = require('node:assert');
const { smsMeta } = require('../src/utils/smsMeta');

test('boş mesaj: 0 segment, 0 karakter', () => {
  const m = smsMeta('');
  assert.equal(m.encoding, 'GSM7');
  assert.equal(m.length, 0);
  assert.equal(m.segments, 0);
});

test('kısa GSM7 mesajı: tek segment (160 karakter sınırı)', () => {
  const m = smsMeta('a'.repeat(160));
  assert.equal(m.encoding, 'GSM7');
  assert.equal(m.length, 160);
  assert.equal(m.segments, 1);
});

test('161 karakter GSM7: iki segment (153/parça)', () => {
  const m = smsMeta('a'.repeat(161));
  assert.equal(m.encoding, 'GSM7');
  assert.equal(m.segments, 2);
});

test('Türkçe karakter mesajı UCS-2 olur: 70 karakter sınırı', () => {
  const m = smsMeta('ş'.repeat(70));
  assert.equal(m.encoding, 'UCS2');
  assert.equal(m.length, 70);
  assert.equal(m.segments, 1);
});

test('UCS-2 71 karakter: iki segment (67/parça)', () => {
  const m = smsMeta('ş'.repeat(71));
  assert.equal(m.encoding, 'UCS2');
  assert.equal(m.segments, 2);
});

test('GSM7 genişletilmiş karakterler (^{}[]) 2 birim sayılır', () => {
  const m = smsMeta('^'.repeat(160));
  assert.equal(m.encoding, 'GSM7');
  assert.equal(m.length, 320); // her ^ 2 birim
  assert.equal(m.segments, 3);
});

test('null/undefined güvenli', () => {
  assert.equal(smsMeta(null).segments, 0);
  assert.equal(smsMeta(undefined).segments, 0);
});
