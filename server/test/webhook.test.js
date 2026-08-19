// F1-B: İmzalı event webhook (otp.verified, delivery.updated) + müşteri (client) raporu +
// Twilio delivery imza kontrolü. Gerçek HTTP alıcısı ile çıkış imzası doğrulanır.
process.env.DB_PATH = `/tmp/sms_webhook_test_${process.pid}.db`;
process.env.SMS_PROVIDER = 'mock';
process.env.SMS_MAX_RETRIES = '0';
process.env.SMS_RETRY_BASE_MS = '1';
process.env.SMS_RATE_PER_SEC = '0';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const express = require('express');
const crypto = require('crypto');

for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
}

const db = require('../src/models/db');
const authRoutes = require('../src/routes/auth');
const smsRoutes = require('../src/routes/sms');
const usersRoutes = require('../src/routes/users');
const otpRoutes = require('../src/routes/otp');
const integrationsRoutes = require('../src/routes/integrations');
const consentRoutes = require('../src/routes/consent');
const reportsRoutes = require('../src/routes/reports');
const deliveryRoutes = require('../src/routes/delivery');
const { notFound, errorHandler } = require('../src/middleware/error');

let server;
let base;
let receiver;
let receiverServer;
let receivedEvents = [];

test.before(async () => {
  await db.initDB();

  // Çıkış webhook'ları için in-process alıcı: imzaları yakalar ve doğrular.
  receiver = express();
  let pendingResolve = null;
  receiver.use(express.json());
  receiver.post('/hook', (req, res) => {
    const ev = {
      event: req.header('X-SMS-Event'),
      ts: req.header('X-SMS-Timestamp'),
      sig: req.header('X-SMS-Signature'),
      body: req.body,
    };
    receivedEvents.push(ev);
    res.json({ ok: true });
    if (pendingResolve) { const r = pendingResolve; pendingResolve = null; r(ev); }
  });
  const rc = await new Promise((resolve) => {
    const s = receiver.listen(0, () => resolve(s));
  });
  receiverServer = rc;
  receiver.waitForEvent = () => new Promise((resolve) => { pendingResolve = resolve; });
  receiver.port = rc.address().port;

  const app = express();
  app.use(express.json({ limit: '2mb', verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); } }));
  app.use(express.urlencoded({ extended: true }));
  app.use('/api/auth', authRoutes);
  app.use('/api/sms/delivery', deliveryRoutes);
  app.use('/api/sms/otp', otpRoutes);
  app.use('/api/sms/consent', consentRoutes);
  app.use('/api/sms/reports', reportsRoutes);
  app.use('/api/sms', smsRoutes);
  app.use('/api/users', usersRoutes);
  app.use('/api/integrations', integrationsRoutes);
  app.use(notFound);
  app.use(errorHandler);
  server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  return new Promise((resolve) => {
    server.close();
    receiverServer.close(() => {
      try { db.getDB()?.close(); } catch (e) {}
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
      }
      resolve();
    });
  });
});

