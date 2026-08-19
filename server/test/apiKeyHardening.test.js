// F1-A: API anahtarı güvenlik derinleştirmesi — süre (expiry), IP allowlist,
// HMAC imza zorunluluğu ve bozuk/güvensiz anahtarın 401 bildirimi. Geçici DB + yalın app.
process.env.DB_PATH = `/tmp/sms_hardening_test_${process.pid}.db`;
process.env.SMS_PROVIDER = 'mock';
process.env.SMS_MAX_RETRIES = '0';
process.env.SMS_RETRY_BASE_MS = '1';
process.env.SMS_RATE_PER_SEC = '0';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const crypto = require('crypto');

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
  app.use(express.json({
    limit: '2mb',
    verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); },
  }));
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
  server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; });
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

async function rawRequest(method, path, body, headers = {}, raw) {
  const h = {};
  if (body) h['Content-Type'] = 'application/json';
  Object.assign(h, headers);
  const res = await fetch(base + path, {
    method,
    headers: h,
    body: body ? (raw !== undefined ? raw : JSON.stringify(body)) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (e) {}
  return { status: res.status, data: json };
}

function loginAdmin() {
  return rawRequest('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
}

function hmacSig(secret, method, path, rawBody, ts) {
  const payload = `${ts}\n${method}\n${path}\n${rawBody || ''}`;
  return { ts, sig: crypto.createHmac('sha256', secret).update(payload).digest('hex') };
}

test('F1-A: expires_in_seconds süreli anahtar oluşturulur ve dolunca 401', async () => {
  const admin = await loginAdmin();
  // 1 saniyelik anahtar
  const c = await rawRequest('POST', '/api/integrations/keys', { name: 'kisa', expires_in_seconds: 1 }, { Authorization: `Bearer ${admin.data.token}` });
  assert.equal(c.status, 201);
  assert.ok(c.data.expiresAt, 'expiresAt dönmeli');
  const key = c.data.key;

  // Hemen çalışır
  const ok = await rawRequest('GET', '/api/sms/reports/overview', null, { Authorization: `Bearer ${key}` });
  assert.equal(ok.status, 200);

  // Süresini doldur (kısa bekle + DB'de geçmişe çek)
  await new Promise((r) => setTimeout(r, 1100));
  const db2 = db.getDB();
  db2.prepare("UPDATE api_keys SET expires_at = datetime('now', '-1 hour') WHERE prefix = ?")
    .run(c.data.prefix);

  const after = await rawRequest('GET', '/api/sms/reports/overview', null, { Authorization: `Bearer ${key}` });
  assert.equal(after.status, 401, 'süresi dolan anahtar 401 dönmeli');
  assert.match(after.data.error || '', /API anahtarı/);
});

test('F1-A: IP allowlist aşılırsa 401, listedeki IP çalışır', async () => {
  const admin = await loginAdmin();
  // Yalnız 8.8.8.8'den izinli (test istekleri 127.0.0.1'den gelir)
  const c = await rawRequest('POST', '/api/integrations/keys', { name: 'cipli', allowed_ips: '8.8.8.8' }, { Authorization: `Bearer ${admin.data.token}` });
  assert.equal(c.status, 201);
  assert.equal(c.data.allowedIps, '8.8.8.8');
  const key = c.data.key;

  // 127.0.0.1 askıda → 401
  const denied = await rawRequest('GET', '/api/sms/reports/overview', null, { Authorization: `Bearer ${key}` });
  assert.equal(denied.status, 401, 'allowlist dışı IP 401 dönmeli');

  // allowlist'i yerel/pilota çevir → çalışır
  db.getDB().prepare("UPDATE api_keys SET allowed_ips = '127.0.0.1' WHERE prefix = ?").run(c.data.prefix);
  const allowed = await rawRequest('GET', '/api/sms/reports/overview', null, { Authorization: `Bearer ${key}` });
  assert.equal(allowed.status, 200);

  // CIDR denetimi: 127.0.0.1, /8 içinde
  db.getDB().prepare("UPDATE api_keys SET allowed_ips = '127.0.0.0/8' WHERE prefix = ?").run(c.data.prefix);
  const cidrAllowed = await rawRequest('GET', '/api/sms/reports/overview', null, { Authorization: `Bearer ${key}` });
  assert.equal(cidrAllowed.status, 200);
});

test('F1-A: HMAC etkinken imzasız/hatalı istek 401, doğru imza çalışır', async () => {
  const admin = await loginAdmin();
  const c = await rawRequest(
    'POST', '/api/integrations/keys',
    { name: 'imzali', scopes: 'reports', enable_hmac: true },
    { Authorization: `Bearer ${admin.data.token}` }
  );
  assert.equal(c.status, 201);
  assert.equal(c.data.hmacEnabled, true);
  assert.ok(c.data.hmacSecret, 'HMAC gizli anahtarı dönmeli');
  const key = c.data.key;
  const secret = c.data.hmacSecret;
  const basePath = '/api/sms/reports/overview';

  // İmzasız → 401
  const unsigned = await rawRequest('GET', basePath, null, { Authorization: `Bearer ${key}` });
  assert.equal(unsigned.status, 401, 'imzasız HMAC isteği 401 olmalı');

  // Doğru imza + taze zaman damgası → 200
  const { ts, sig } = hmacSig(secret, 'GET', basePath, '', Math.floor(Date.now() / 1000));
  const signed = await rawRequest('GET', basePath, null, {
    Authorization: `Bearer ${key}`,
    'X-Timestamp': String(ts),
    'X-Signature': sig,
  });
  assert.equal(signed.status, 200, 'doğru imzayla istek kabul edilmeli');

  // Eski zaman damgası (replay) → 401
  const oldTs = Math.floor(Date.now() / 1000) - 3600;
  const { sig: oldSig } = hmacSig(secret, 'GET', basePath, '', oldTs);
  const replayed = await rawRequest('GET', basePath, null, {
    Authorization: `Bearer ${key}`,
    'X-Timestamp': String(oldTs),
    'X-Signature': oldSig,
  });
  assert.equal(replayed.status, 401, 'pencereden çok eski zaman damgası reddedilmeli');

  // Yanlış imza → 401
  const bad = await rawRequest('GET', basePath, null, {
    Authorization: `Bearer ${key}`,
    'X-Timestamp': String(Math.floor(Date.now() / 1000)),
    'X-Signature': '0'.repeat(64),
  });
  assert.equal(bad.status, 401, 'yanlış imza reddedilmeli');
});

test('F1-A: HMAC gövdeli POST imzası gövdeyi kapsar', async () => {
  const admin = await loginAdmin();
  const c = await rawRequest(
    'POST', '/api/integrations/keys',
    { name: 'gövde-imza', scopes: 'otp', enable_hmac: true },
    { Authorization: `Bearer ${admin.data.token}` }
  );
  const key = c.data.key;
  const secret = c.data.hmacSecret;
  const path = '/api/sms/otp/send';
  const body = { phone: '05551113344', purpose: 'register' };
  const raw = JSON.stringify(body);
  const ts = Math.floor(Date.now() / 1000);
  const { sig } = hmacSig(secret, 'POST', path, raw, ts);
  const r = await rawRequest('POST', path, body, {
    Authorization: `Bearer ${key}`,
    'X-Timestamp': String(ts),
    'X-Signature': sig,
  }, raw);
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
});

test('F1-A: doğru prefix ama hatalı anahtar değeri → 401, JWT baypası yok', async () => {
  const admin = await loginAdmin();
  const c = await rawRequest('POST', '/api/integrations/keys', { name: 'prefix-test', scopes: 'reports' }, { Authorization: `Bearer ${admin.data.token}` });
  const correctKey = c.data.key;
  const prefix = c.data.prefix;
  // Doğru prefix + bozuk sonuç
  const tampered = `${prefix}_${'0'.repeat(48)}`;
  assert.notEqual(tampered, correctKey);

  const r = await rawRequest('GET', '/api/sms/reports/overview', null, { Authorization: `Bearer ${tampered}` });
  assert.equal(r.status, 401, 'bozuk anahtar değeri 401 olmalı (JWT akışına düşmemeli)');
  assert.match(r.data.error || '', /API anahtarı/);
});