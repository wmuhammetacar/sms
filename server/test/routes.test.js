// Route entegrasyon testleri: yeni uç noktalar (delivery webhook, kampanya detay/alıcılar,
// kişi düzenleme). Geçici DB + geçici HTTP sunucusu kullanır, gerçek sms_panel.db'ye dokunmaz.
process.env.DB_PATH = `/tmp/sms_routes_test_${process.pid}.db`;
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
const express = require('express');
const authRoutes = require('../src/routes/auth');
const smsRoutes = require('../src/routes/sms');
const userRoutes = require('../src/routes/users');
const deliveryRoutes = require('../src/routes/delivery');
const otpRoutes = require('../src/routes/otp');
const integrationsRoutes = require('../src/routes/integrations');
const consentRoutes = require('../src/routes/consent');
const reportsRoutes = require('../src/routes/reports');
const { notFound, errorHandler } = require('../src/middleware/error');

let server;
let base;

test.before(async () => {
  await db.initDB();
  // index.js'i değil, aynı kurulumu yalın express uygulamasıyla bağlarız
  // (index.js'i require etmek gerçek sunucu + worker başlatır, testi asar).
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/auth', authRoutes);
  // index.js'teki sırayla: delivery, otp, consent, reports /api/sms'ten önce gelir
  // (sms router'ının scope middleware'i alt yolları gölgelemesin).
  app.use('/api/sms/delivery', deliveryRoutes);
  app.use('/api/sms/otp', otpRoutes);
  app.use('/api/sms/consent', consentRoutes);
  app.use('/api/sms/reports', reportsRoutes);
  app.use('/api/sms', smsRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/integrations', integrationsRoutes);
  app.use(notFound);
  app.use(errorHandler);
  server = app.listen(0, () => {
    const { port } = server.address();
    base = `http://127.0.0.1:${port}`;
  });
  await new Promise((r) => server.once('listening', r));
});

test.after(() => {
  return new Promise((resolve) => {
    server.close(() => {
      try { db.getDB()?.close(); } catch (e) {}
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
      }
      resolve();
    });
  });
});

async function api(method, path, body, token, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body && method !== 'GET') headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, {
    method,
    headers,
    body: body && method !== 'GET' ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (e) {}
  return { status: res.status, data: json };
}

test('login: kullanıcı girişi token döndürür', async () => {
  const r = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  assert.equal(r.status, 200);
  assert.ok(r.data.token);
  assert.equal(r.data.user.role, 'admin');
});

test('kampanya oluştur + detay + alıcılar uç noktaları', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;

  const send = await api('POST', '/api/sms/send', {
    recipients: [{ phone: '+905555500001', fullname: 'Ahmet Yılmaz' }],
    message: 'test mesajı',
    title: 'TDK',
  }, token);
  assert.equal(send.status, 202);
  assert.ok(send.data.campaignId);

  const cid = send.data.campaignId;

  const detail = await api('GET', `/api/sms/campaigns/${cid}`, null, token);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.total_count, 1);
  assert.ok(['queued', 'processing', 'scheduled', 'completed'].includes(detail.data.status));

  const rec = await api('GET', `/api/sms/campaigns/${cid}/recipients`, null, token);
  assert.equal(rec.status, 200);
  assert.equal(rec.data.total, 1);
  assert.equal(rec.data.recipients[0].fullname, 'Ahmet Yılmaz');

  const notFound = await api('GET', '/api/sms/campaigns/999999/recipients', null, token);
  assert.equal(notFound.status, 404);
});

