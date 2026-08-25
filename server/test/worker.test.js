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

// Toplu işleme (batch-persist) testleri: BATCH/CONCURRENCY'yi küçük tut ki tek turda kapansın.
test('processCampaign: tüm alıcılar başarılı -> sent_count/loglar tek batch yazımı', async () => {
  const counts = db.prepareAll('SELECT COUNT(*) AS c FROM sms_logs');
  const before = counts[0].c || 0;

  const u = db.prepareExecute(
    "INSERT INTO users (username, password, fullname, role, balance) VALUES (?, '-', 'B', 'user', 100)",
    [`batch_${Date.now()}_${Math.floor(Math.random() * 100000)}`]
  );
  const userId = u.lastInsertRowid;
  const c = db.prepareExecute(
    "INSERT INTO campaigns (user_id, message, sender_id, total_count, credit_per_message, credits_reserved, status) VALUES (?, 'test', 'X', 5, 2, 10, 'queued')",
    [userId]
  );
  const campaignId = c.lastInsertRowid;
  for (let i = 0; i < 5; i++) {
    db.prepareExecute('INSERT INTO campaign_recipients (campaign_id, phone) VALUES (?, ?)', [campaignId, `9055500001${i}`]);
  }
  const campaign = db.prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaignId]);

  const { processCampaign } = require('../src/utils/sender');
  const okSend = async () => ({ success: true, provider: 'mock', providerResponse: {} });
  await processCampaign(campaign, okSend);

  const camp = db.prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaignId]);
  assert.equal(camp.status, 'completed');
  assert.equal(camp.sent_count, 5);
  assert.equal(camp.failed_count, 0);
  assert.equal(camp.credits_used, 10);

  const pending = db.prepareGet("SELECT COUNT(*) AS c FROM campaign_recipients WHERE campaign_id = ? AND status = 'pending'", [campaignId]);
  assert.equal(pending.c, 0);
  const logs = db.prepareGet("SELECT COUNT(*) AS c FROM sms_logs WHERE campaign_id = ? AND status = 'sent'", [campaignId]);
  assert.equal(logs.c, 5);
  assert.equal(db.prepareGet('SELECT COUNT(*) AS c FROM sms_logs').c, before + 5);
});

test('processCampaign: karışık sonuçlar -> sayaçlar, iadeler ve otomatik invalid kaydı doğru', async () => {
  const u = db.prepareExecute(
    "INSERT INTO users (username, password, fullname, role, balance) VALUES (?, '-', 'M', 'user', 20)",
    [`mixed_${Date.now()}_${Math.floor(Math.random() * 100000)}`]
  );
  const userId = u.lastInsertRowid;
  const c = db.prepareExecute(
    "INSERT INTO campaigns (user_id, message, sender_id, total_count, credit_per_message, credits_reserved, status) VALUES (?, 'test', 'X', 4, 2, 8, 'queued')",
    [userId]
  );
  const campaignId = c.lastInsertRowid;
  const phones = ['905550000020', '905550000021', '905550000022', '905550000023'];
  for (const p of phones) db.prepareExecute('INSERT INTO campaign_recipients (campaign_id, phone) VALUES (?, ?)', [campaignId, p]);
  const campaign = db.prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaignId]);

  // 2 başarılı, 1 geçici hata (başarısız+iade), 1 kalıcı "invalid number" (otomatik invalid kaydı)
  let i = 0;
  const sendFn = async () => {
    i++;
    if (i === 1 || i === 2) return { success: true, provider: 'mock' };
    if (i === 3) return { success: false, message: 'gecici ag hatasi', provider: 'textbelt', permanent: false };
    return { success: false, message: 'invalid number', provider: 'textbelt', permanent: true };
  };

  const { processCampaign } = require('../src/utils/sender');
  await processCampaign(campaign, sendFn);

  const camp = db.prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaignId]);
  assert.equal(camp.sent_count, 2);
  assert.equal(camp.failed_count, 2);
  assert.equal(camp.credits_used, 4);

  // İade: 2 başarısız x 2 kredi = 4 kredi geri (20 -> 24)
  const user = db.prepareGet('SELECT balance FROM users WHERE id = ?', [userId]);
  assert.equal(user.balance, 24);
  const refundTx = db.prepareGet("SELECT COUNT(*) AS c FROM balance_transactions WHERE user_id = ? AND type = 'add'", [userId]);
  assert.equal(refundTx.c, 2);

  // Kalıcı invalid numara otomatik kayıt altına alındı (905550000023)
  const inv = db.prepareGet("SELECT reason FROM invalid_numbers WHERE user_id = ? AND phone = '905550000023'", [userId]);
  assert.equal(inv.reason, 'otomatik_tespit');
});

