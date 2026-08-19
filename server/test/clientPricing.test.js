// Müşteri başına fiyat (users.sms_per_credit override) ve telefon başına günlük OTP
// limitinin birim testleri. Geçici DB.
process.env.DB_PATH = `/tmp/sms_pricing_test_${process.pid}.db`;
process.env.SMS_MAX_RETRIES = '0';
process.env.OTP_PHONE_DAILY_MAX = '2'; // bu dosyada 2 olarak test edilir

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');

for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
}

const db = require('../src/models/db');

test.before(async () => {
  await db.initDB();
});

test.after(() => {
  try { db.getDB().close(); } catch (e) {}
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
  }
});

test('creditPerSms: kullanıcı override yoksa global ayar kullanılır', () => {
  const { creditPerSms } = require('../src/utils/campaign');
  const userId = db.prepareGet("SELECT id FROM users WHERE username = 'admin'").id;
  db.prepareExecute('UPDATE users SET sms_per_credit = NULL WHERE id = ?', [userId]);
  assert.equal(creditPerSms(userId), 1); // varsayılan global
});

test('creditPerSms: kullanıcı override varsa onu döndürür', () => {
  const { creditPerSms } = require('../src/utils/campaign');
  const userId = db.prepareGet("SELECT id FROM users WHERE username = 'admin'").id;
  db.prepareExecute('UPDATE users SET sms_per_credit = 0.5 WHERE id = ?', [userId]);
  assert.equal(creditPerSms(userId), 0.5);
  db.prepareExecute('UPDATE users SET sms_per_credit = NULL WHERE id = ?', [userId]);
});

test('ümcretlendirme: kampanya rezervasyonu müşteri fiyatını yansıtır', () => {
  const { createCampaign } = require('../src/utils/campaign');
  const userId = db.prepareGet("SELECT id FROM users WHERE username = 'admin'").id;
  db.prepareExecute('UPDATE users SET sms_per_credit = 0.5, balance = 100 WHERE id = ?', [userId]);

  const before = db.prepareGet('SELECT balance FROM users WHERE id = ?', [userId]).balance;
  const out = createCampaign(userId, [{ phone: '905559990001' }, { phone: '905559990002' }], {
    message: 'test', senderId: 'X', title: null, scheduledAtRaw: undefined, idemKey: undefined,
  });
  assert.equal(out.kind, 'ok');
  assert.equal(out.reservedCredits, 1); // 2 SMS x 0.5 = 1 kredi
  const after = db.prepareGet('SELECT balance FROM users WHERE id = ?', [userId]).balance;
  assert.ok(Math.abs(before - after - 1) < 1e-9);

  db.prepareExecute('UPDATE users SET sms_per_credit = NULL, balance = 100 WHERE id = ?', [userId]);
});

test('telefon OTP limiti: günlük sınır dolunca yeni kod üretilmez', () => {
  const { issueCode } = require('../src/utils/otp');
  const userId = db.prepareGet("SELECT id FROM users WHERE username = 'admin'").id;

  // Bugün için 2 geçmiş (kullanılmış) kod ekle → sınır (2) dolmuş görünür.
  // used=1 olduğundan cooldown kontrolüne takılmaz, günlük sayaca yansır.
  const exp = '2020-01-01 00:00:00';
  const mk = (p) => db.prepareExecute(
    'INSERT INTO otp_codes (user_id, phone, code_hash, purpose, expires_at, attempts, used) VALUES (?, ?, ?, ?, ?, 0, 1)',
    [userId, '905559990003', 'x', p, exp]
  );
  mk('da');
  mk('da');

  const res = issueCode(userId, '905559990003', 'da');
  assert.equal(res.ok, false);
  assert.equal(res.daily, true);
});