test('kişi düzenleme (PUT /sms/contacts/:id): ekle, güncelle, düğün kontrolü', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;

  const add = await api('POST', '/api/sms/contacts', { phone: '05555550002', fullname: 'Önceki Ad' }, token);
  assert.equal(add.status, 201);
  const id = add.data.id;

  const upd = await api('PUT', `/api/sms/contacts/${id}`, { fullname: 'Yeni Ad', group_name: 'VIP' }, token);
  assert.equal(upd.status, 200);
  assert.equal(upd.data.fullname, 'Yeni Ad');
  assert.equal(upd.data.group_name, 'VIP');

  const list = await api('GET', '/api/sms/contacts?search=Yeni', null, token);
  assert.equal(list.data.total, 1);
  assert.equal(list.data.contacts[0].fullname, 'Yeni Ad');
  assert.equal(list.data.contacts[0].group_name, 'VIP');

  const dup = await api('PUT', `/api/sms/contacts/${id}`, { phone: '05555550002' }, token);
  assert.equal(dup.status, 200); // aynı numarayla güncelleme çakışma değildir

  // Başka bir kişinin numarasına geçirmek 409 olmalı
  const second = await api('POST', '/api/sms/contacts', { phone: '05555552000', fullname: 'Diğer' }, token);
  assert.equal(second.status, 201);
  const takeover = await api('PUT', `/api/sms/contacts/${id}`, { phone: '05555552000' }, token);
  assert.equal(takeover.status, 409);

  const badPhone = await api('PUT', `/api/sms/contacts/${id}`, { phone: 'abc' }, token);
  assert.equal(badPhone.status, 400);

  const nf = await api('PUT', '/api/sms/contacts/999999', { fullname: 'X' }, token);
  assert.equal(nf.status, 404);
});

test('idempotency: aynı Idempotency-Key ile ikinci istek yeni kampanya açmaz, çifte ücretlenmez', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;
  const key = `idem_${Date.now()}`;

  const send = {
    recipients: [{ phone: '+905555500050' }, { phone: '+905555500051' }],
    message: 'idempotency test',
  };

  // Admin bakiyesini yükselt (yeterli kredi olsun)
  db.prepareExecute('UPDATE users SET balance = balance + 1000 WHERE username = ?', ['admin']);

  const first = await api('POST', '/api/sms/send', send, token, { 'Idempotency-Key': key });
  assert.equal(first.status, 202);
  assert.ok(first.data.campaignId);

  const second = await api('POST', '/api/sms/send', send, token, { 'Idempotency-Key': key });
  assert.equal(second.status, 200);
  assert.equal(second.data.idempotent, true);
  assert.equal(second.data.campaignId, first.data.campaignId);

  // Tek kampanya oluşmalı, bakiye yalnızca bir kez düşmüş olmalı
  const rows = db.prepareAll('SELECT COUNT(*) AS c FROM idempotency_keys WHERE user_id = ? AND key = ?', [db.prepareGet("SELECT id FROM users WHERE username = 'admin'").id, key]);
  assert.equal(rows[0].c, 1);
});

test('scheduledAt: geçmiş tarih hemen gönderilir, ileriki tarih scheduled olur', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;

  const future = await api('POST', '/api/sms/send', {
    recipients: [{ phone: '+905555500060' }],
    message: 'zamanlı test',
    scheduledAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  }, token);
  assert.equal(future.status, 202);
  assert.equal(future.data.status, 'scheduled');

  const past = await api('POST', '/api/sms/send', {
    recipients: [{ phone: '+905555500061' }],
    message: 'hemen test',
    scheduledAt: new Date(Date.now() - 1000).toISOString(),
  }, token);
  assert.equal(past.status, 202);
  assert.equal(past.data.status, 'queued');
});

test('delivery webhook (POST /api/sms/delivery): form-encoded callback sms_logs durumunu günceller', async () => {  const sid = `SMTEST${Date.now()}`;
  const user = db.prepareGet("SELECT id FROM users WHERE username = 'admin'");
  db.prepareExecute(
    "INSERT INTO sms_logs (user_id, recipient, message, provider, status, provider_response) VALUES (?, '905555500003', 'x', 'twilio', 'sent', ?)",
    [user.id, JSON.stringify({ sid, status: 'sent' })]
  );

  const form = new URLSearchParams({ MessageSid: sid, MessageStatus: 'delivered', NumSegments: '2' }).toString();
  const res = await fetch(base + '/api/sms/delivery', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.equal(json.updated, 1);

  const log = db.prepareGet('SELECT status, provider_response FROM sms_logs WHERE recipient = ?', ['905555500003']);
  assert.equal(log.status, 'delivered');
  const parsed = JSON.parse(log.provider_response);
  assert.equal(parsed.delivery_status, 'delivered');
  assert.equal(parsed.num_segments, 2);

  // Ara durum (queued): güncellenmemeli
  const sid2 = `SMTMP${Date.now()}`;
  db.prepareExecute(
    "INSERT INTO sms_logs (user_id, recipient, message, provider, status, provider_response) VALUES (?, '905555500004', 'x', 'twilio', 'sent', ?)",
    [user.id, JSON.stringify({ sid: sid2, status: 'sent' })]
  );
  const form2 = new URLSearchParams({ MessageSid: sid2, MessageStatus: 'queued' }).toString();
  const res2 = await fetch(base + '/api/sms/delivery', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form2,
  });
  const json2 = await res2.json();
  assert.equal(json2.ok, true);

  const log2 = db.prepareGet('SELECT status FROM sms_logs WHERE recipient = ?', ['905555500004']);
  assert.equal(log2.status, 'sent');

  // Eksik alan: 400
  const bad = await api('POST', '/api/sms/delivery', { MessageSid: sid });
  assert.equal(bad.status, 400);
});