test('cancelCampaign + processCampaign: iptal edilen kampanyada kredi tek kez iade edilir (çift iade regresyonu)', async () => {
  const u = db.prepareExecute(
    "INSERT INTO users (username, password, fullname, role, balance) VALUES (?, '-', 'C', 'user', 0)",
    [`cancel_${Date.now()}_${Math.floor(Math.random() * 100000)}`]
  );
  const userId = u.lastInsertRowid;
  // reserved=10, used=4 -> kalan iade edilecek: 6. Kampanya 'processing' iken iptal senaryosu.
  const c = db.prepareExecute(
    "INSERT INTO campaigns (user_id, message, sender_id, total_count, credit_per_message, credits_reserved, credits_used, status) VALUES (?, 'test', 'X', 5, 2, 10, 4, 'processing')",
    [userId]
  );
  const campaignId = c.lastInsertRowid;
  for (let i = 0; i < 5; i++) {
    db.prepareExecute('INSERT INTO campaign_recipients (campaign_id, phone, status) VALUES (?, ?, ?)', [campaignId, `9055500009${i}`, i < 2 ? 'sent' : 'pending']);
  }

  const { cancelCampaign } = require('../src/utils/campaign');
  const res = cancelCampaign(campaignId, userId);
  assert.equal(res.ok, true);
  assert.equal(res.refund, 6);

  // Worker aynı kampanyayı hâlâ işliyor gibi final handler'a ulaşır: ikinci kez iade ETMEMELİ.
  const campaign = db.prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaignId]);
  const { processCampaign } = require('../src/utils/sender');
  await processCampaign(campaign, async () => ({ success: true, provider: 'mock' }));

  const user = db.prepareGet('SELECT balance FROM users WHERE id = ?', [userId]);
  assert.equal(user.balance, 6); // sadece tek iade (12 değil)
  const refundTx = db.prepareGet("SELECT COUNT(*) AS c FROM balance_transactions WHERE user_id = ? AND type = 'add'", [userId]);
  assert.equal(refundTx.c, 1);
  const camp = db.prepareGet('SELECT status FROM campaigns WHERE id = ?', [campaignId]);
  assert.equal(camp.status, 'cancelled');
});

test('tick: iki bekleyen kampanya paralel işlenir (CAMPAIGN_CONCURRENCY)', async () => {
  const u = db.prepareExecute(
    "INSERT INTO users (username, password, fullname, role, balance) VALUES (?, '-', 'T2', 'user', 20)",
    [`tick2_${Date.now()}_${Math.floor(Math.random() * 100000)}`]
  );
  const userId = u.lastInsertRowid;

  const c1 = db.prepareExecute(
    "INSERT INTO campaigns (user_id, message, sender_id, total_count, credit_per_message, credits_reserved, status) VALUES (?, 't1', 'X', 2, 1, 2, 'queued')",
    [userId]
  );
  const c2 = db.prepareExecute(
    "INSERT INTO campaigns (user_id, message, sender_id, total_count, credit_per_message, credits_reserved, status) VALUES (?, 't2', 'X', 2, 1, 2, 'queued')",
    [userId]
  );
  for (const id of [c1.lastInsertRowid, c2.lastInsertRowid]) {
    db.prepareExecute('INSERT INTO campaign_recipients (campaign_id, phone) VALUES (?, ?)', [id, '905550000030']);
    db.prepareExecute('INSERT INTO campaign_recipients (campaign_id, phone) VALUES (?, ?)', [id, '905550000031']);
  }

  process.env.SMS_PROVIDER = 'mock';
  const { tick } = require('../src/utils/sender');
  try {
    await tick();
  } finally {
    delete process.env.SMS_PROVIDER;
  }

  const s1 = db.prepareGet('SELECT status FROM campaigns WHERE id = ?', [c1.lastInsertRowid]);
  const s2 = db.prepareGet('SELECT status FROM campaigns WHERE id = ?', [c2.lastInsertRowid]);
  assert.equal(s1.status, 'completed');
  assert.equal(s2.status, 'completed');
});
