// API anahtarı yetki modeli (scope) + günlük kredi kotası + webhook JSON doğrulama +
// kırık rıza alias'ının kaldırılmasının HTTP seviyesi testleri. Geçici DB + yalın express app.
process.env.DB_PATH = `/tmp/sms_apikey_test_${process.pid}.db`;
process.env.SMS_PROVIDER = 'mock';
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
const otpRoutes = require('../src/routes/otp');
const integrationsRoutes = require('../src/routes/integrations');
const consentRoutes = require('../src/routes/consent');
const reportsRoutes = require('../src/routes/reports');
const { notFound, errorHandler } = require('../src/middleware/error');

let server;
let base;

test.before(async () => {
  await db.initDB();
  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/auth', authRoutes);
  app.use('/api/sms/otp', otpRoutes);
  app.use('/api/sms/consent', consentRoutes);
  app.use('/api/sms/reports', reportsRoutes);
  app.use('/api/sms', smsRoutes);
  app.use('/api/users', userRoutes);
  app.use('/api/integrations', integrationsRoutes);
  app.use(notFound);
  app.use(errorHandler);
  server = app.listen(0, () => {
    base = `http://127.0.0.1:${server.address().port}`;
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

async function api(method, path, body, token) {
  const headers = {};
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

function loginAs(username, password) {
  return api('POST', '/api/auth/login', { username, password });
}

test('API anahtarı: yönetici anahtar oluşturur, beklenen alanları döndürür', async () => {
  const admin = await loginAs('admin', 'admin123');
  const created = await api('POST', '/api/integrations/keys', { name: 'otp-only' }, admin.data.token);
  assert.equal(created.status, 201);
  assert.ok(created.data.key);
  assert.equal(created.data.scopes, 'send,otp,reports,consent'); // varsayılan tüm yetkiler
  assert.equal(created.data.dailyCreditCap, 0);
});

test('API anahtarı: yetkisiz kullanıcı anahtar oluşturamaz', async () => {
  const admin = await loginAs('admin', 'admin123');
  const user = await api('POST', '/api/users', { username: 'normal1', password: 'pass12345', fullname: 'Normal Kisi' }, admin.data.token);
  assert.ok(user.status === 201 || user.status === 200, 'kullanıcı oluşmalı');
  const u = await loginAs('normal1', 'pass12345');
  const created = await api('POST', '/api/integrations/keys', { name: 'yetkisiz' }, u.data.token);
  assert.equal(created.status, 403);
});

test('API anahtarı scope kısıtlaması: yalnız otp yetkisiye send/rapor 403, otp çalışır', async () => {
  const admin = await loginAs('admin', 'admin123');
  const created = await api(
    'POST', '/api/integrations/keys',
    { name: 'sadece-otp', scopes: 'otp', daily_credit_cap: 0 },
    admin.data.token
  );
  assert.equal(created.status, 201);
  const key = created.data.key;

  // Kampanya gönderimi: 'send' yetkisi yok → 403
  const send = await api('POST', '/api/sms/send', {
    recipients: [{ phone: '+905555500200', fullname: 'X' }],
    message: 'deneme',
  }, key);
  assert.equal(send.status, 403);
  assert.match(send.data.error || '', /send/);

  // Rapor: 'reports' yetkisi yok → 403
  const rep = await api('GET', '/api/sms/reports/overview', null, key);
  assert.equal(rep.status, 403);

  // OTP: 'otp' yetkisi var → çalışır (mock sağlayıcı)
  const otp = await api('POST', '/api/sms/otp/send', { phone: '05551112233', purpose: 'register' }, key);
  assert.equal(otp.status, 200);
  assert.equal(otp.data.ok, true);
});

test('API anahtarı: reports scope verilirse rapor okunabilir', async () => {
  const admin = await loginAs('admin', 'admin123');
  const created = await api(
    'POST', '/api/integrations/keys',
    { name: 'rapor-okur', scopes: 'otp,reports', daily_credit_cap: 0 },
    admin.data.token
  );
  const key = created.data.key;
  const rep = await api('GET', '/api/sms/reports/overview', null, key);
  assert.equal(rep.status, 200);
  assert.ok(rep.data.totals);
});

test('kota: günlük kredi kotası aşılırsa gönderim 429 döner', async () => {
  const admin = await loginAs('admin', 'admin123');
  // Her SMS 1 kredi (varsayılan sms_per_credit=1); kota 1 kredi/gün.
  const created = await api(
    'POST', '/api/integrations/keys',
    { name: 'kotali', scopes: 'send', daily_credit_cap: 1 },
    admin.data.token
  );
  assert.equal(created.status, 201);
  const key = created.data.key;

  const ok = await api('POST', '/api/sms/send', {
    recipients: [{ phone: '+905555500201' }],
    message: 'kota testi',
  }, key);
  assert.equal(ok.status, 202, 'ilk gönderim kotanın içinde olmalı');

  const over = await api('POST', '/api/sms/send', {
    recipients: [{ phone: '+905555500202' }, { phone: '+905555500203' }],
    message: 'kota asimi',
  }, key);
  assert.equal(over.status, 429);
  assert.match(over.data.error || '', /kota/);
  assert.equal(over.data.remaining, 0);
});

test('webhook: segment için geçersiz JSON hedefle oluşturma 400 döner', async () => {
  const admin = await loginAs('admin', 'admin123');
  const bad = await api('POST', '/api/integrations/webhooks', {
    name: 'bozuk-json',
    target_type: 'segment',
    target_value: 'bu json degil{',
    message: 'mesaj',
  }, admin.data.token);
  assert.equal(bad.status, 400);

  const good = await api('POST', '/api/integrations/webhooks', {
    name: 'duzgun-json',
    target_type: 'segment',
    target_value: '{"group":"VIP"}',
    message: 'mesaj',
  }, admin.data.token);
  assert.equal(good.status, 201);
  assert.ok(good.data.secret);
});

test('ıza: eski /consent alias kaldırıldı (404), asıl uç çalışır', async () => {
  const admin = await loginAs('admin', 'admin123');
  const alias = await api('POST', '/api/sms/consent/consent', { phone: '05551114455', consent: 1, channel: 'web' }, admin.data.token);
  assert.equal(alias.status, 404, 'alias çoktan çökmüş kodla çalışmaz; artık 404 vermeli');

  const main = await api('POST', '/api/sms/consent', { phone: '05551114455', consent: 1, channel: 'web' }, admin.data.token);
  assert.equal(main.status, 201);
});