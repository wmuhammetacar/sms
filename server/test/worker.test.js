// Worker / kredi muhasebesi entegrasyon testleri.
// Geçici bir DB dosyası kullanır (DB_PATH env ile), gerçek sms_panel.db'ye dokunmaz.
process.env.DB_PATH = `/tmp/sms_worker_test_${process.pid}.db`;
process.env.SMS_MAX_RETRIES = '1';     // başarısız yolda hızlı olsun
process.env.SMS_RETRY_BASE_MS = '1';
process.env.SMS_RATE_PER_SEC = '0';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');

for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
}

const db = require('../src/models/db');
const { processRecipient, tick } = require('../src/utils/sender');

test.before(async () => {
  await db.initDB();
});

test.after(() => {
  try { db.getDB().close(); } catch (e) {}
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
  }
});

// Test için bir kullanıcı + kampanya + tek alıcı kurar, kampanya nesnesini döndürür.
function seedCampaign(balance, cpm) {
  const u = db.prepareExecute(
    "INSERT INTO users (username, password, fullname, role, balance) VALUES (?, '-', 'T', 'user', ?)",
    [`u_${Math.floor(balance * 1000)}_${cpm}_${Date.now() % 100000}`, balance]
  );
  const userId = u.lastInsertRowid;
  const c = db.prepareExecute(
    "INSERT INTO campaigns (user_id, message, sender_id, total_count, credit_per_message, credits_reserved, status) VALUES (?, 'test', 'X', 1, ?, ?, 'processing')",
    [userId, cpm, cpm]
  );
  const campaignId = c.lastInsertRowid;
  const r = db.prepareExecute(
    "INSERT INTO campaign_recipients (campaign_id, phone) VALUES (?, '905550000000')",
    [campaignId]
  );
  const campaign = db.prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaignId]);
  const recipient = db.prepareGet('SELECT * FROM campaign_recipients WHERE id = ?', [r.lastInsertRowid]);
  return { userId, campaign, recipient };
}

test('başarılı gönderim: sent_count ve credits_used artar, iade YOK', async () => {
  const cpm = 2;
  const { userId, campaign, recipient } = seedCampaign(10, cpm);

  const okSend = async () => ({ success: true, provider: 'mock', providerResponse: { textId: 1 } });
  const ok = await processRecipient(campaign, recipient, okSend);
  assert.equal(ok, true);

  const camp = db.prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaign.id]);
  assert.equal(camp.sent_count, 1);
  assert.equal(camp.failed_count, 0);
  assert.equal(camp.credits_used, cpm);

  const rec = db.prepareGet('SELECT status FROM campaign_recipients WHERE id = ?', [recipient.id]);
  assert.equal(rec.status, 'sent');

  // Başarıda bakiye rezervasyon aşamasında düşülmüştü; iade olmamalı (bakiye seed'deki gibi kalır)
  const user = db.prepareGet('SELECT balance FROM users WHERE id = ?', [userId]);
  assert.equal(user.balance, 10);

  const log = db.prepareGet('SELECT status, credits_used FROM sms_logs WHERE campaign_id = ?', [campaign.id]);
  assert.equal(log.status, 'sent');
  assert.equal(log.credits_used, cpm);
});

test('başarısız gönderim: failed_count artar, kredi İADE edilir', async () => {
  const cpm = 3;
  const { userId, campaign, recipient } = seedCampaign(5, cpm);

  const failSend = async () => ({ success: false, message: 'kalici hata', provider: 'mock' });
  const ok = await processRecipient(campaign, recipient, failSend);
  assert.equal(ok, false);

  const camp = db.prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaign.id]);
  assert.equal(camp.sent_count, 0);
  assert.equal(camp.failed_count, 1);
  assert.equal(camp.credits_used, 0);

  const rec = db.prepareGet('SELECT status FROM campaign_recipients WHERE id = ?', [recipient.id]);
  assert.equal(rec.status, 'failed');

  // İade: bakiye cpm kadar artmış olmalı (5 -> 8)
  const user = db.prepareGet('SELECT balance FROM users WHERE id = ?', [userId]);
  assert.equal(user.balance, 5 + cpm);

  // İade işlemi balance_transactions'a 'add' olarak yazılmalı
  const tx = db.prepareGet("SELECT amount, type FROM balance_transactions WHERE user_id = ? AND type = 'add'", [userId]);
  assert.ok(tx, 'iade transaction kaydı bulunmalı');
  assert.equal(tx.amount, cpm);

  // Başarısız log'un provider_response'unda hata mesajı yer almalı
  const log = db.prepareGet('SELECT status, provider_response FROM sms_logs WHERE campaign_id = ?', [campaign.id]);
  assert.equal(log.status, 'failed');
  assert.match(log.provider_response, /kalici hata/);
});