test('send/group: rehber grubundan toplu gönderim, KVKK filtresi ve idempotency', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;
  db.prepareExecute('UPDATE users SET balance = balance + 10000 WHERE username = ?', ['admin']);
  const admin = db.prepareGet("SELECT id FROM users WHERE username = 'admin'");

  // 'Kara Cuma' grubuna 5 kişi ekle; 1'i opt-out, 1'i invalid listesinde olsun
  await api('POST', '/api/sms/contacts/bulk', {
    contacts: [
      { phone: '05310000001', fullname: 'A', group_name: 'Kara Cuma' },
      { phone: '05310000002', fullname: 'B', group_name: 'Kara Cuma' },
      { phone: '05310000003', fullname: 'C', group_name: 'Kara Cuma' },
      { phone: '05310000004', fullname: 'D', group_name: 'Kara Cuma' },
      { phone: '05310000005', fullname: 'E', group_name: 'Kara Cuma' },
      { phone: '05310000099', fullname: 'Diğer', group_name: 'Yaz Kampanyası' },
    ],
  }, token);

  // opt-out (C) + invalid (D) → gönderimde atlanmalı
  await api('POST', '/api/sms/opt-outs', { phone: '05310000003' }, token);
  await api('POST', '/api/sms/invalid-numbers', { phone: '05310000004' }, token);

  const send = await api('POST', '/api/sms/send/group', {
    group: 'Kara Cuma',
    message: 'Kara Cuma indirimi bugün başladı, kaçırma!',
    title: 'Kara Cuma',
  }, token);
  assert.equal(send.status, 202);
  assert.equal(send.data.totalQueued, 3);           // 5 - 1 opt-out - 1 invalid
  assert.equal(send.data.blockedCount, 1);
  assert.equal(send.data.invalidSkipped, 1);
  assert.ok(send.data.campaignId);

  const cid = send.data.campaignId;
  const det = await api('GET', `/api/sms/campaigns/${cid}`, null, token);
  assert.equal(det.status, 200);
  assert.equal(det.data.total_count, 3);

  const recs = await api('GET', `/api/sms/campaigns/${cid}/recipients?page=1&limit=50`, null, token);
  assert.equal(recs.data.total, 3);
  const phones = recs.data.recipients.map((r) => r.phone).sort();
  assert.deepEqual(phones, ['905310000001', '905310000002', '905310000005']);

  // Filtresiz (tüm rehber) gönderim
  const allSend = await api('POST', '/api/sms/send/group', {
    message: 'Tüm rehbere özel mesaj',
  }, token);
  assert.equal(allSend.status, 202);
  // 6 kişi - bu gruba özel olmayanlarla; yeni eklenen 'Diğer' hariç hepsi zaten kullanılıyor.
  // (7 kişi kayıtlıdır: 5 Kara Cuma + 1 Yaz + önceki testlerden eklenenler. totalQueued >= 3 olmalı)
  assert.ok(allSend.data.totalQueued >= 3);

  // Var olmayan grup → 400
  const noGroup = await api('POST', '/api/sms/send/group', { group: 'Yok Boyle', message: 'x' }, token);
  assert.equal(noGroup.status, 400);

  // Tümü filtrelenen durum: yalnız C ve D'yi gönder dersen opt-out+invalid → 400
  const bulkOnly = await api('POST', '/api/sms/contacts/bulk', {
    contacts: [
      { phone: '05320000001', fullname: 'Sadece Opt', group_name: 'Hepsi Engelli' },
      { phone: '05320000002', fullname: 'Sadece Inv', group_name: 'Hepsi Engelli' },
    ],
  }, token);
  assert.equal(bulkOnly.status, 200);
  await api('POST', '/api/sms/opt-outs', { phone: '05320000001' }, token);
  await api('POST', '/api/sms/invalid-numbers', { phone: '05320000002' }, token);
  const allFiltered = await api('POST', '/api/sms/send/group', { group: 'Hepsi Engelli', message: 'x' }, token);
  assert.equal(allFiltered.status, 400);
  assert.equal(allFiltered.data.invalidSkipped, 1);

  // Idempotency: aynı anahtar ikinci istekte yeni kampanya açmaz
  const key = `group_idem_${Date.now()}`;
  const groupSend = () => api('POST', '/api/sms/send/group', {
    group: 'Yaz Kampanyası',
    message: 'idem',
  }, token, { 'Idempotency-Key': key });
  const g1 = await groupSend();
  const g2 = await groupSend();
  assert.equal(g1.status, 202);
  assert.equal(g2.status, 200);
  assert.equal(g2.data.campaignId, g1.data.campaignId);

  // 'Yaz Kampanyası' grubu tek kişilik (05310000099 aktif kişi) — artık o da gönderilmiş olabilir
  assert.equal(g2.data.totalQueued, g1.data.totalQueued);

  // İzolasyon: bu testin invalid_numbers'a eklediği kayıtları sil (sonraki testler sayım yapıyor)
  for (const p of ['905310000004', '905320000002']) {
    db.prepareExecute('DELETE FROM invalid_numbers WHERE user_id = ? AND phone = ?', [admin.id, p]);
  }
});

