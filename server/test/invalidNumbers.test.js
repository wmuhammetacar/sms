// Eski/geçersiz numara tespiti testleri:
//  - isInvalidNumberError sağlayıcı bazında doğru sınıflandırır
//  - processRecipient geçersiz numarayı otomatik invalid_numbers'a yazar
//  - başarılı gönderim listedeki numarayı temizler
process.env.DB_PATH = `/tmp/sms_invalid_test_${process.pid}.db`;
process.env.SMS_MAX_RETRIES = '0';
process.env.SMS_RETRY_BASE_MS = '1';
process.env.SMS_RATE_PER_SEC = '0';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');

for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
}

const db = require('../src/models/db');
const { isInvalidNumberError } = require('../src/utils/smsProvider');
const { processRecipient } = require('../src/utils/sender');

test.before(async () => { await db.initDB(); });

test.after(() => {
  try { db.getDB()?.close(); } catch (e) {}
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
  }
});

function seedCampaign() {
  const u = db.prepareExecute(
    "INSERT INTO users (username, password, fullname, role, balance) VALUES (?, '-', 'T', 'user', 100)",
    [`inv_${Date.now()}_${Math.floor(Math.random() * 100000)}`]
  );
  const userId = u.lastInsertRowid;
  const c = db.prepareExecute(
    "INSERT INTO campaigns (user_id, message, sender_id, total_count, credit_per_message, credits_reserved, status) VALUES (?, 'x', 'X', 1, 1, 1, 'processing')",
    [userId]
  );
  const campaignId = c.lastInsertRowid;
  const r = db.prepareExecute(
    "INSERT INTO campaign_recipients (campaign_id, phone) VALUES (?, '905550000001')",
    [campaignId]
  );
  const campaign = db.prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaignId]);
  const recipient = db.prepareGet('SELECT * FROM campaign_recipients WHERE id = ?', [r.lastInsertRowid]);
  return { userId, campaign, recipient };
}

test('isInvalidNumberError: textbelt "Invalid number" kalıcı ve geçersiz sayılır', () => {
  const r = { provider: 'textbelt', success: false, message: 'Invalid number', permanent: true };
  assert.equal(isInvalidNumberError(r), true);
  assert.equal(isInvalidNumberError({ provider: 'textbelt', message: 'Out of credit' }), false);
});

test('isInvalidNumberError: Netgsm 40/41/42 kodları geçersiz numara sayılır, 20 değil', () => {
  assert.equal(isInvalidNumberError({ provider: 'netgsm', providerResponse: { code: '40' } }), true);
  assert.equal(isInvalidNumberError({ provider: 'netgsm', providerResponse: { code: '41' } }), true);
  assert.equal(isInvalidNumberError({ provider: 'netgsm', providerResponse: { code: '20' } }), false);
  assert.equal(isInvalidNumberError({ provider: 'netgsm', providerResponse: { code: '00' } }), false);
});

test('isInvalidNumberError: Twilio 21211 geçersiz, 30006 değil', () => {
  assert.equal(isInvalidNumberError({ provider: 'twilio', providerResponse: { code: 21211 } }), true);
  assert.equal(isInvalidNumberError({ provider: 'twilio', providerResponse: { code: 30006 } }), false);
});

test('processRecipient: geçersiz numara otomatik invalid_numbers listesine yazılır', async () => {
  const { userId, campaign, recipient } = seedCampaign();
  const nope = async () => ({
    success: false, message: 'Invalid number', provider: 'textbelt', permanent: true,
  });
  const ok = await processRecipient(campaign, recipient, nope);
  assert.equal(ok, false);

  const row = db.prepareGet('SELECT phone, reason, provider FROM invalid_numbers WHERE user_id = ?', [userId]);
  assert.ok(row, 'invalid_numbers kaydı oluşmalı');
  assert.equal(row.phone, '905550000001');
  assert.equal(row.reason, 'otomatik_tespit');
});

test('başarılı gönderim: geçersiz listedeki numara listeden çıkarılır (yeniden atanmış)', async () => {
  const { userId, campaign, recipient } = seedCampaign();
  const phone = '905550000002';
  db.prepareExecute(
    "INSERT INTO invalid_numbers (user_id, phone, reason, provider) VALUES (?, ?, 'otomatik_tespit', 'textbelt')",
    [userId, phone]
  );
  db.prepareExecute('UPDATE campaign_recipients SET phone = ? WHERE id = ?', [phone, recipient.id]);
  const updatedRecipient = db.prepareGet('SELECT * FROM campaign_recipients WHERE id = ?', [recipient.id]);

  const good = async () => ({ success: true, provider: 'mock', providerResponse: {} });
  const ok = await processRecipient(campaign, updatedRecipient, good);
  assert.equal(ok, true);

  const still = db.prepareGet('SELECT phone FROM invalid_numbers WHERE user_id = ? AND phone = ?', [userId, phone]);
  assert.equal(still, null, 'başarılı gönderimde liste girişi temizlenmeli');
});

test('geçersiz olmayan hata (ör. out of credit) listeye eklenmez', async () => {
  const { userId, campaign, recipient } = seedCampaign();
  const nope = async () => ({
    success: false, message: 'Out of credit', provider: 'textbelt', permanent: true,
  });
  await processRecipient(campaign, recipient, nope);
  const rows = db.prepareAll('SELECT * FROM invalid_numbers WHERE user_id = ?', [userId]);
  assert.equal(rows.length, 0);
});