test('zamanlanmış (scheduled) kampanya: zamanı gelince worker işler', async () => {
  process.env.SMS_PROVIDER = 'mock';
  try {
    const u = db.prepareExecute(
      "INSERT INTO users (username, password, fullname, role, balance) VALUES (?, '-', 'T', 'user', 10)",
      [`sched_${Date.now()}_${Math.floor(Math.random() * 100000)}`]
    );
    const userId = u.lastInsertRowid;
    const c = db.prepareExecute(
      "INSERT INTO campaigns (user_id, message, sender_id, total_count, credit_per_message, credits_reserved, status, scheduled_at) VALUES (?, 'test', 'X', 1, 1, 1, 'scheduled', datetime('now', '-1 minute'))",
      [userId]
    );
    const campaignId = c.lastInsertRowid;
    db.prepareExecute("INSERT INTO campaign_recipients (campaign_id, phone) VALUES (?, '905550000007')", [campaignId]);

    await tick();

    const camp = db.prepareGet('SELECT status, sent_count FROM campaigns WHERE id = ?', [campaignId]);
    assert.equal(camp.status, 'completed');
    assert.equal(camp.sent_count, 1);
  } finally {
    delete process.env.SMS_PROVIDER;
  }
});

test('kullanıcı silme: ilişkili kayıtlar cascade temizlenir, FK hatası olmaz', () => {
  const { deleteUserCascade } = require('../src/models/db');
  const u = db.prepareExecute(
    "INSERT INTO users (username, password, fullname, role, balance) VALUES (?, '-', 'S', 'user', 0)",
    [`del_${Date.now()}_${Math.floor(Math.random() * 100000)}`]
  );
  const userId = u.lastInsertRowid;

  const c = db.prepareExecute(
    "INSERT INTO campaigns (user_id, message, status) VALUES (?, 'x', 'queued')",
    [userId]
  );
  const campaignId = c.lastInsertRowid;
  db.prepareExecute("INSERT INTO campaign_recipients (campaign_id, phone) VALUES (?, '905550000008')", [campaignId]);
  db.prepareExecute("INSERT INTO contacts (user_id, phone) VALUES (?, '905550000009')", [userId]);
  db.prepareExecute('INSERT INTO sms_templates (user_id, title, content) VALUES (?, ?, ?)', [userId, 't', 'c']);
  db.prepareExecute("INSERT INTO opt_outs (user_id, phone) VALUES (?, '905550000010')", [userId]);
  db.prepareExecute("INSERT INTO idempotency_keys (user_id, key, campaign_id) VALUES (?, 'k1', ?)", [userId, campaignId]);

  assert.doesNotThrow(() => deleteUserCascade(userId));

  assert.equal(db.prepareGet('SELECT COUNT(*) AS c FROM users WHERE id = ?', [userId]).c, 0);
  assert.equal(db.prepareGet('SELECT COUNT(*) AS c FROM campaigns WHERE id = ?', [campaignId]).c, 0);
  assert.equal(db.prepareGet('SELECT COUNT(*) AS c FROM campaign_recipients WHERE campaign_id = ?', [campaignId]).c, 0);
  assert.equal(db.prepareGet('SELECT COUNT(*) AS c FROM idempotency_keys WHERE user_id = ?', [userId]).c, 0);
});