test('invalid-numbers: ekle / listele / sil / gönderimde otomatik atla', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;

  // Manuel ekle
  const add = await api('POST', '/api/sms/invalid-numbers', { phone: '05555559999' }, token);
  assert.equal(add.status, 201);
  assert.equal(add.data.phone, '905555559999');

  const add2 = await api('POST', '/api/sms/invalid-numbers', { phone: '05555558888' }, token);
  assert.equal(add2.status, 201);

  // Listele
  const list = await api('GET', '/api/sms/invalid-numbers', null, token);
  assert.equal(list.status, 200);
  assert.equal(list.data.total, 2);
  assert.equal(list.data.invalidNumbers.length, 2);

  // Toplu ekle (bulk)
  const bulk = await api('POST', '/api/sms/invalid-numbers/bulk', { numbers: ['05333334444', '05444445555', '05333334444'] }, token);
  assert.equal(bulk.status, 201);
  assert.equal(bulk.data.inserted, 3);
  const list2 = await api('GET', '/api/sms/invalid-numbers', null, token);
  assert.equal(list2.data.total, 4);

  // Sil
  const first = list.data.invalidNumbers[0];
  const del = await api('DELETE', `/api/sms/invalid-numbers/${first.id}`, null, token);
  assert.equal(del.status, 200);
  const list3 = await api('GET', '/api/sms/invalid-numbers', null, token);
  assert.equal(list3.data.total, 3);

  // Gönderimde otomatik atlama: tek geçerli + bir geçersiz numara gönder
  await api('POST', '/api/sms/invalid-numbers', { phone: '05555557777' }, token);
  const send = await api('POST', '/api/sms/send', {
    recipients: [{ phone: '+905555557777' }, { phone: '+905555500099' }],
    message: 'filtre testi',
  }, token);
  assert.equal(send.status, 202);
  assert.equal(send.data.totalQueued, 1);      // geçersiz olan atlandı
  assert.equal(send.data.invalidSkipped, 1);
});

