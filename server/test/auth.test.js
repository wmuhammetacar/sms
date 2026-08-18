// Kimlik doğrulama güvenlik testleri: token_version (şifre değişince eski token geçersiz),
// pasif kullanıcı engeli. Geçici DB + yalın express uygulaması kullanır.
process.env.DB_PATH = `/tmp/sms_auth_test_${process.pid}.db`;
process.env.SMS_MAX_RETRIES = '0';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const jwt = require('jsonwebtoken');

for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
}

const db = require('../src/models/db');
const express = require('express');
const authRoutes = require('../src/routes/auth');
const { authMiddleware } = require('../src/middleware/auth');
const { getJwtSecret } = require('../src/utils/jwtSecret');

let server;
let base;

test.before(async () => {
  await db.initDB();
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  // Mevcut kullanıcıyı döndüren korumalı uç
  app.get('/api/me', authMiddleware, (req, res) => res.json({ id: req.user.id }));
  server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; });
  await new Promise((r) => server.once('listening', r));
});

test.after(() => new Promise((resolve) => {
  server.close(() => {
    try { db.getDB()?.close(); } catch (e) {}
    for (const suffix of ['', '-wal', '-shm']) {
      try { fs.unlinkSync(process.env.DB_PATH + suffix); } catch (e) {}
    }
    resolve();
  });
}));

async function post(path, body) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function get(path, token) {
  const res = await fetch(base + path, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { status: res.status, data: await res.json() };
}

async function postAuth(path, body, token) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

test('şifre değişimi: eski token geçersiz olur (token_version artar)', async () => {
  // Yeni kullanıcı oluştur (kayıt kapalıysa doğrudan DB'ye yaz)
  const username = `tv_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const bcrypt = require('bcryptjs');
  db.prepareExecute(
    'INSERT INTO users (username, password, fullname, role, balance, must_change_password) VALUES (?, ?, ?, ?, ?, ?)',
    [username, bcrypt.hashSync('secret123', 4), 'Tv Test', 'user', 0, 1]
  );

  // İlk girişten token al
  const login = await post('/api/auth/login', { username, password: 'secret123' });
  assert.equal(login.status, 200);
  const oldToken = login.data.token;

  // Korumalı uç eski token ile çalışmalı
  const okBefore = await get('/api/me', oldToken);
  assert.equal(okBefore.status, 200);

  // Şifreyi değiştir (token ile) -> token_version artar
  const change = await postAuth('/api/auth/change-password', {
    oldPassword: 'secret123',
    newPassword: 'yeni12345',
  }, oldToken);
  assert.equal(change.status, 200);

  // Eski token artık geçersiz
  const afterChange = await get('/api/me', oldToken);
  assert.equal(afterChange.status, 401);

  // Yeni şifre ile yeni token çalışır
  const login2 = await post('/api/auth/login', { username, password: 'yeni12345' });
  assert.equal(login2.status, 200);
  const newToken = login2.data.token;
  const okAfter = await get('/api/me', newToken);
  assert.equal(okAfter.status, 200);
});

test('token_version eşleşmeyen token 401 döndürür', async () => {
  const user = db.prepareGet("SELECT * FROM users WHERE role = 'admin'");
  const JWT_SECRET = getJwtSecret();

  // Geçerli token çalışır
  const good = jwt.sign({ id: user.id, username: user.username, role: user.role, tv: user.token_version }, JWT_SECRET, { expiresIn: '1h' });
  const res = await get('/api/me', good);
  assert.equal(res.status, 200);

  // token_version artır, eski token artık geçersiz
  db.prepareExecute('UPDATE users SET token_version = token_version + 1 WHERE id = ?', [user.id]);
  const res2 = await get('/api/me', good);
  assert.equal(res2.status, 401);
  assert.equal(res2.data.error, 'Oturum geçersiz, lütfen yeniden giriş yapın');
});

test('pasif (is_active=0) kullanıcı token ile bile 401 alır', async () => {
  const JWT_SECRET = getJwtSecret();
  const user = db.prepareGet("SELECT * FROM users WHERE role = 'admin'");
  db.prepareExecute('UPDATE users SET is_active = 0 WHERE id = ?', [user.id]);
  const token = jwt.sign({ id: user.id, username: user.username, role: user.role, tv: user.token_version }, JWT_SECRET, { expiresIn: '1h' });
  const res = await get('/api/me', token);
  assert.equal(res.status, 401);
  db.prepareExecute('UPDATE users SET is_active = 1 WHERE id = ?', [user.id]);
});

test('geçersiz/imza bozuk token 401 döndürür', async () => {
  const res = await get('/api/me', 'yanlis.token.deger');
  assert.equal(res.status, 401);
  assert.equal(res.data.error, 'Geçersiz token');
});
