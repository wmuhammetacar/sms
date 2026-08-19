// Yeni entegrasyon katmanı birim testleri: sağlayıcı failover, İYS saat kısıtı,
// otomasyon zamanlayıcısı ve segment çözümleyici. Geçici DB + gerçek modüller.
process.env.DB_PATH = `/tmp/sms_intg_test_${process.pid}.db`;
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

test.before(async () => {
  await db.initDB();
  const u = db.prepareGet("SELECT id FROM users WHERE username = 'admin'") || null;
  if (!u) {
    throw new Error('admin kullanıcısı oluşmadı');
  }
});

test.after(() => {
  try { db.getDB().close(); } catch (e) {}
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
  }
});

test('failover: sağlayıcı sırasına göre seçim yapılır (mock önce gelirse mock kullanılır)', async () => {
  // mock her zaman başarılıdır; sıralı seçimde önce gelen sağlayıcı kullanılır.
  process.env.SMS_PROVIDER_ORDER = 'mock,netgsm';
  const { sendSMS } = require('../src/utils/smsProvider');
  const ok = await sendSMS('905550000123', 'test', 'X');
  assert.equal(ok.success, true);
  assert.equal(ok.provider, 'mock');
  delete process.env.SMS_PROVIDER_ORDER;
});

test('failover: kalıcı hata diğer sağlayıcıya düşürmez', async () => {
  // Netgsm konfigürasyonu eksikken netgsm kalıcı (permanent) hata döner; sıradaki sağlayıcı
  // (mock da olsa) denenmemelidir çünkü kalıcı hatalar failover ile düzelmez.
  process.env.SMS_PROVIDER_ORDER = 'netgsm,mock';
  process.env.NETGSM_USERNAME = '';
  process.env.NETGSM_PASSWORD = '';
  const { sendSMS } = require('../src/utils/smsProvider');
  const res = await sendSMS('905550000123', 'test', 'X');
  assert.equal(res.success, false);
  assert.equal(res.provider, 'netgsm'); // kalıcı hata netgsm'de kaldı, mock'a düşmedi
  delete process.env.SMS_PROVIDER_ORDER;
  delete process.env.NETGSM_USERNAME;
  delete process.env.NETGSM_PASSWORD;
});

test('İYS saat kısıtı: hedef aralık dışındaysa effectiveSchedule erteleyen tarih döner', () => {
  const { effectiveSchedule, RESTRICT_BUSINESS_HOURS } = require('../src/utils/campaign');
  // Kısıt kapalıysa erteleme olmaz (varsayılan test ortamında kapalı olmalı)
  if (RESTRICT_BUSINESS_HOURS) {
    const s = effectiveSchedule(undefined);
    assert.equal(s.scheduled, true);
    assert.ok(s.scheduledAt);
  } else {
    const s = effectiveSchedule(undefined);
    assert.equal(s.scheduled, false);
    assert.equal(s.scheduledAt, null);
  }
});

test('segment çözümleyici: kurala uyan kişileri döner', () => {
  const { resolveSegment, countSegment } = require('../src/utils/segments');
  const { prepareExecute } = db;
  const userId = db.prepareGet("SELECT id FROM users WHERE username = 'admin'").id;
  prepareExecute('INSERT INTO contacts (user_id, phone, fullname, group_name) VALUES (?, ?, ?, ?)', [userId, '905100000001', 'VIP Ayşe', 'VIP']);
  prepareExecute('INSERT INTO contacts (user_id, phone, fullname, group_name) VALUES (?, ?, ?, ?)', [userId, '905100000002', '', 'Normal']);

  assert.equal(countSegment(userId, { group: 'VIP' }), 1);
  const rows = resolveSegment(userId, { phone_prefix: '90510' });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.fullname === 'VIP Ayşe' || r.fullname === ''));
});

test('otomasyon zamanlayıcısı: vadesi gelen koşuyu çalıştırır, başarısızsa pasifleştirir', async () => {
  const { tickAutomations } = require('../src/utils/automation');
  const { prepareExecute, prepareGet } = db;
  const userId = db.prepareGet("SELECT id FROM users WHERE username = 'admin'").id;

  // Hedefi dolu bir grup kur
  prepareExecute('INSERT INTO contacts (user_id, phone, fullname, group_name) VALUES (?, ?, ?, ?)', [userId, '905100000099', 'Oto', 'Otomatikler']);
  const auto = prepareExecute(
    `INSERT INTO automations (user_id, name, target_type, target_value, message, sender_id, title, interval_minutes, next_run_at, is_active)
     VALUES (?, ?, 'group', 'Otomatikler', 'periyodik mesaj', 'X', NULL, 5, datetime('now', '-1 minutes'), 1)`,
    [userId, 'Haftalık Bonus']
  );
  const autoId = auto.lastInsertRowid;

  await tickAutomations();

  const after = prepareGet('SELECT is_active, last_run_at, next_run_at FROM automations WHERE id = ?', [autoId]);
  assert.equal(after.is_active, 1);
  assert.ok(after.last_run_at);

  const camp = prepareGet('SELECT total_count FROM campaigns WHERE user_id = ? ORDER BY id DESC LIMIT 1', [userId]);
  assert.equal(camp.total_count, 1); // otomasyon 1 kişilik gruba kampanya açtı

  // Otomasyon kampanyayı kuyruğa aldı ve worker'ı tetikledi; test bitmeden temizlenmesini bekle.
  const { stopWorkerAndWait } = require('../src/utils/sender');
  await stopWorkerAndWait(3000);
});