test('OTP: kod gönder, doğru/yanlış doğrulama, tek kullanımlık ve cooldown', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;
  db.prepareExecute('UPDATE users SET balance = balance + 1000 WHERE username = ?', ['admin']);

  const sendRes = await api('POST', '/api/sms/otp/send', { phone: '05551234455' }, token);
  assert.equal(sendRes.status, 200);
  assert.ok(sendRes.data.ok === true);

  const row = db.prepareGet("SELECT code_hash FROM otp_codes WHERE phone = '905551234455' ORDER BY id DESC LIMIT 1");
  assert.ok(row && /^[0-9a-f]{64}$/.test(row.code_hash)); // sha256 özeti, düz metin DEĞİL

  // Beyaz kutu: bilinen bir kodu doğrudan hash'leyerek aktif kod kaydı oluştur, doğrula.
  const crypto = require('crypto');
  const user = db.prepareGet("SELECT id FROM users WHERE username = 'admin'");
  const knownCode = '123456';
  const exp = new Date(Date.now() + 600000).toISOString().slice(0, 19).replace('T', ' ');
  db.prepareExecute(
    'INSERT INTO otp_codes (user_id, phone, code_hash, purpose, expires_at, attempts, used) VALUES (?, ?, ?, ?, ?, 0, 0)',
    [user.id, '905551234567', crypto.createHash('sha256').update(knownCode).digest('hex'), 'verify_test', exp]
  );

  const wrong = await api('POST', '/api/sms/otp/verify', { phone: '05551234567', code: '000000', purpose: 'verify_test' }, token);
  assert.equal(wrong.status, 400);
  assert.equal(wrong.data.verified, false);

  const right = await api('POST', '/api/sms/otp/verify', { phone: '05551234567', code: knownCode, purpose: 'verify_test' }, token);
  assert.equal(right.status, 200);
  assert.equal(right.data.verified, true);

  // Tek kullanımlık: aynı kod ikinci kez kullanamaz
  const reuse = await api('POST', '/api/sms/otp/verify', { phone: '05551234567', code: knownCode, purpose: 'verify_test' }, token);
  assert.equal(reuse.status, 400);

  // Cooldown: kısa süre içinde ikinci gönderim 429
  const send2 = await api('POST', '/api/sms/otp/send', { phone: '05551234455' }, token);
  assert.equal(send2.status, 429);
});

test('API anahtarı: oluştur, listele, dış sistem gibi kullan (JWT yerine), iptal', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;

  const created = await api('POST', '/api/integrations/keys', { name: 'Bahis Sistemi' }, token);
  assert.equal(created.status, 201);
  assert.ok(created.data.key);
  assert.ok(created.data.key.includes('_'));

  const list = await api('GET', '/api/integrations/keys', null, token);
  assert.equal(list.status, 200);
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].name, 'Bahis Sistemi');
  assert.ok(!list.data[0].key); // tam anahtar listelenmez

  // Anahtar ile gezinti (JWT yok): /api/sms/history kimliksiz değil; anahtarla çağrılır
  const keyAuth = { Authorization: `Bearer ${created.data.key}` };
  const hist = await api('GET', '/api/sms/history', null, null, keyAuth);
  assert.equal(hist.status, 200);

  // Anahtarla send/group gibi işlemler de yapılabilmeli
  db.prepareExecute('UPDATE users SET balance = balance + 1000 WHERE username = ?', ['admin']);
  await api('POST', '/api/sms/contacts/bulk', { contacts: [{ phone: '05319990001', fullname: 'Hedef', group_name: 'Ent' }] }, token);
  const groupSend = await api('POST', '/api/sms/send/group', { group: 'Ent', message: 'Hook testi' }, null, keyAuth);
  assert.equal(groupSend.status, 202);

  const revoke = await api('POST', `/api/integrations/keys/${created.data.id}/revoke`, null, token);
  assert.equal(revoke.status, 200);
  const after = await api('GET', '/api/integrations/keys', null, token);
  assert.equal(after.data[0].is_active, 0);
});

