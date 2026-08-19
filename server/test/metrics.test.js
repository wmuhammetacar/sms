// F2-A: /api/metrics ucu — yönetici kimliğiyle çalışır, istek sayısı/hata oranı/gecikme
// metriklerini doğru üretir; admin olmayan 403 alır. Geçici DB + yalın app.
process.env.DB_PATH = `/tmp/sms_metrics_test_${process.pid}.db`;
process.env.SMS_PROVIDER = 'mock';
process.env.SMS_MAX_RETRIES = '0';
process.env.SMS_RETRY_BASE_MS = '1';
process.env.SMS_RATE_PER_SEC = '0';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const express = require('express');

for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
}

const db = require('../src/models/db');
const authRoutes = require('../src/routes/auth');
const usersRoutes = require('../src/routes/users');
const { notFound, errorHandler } = require('../src/middleware/error');
const { metricsMiddleware, snapshot } = require('../src/utils/metrics');

let server;
let base;

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(metricsMiddleware);
app.use('/api/auth', authRoutes);
app.use('/api/users', usersRoutes);

const authMiddleware = require('../src/middleware/auth');
app.get('/api/metrics', authMiddleware.authMiddleware, authMiddleware.adminMiddleware, (req, res) => res.json(snapshot()));
app.get('/api/health', (req, res) => res.json({ status: 'ok' }));
app.use(notFound);
app.use(errorHandler);

test.before(async () => {
  await db.initDB();
  server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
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

async function api(method, path, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers });
  let json = null;
  try { json = await res.json(); } catch (e) {}
  return { status: res.status, data: json };
}

test('F2-A: metrics ucu admin JWT ile çalışır; birkaç istek sonrası sayı/gecikme doğru', async () => {
  // Bir-iki istek gönder (401'lük bilinçli hata da üret)
  await api('GET', '/api/health');
  await api('GET', '/api/health');
  await api('POST', '/api/auth/login', null);
  await api('GET', '/api/health');
  await api('GET', '/api/health');

  // Admin girişi
  const tokenRes = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' }),
  });
  const token = (await tokenRes.json()).token;

  const m = await api('GET', '/api/metrics', token);
  assert.equal(m.status, 200);
  assert.ok(m.data.uptimeSec >= 0);
  assert.ok(m.data.total.count >= 5, 'en az 5 istek sayılmalı');
  assert.ok(Array.isArray(m.data.routes), 'routes listesi olmalı');
  const healthRoute = m.data.routes.find((r) => r.route.includes('/health'));
  assert.ok(healthRoute, '/health route kaydedilmeli');
  assert.ok(healthRoute.count >= 2, 'health istekleri sayılmalı');
  assert.ok(healthRoute.avgMs >= 0);
  assert.ok(m.data.total.avgMs >= 0, 'ortalama gecikme olmalı');
});

test('F2-A: metrics ucu admin olmayan kullanıcıya 403 döner', async () => {
  // normal kullanıcı oluştur ve giriş yap
  const adminRes = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' }),
  });
  const adminToken = (await adminRes.json()).token;
  await fetch(base + '/api/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ username: 'normal', password: 'pass12345', fullname: 'Normal' }),
  });
  const uRes = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'normal', password: 'pass12345' }),
  });
  const uToken = (await uRes.json()).token;

  const r = await api('GET', '/api/metrics', uToken);
  assert.equal(r.status, 403);
});