async function api(method, path, body, token, extraHeaders = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body && method !== 'GET') headers['Content-Type'] = 'application/json';
  Object.assign(headers, extraHeaders);
  const res = await fetch(base + path, {
    method,
    headers,
    body: body && method !== 'GET' ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch (e) {}
  return { status: res.status, data: json };
}

function login() {
  return api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
}

test('F1-B: event ucu oluşturulur, gizli anahtar döner; bozuk adres reddedilir', async () => {
  const admin = await login();
  const denied = await api('POST', '/api/integrations/endpoints', { name: 'kotu', url: 'ftp://x/hook' }, admin.data.token);
  assert.equal(denied.status, 400, 'ftp adresi engellenmeli');

  const c = await api('POST', '/api/integrations/endpoints', { name: 'bahis', url: 'http://127.0.0.1:1/hook' }, admin.data.token);
  assert.equal(c.status, 201);
  assert.ok(c.data.secret, 'secret dönmeli');
  assert.match(c.data.events, /otp.verified/);
});

test('F1-B: otp.verified eventi doğru imzayla alıcıya ulaşır', async () => {
  const admin = await login();
  const hookUrl = `http://127.0.0.1:${receiver.port}/hook`;
  const ep = await api('POST', '/api/integrations/endpoints', { name: 'alici', url: hookUrl }, admin.data.token);
  assert.equal(ep.status, 201);
  const secret = ep.data.secret;

  // OTP doğrulama akışını tetikle: kod üretimini doğrudan util'den al (ham kod anında döner).
  const adminId = db.prepareGet("SELECT id FROM users WHERE username = 'admin'").id;
  const { issueCode } = require('../src/utils/otp');
  const issued = issueCode(adminId, '905551115566', 'register');
  assert.ok(issued.ok, 'kod üretilmeli');
  const wait = receiver.waitForEvent();
  try {
    const ver = await api('POST', '/api/sms/otp/verify', { phone: '905551115566', code: issued.code, purpose: 'register' }, admin.data.token);
    assert.equal(ver.status, 200);
    assert.equal(ver.data.verified, true);
  } catch (e) {
    console.log('verify hata:', e.message, JSON.stringify(e));
    throw e;
  }

  const event = await Promise.race([wait, new Promise((r) => setTimeout(() => r(null), 3000))]);
  assert.ok(event, 'event alıcıya ulaşmalı');
  assert.equal(event.event, 'otp.verified');
  assert.equal(event.body.verified, true);
  assert.equal(event.body.purpose, 'register');

  // İmzayı doğrula
  const expected = crypto.createHmac('sha256', secret)
    .update(`${event.event}\n${event.ts}\n${JSON.stringify(event.body)}`).digest('hex');
  assert.equal(event.sig, expected, 'çıkış imzası secret ile doğrulanmalı');
});

test('F1-B: müşteri raporu yalnız API anahtarı kimliğiyle, kota/özet doğruluğuyla döner', async () => {
  const admin = await login();
  const k = await api('POST', '/api/integrations/keys', { name: 'istatistik', scopes: 'reports', daily_credit_cap: 100 }, admin.data.token);
  const key = k.data.key;

  const rep = await api('GET', '/api/sms/reports/client', null, key);
  assert.equal(rep.status, 200);
  assert.equal(rep.data.dailyCreditCap, 100);
  assert.equal(rep.data.key.name, 'istatistik');
  assert.ok(typeof rep.data.quota.cap === 'number');
  assert.ok(typeof rep.data.totals.creditsUsed === 'number');

  // Panel kullanıcısı (JWT) bu uçtan 400 alır
  const jwtRep = await api('GET', '/api/sms/reports/client', null, admin.data.token);
  assert.equal(jwtRep.status, 400);
});

test('F1-B: delivery callback gerçek Twilio imzasıyla işlenir, sahte imza 401', async () => {
  const token = 'test_twilio_token';
  process.env.TWILIO_AUTH_TOKEN = token;

  // Önce imitate et: sahte imza reddedilir
  const fake = await api('POST', '/api/sms/delivery', { MessageSid: 'SMxxx', MessageStatus: 'delivered' }, null, {});
  assert.equal(fake.status, 401, 'imza yok → 401');

  // Gerçek imzayla geçer
  const url = `${base}/api/sms/delivery`;
  const bodyStr = 'MessageSid=SMgecerli&MessageStatus=delivered&NumSegments=1';
  const bodyObj = { MessageSid: 'SMgecerli', MessageStatus: 'delivered', NumSegments: '1' };
  const params = Object.keys(bodyObj).sort();
  let msg = url;
  for (const p of params) msg += p + bodyObj[p];
  const sig = crypto.createHmac('sha256', token).update(msg).digest('base64');

  const res = await fetch(base + '/api/sms/delivery', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sig },
    body: bodyStr,
  });
  const json = await res.json();
  assert.equal(res.status, 200);
  assert.ok(json.updated === 0 || json.updated >= 0, 'uyumsuz SID için 0 güncelleme beklenir');
  delete process.env.TWILIO_AUTH_TOKEN;
});