test('webhook: oluştur (secret döner), trigger et, yanlış secret 401', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;
  db.prepareExecute('UPDATE users SET balance = balance + 5000 WHERE username = ?', ['admin']);
  await api('POST', '/api/sms/contacts/bulk', { contacts: [{ phone: '05312220001', fullname: 'W1', group_name: 'HookGrup' }] }, token);

  const created = await api('POST', '/api/integrations/webhooks', {
    name: 'Yeni Bahis Uyarısı',
    target_type: 'group',
    target_value: 'HookGrup',
    message: 'Yeni oran: {ad} bonusu',
    sender_id: 'X',
  }, token);
  assert.equal(created.status, 201);
  assert.ok(created.data.secret);

  const badSecret = await api('POST', `/api/integrations/hooks/${created.data.id}/trigger`, { message: 'x' }, null, { 'X-Hook-Secret': 'YANLIS' });
  assert.equal(badSecret.status, 401);

  const hookHeaders = { 'X-Hook-Secret': created.data.secret };
  const triggered = await api('POST', `/api/integrations/hooks/${created.data.id}/trigger`, {}, null, hookHeaders);
  assert.equal(triggered.status, 202);
  assert.equal(triggered.data.totalQueued, 1);
  assert.ok(triggered.data.campaignId);

  // Idempotency anahtarı tekrar tetikte çifte kampanya açmamalı
  const key = `hook_idem_${Date.now()}`;
  const h1 = await api('POST', `/api/integrations/hooks/${created.data.id}/trigger`, {}, null, { ...hookHeaders, 'Idempotency-Key': key });
  const h2 = await api('POST', `/api/integrations/hooks/${created.data.id}/trigger`, {}, null, { ...hookHeaders, 'Idempotency-Key': key });
  assert.equal(h1.status, 202);
  assert.equal(h2.status, 200);
  assert.equal(h2.data.campaignId, h1.data.campaignId);
});

test('segmentler: oluştur (kural), say, gönder, sil; kural boşsa 400', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;
  db.prepareExecute('UPDATE users SET balance = balance + 5000 WHERE username = ?', ['admin']);

  // Rehbere iki kişi ekle (biri segment grubunda; ad özgün: testler arası çakışma olmasın)
  const gname = `Seg${Date.now() % 100000}`;
  await api('POST', '/api/sms/contacts/bulk', {
    contacts: [
      { phone: '05313330001', fullname: 'Ali', group_name: gname },
      { phone: '05313330002', fullname: 'Veli', group_name: 'Normal' },
    ],
  }, token);

  const create = await api('POST', '/api/sms/segments', { name: 'Segment Müşteriler', group: gname }, token);
  assert.equal(create.status, 201);
  assert.equal(create.data.count, 1);
  const segId = create.data.id;

  const listSeg = await api('GET', '/api/sms/segments', null, token);
  assert.equal(listSeg.data.length, 1);

  const count = await api('POST', '/api/sms/segments/count', { group: gname }, token);
  assert.equal(count.data.count, 1);

  const send = await api('POST', '/api/sms/send/segment', { segmentId: segId, message: 'VIP fırsatı' }, token);
  assert.equal(send.status, 202);
  assert.equal(send.data.totalQueued, 1);

  // Kural verilmeden gönderim 400
  const noRules = await api('POST', '/api/sms/send/segment', { message: 'x' }, token);
  assert.equal(noRules.status, 400);

  const del = await api('DELETE', `/api/sms/segments/${segId}`, null, token);
  assert.equal(del.status, 200);
});

test('rıza: opt-in kaydı / opt-out otomatik log, consent listesi', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;

  const optout = await api('POST', '/api/sms/opt-outs', { phone: '05551118888' }, token);
  assert.equal(optout.status, 201);
  const log = db.prepareGet("SELECT * FROM consent_logs WHERE phone = '905551118888' ORDER BY id DESC LIMIT 1");
  assert.ok(log && log.consent === 0);

  const optin = await api('POST', '/api/sms/consent', { phone: '05551118888', consent: 1, channel: 'web' }, token);
  assert.equal(optin.status, 201);
  const optOutRow = db.prepareGet("SELECT id FROM opt_outs WHERE user_id = ? AND phone = '905551118888'", [db.prepareGet("SELECT id FROM users WHERE username='admin'").id]);
  assert.ok(!optOutRow); // opt-in kişiyi opt-out listesinden çıkardı

  const list = await api('GET', '/api/sms/consent', null, token);
  assert.equal(list.data.total >= 2, true);
});

test('raporlar: overview sağlayıcı/maliyet/günlük özeti döndürür', async () => {
  const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
  const token = login.data.token;

  const report = await api('GET', '/api/sms/reports/overview', null, token);
  assert.equal(report.status, 200);
  assert.ok(report.data.totals);
  assert.ok(Array.isArray(report.data.providers));
  assert.equal(report.data.daily.length, 30);
  assert.ok(Array.isArray(report.data.topCampaigns));
});