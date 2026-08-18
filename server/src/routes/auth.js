const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { prepareGet, prepareExecute } = require('../models/db');
const { authMiddleware } = require('../middleware/auth');
const { ApiError } = require('../middleware/error');
const { requireString, requireEmail } = require('../utils/validate');
const { getJwtSecret } = require('../utils/jwtSecret');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const router = express.Router();
const JWT_SECRET = getJwtSecret();
const MIN_PASSWORD = 6;

// Herkese açık kayıt yalnızca ALLOW_PUBLIC_REGISTER=true iken çalışır.
// Kapalıyken kullanıcılar sadece admin tarafından oluşturulur (bkz. users route).
const publicRegisterEnabled = process.env.ALLOW_PUBLIC_REGISTER === 'true';

// İstemcinin kayıt formunu gösterip göstermeyeceğini bilmesi için public yapılandırma
router.get('/config', (req, res) => {
  res.json({ publicRegister: publicRegisterEnabled });
});

router.post('/register', (req, res) => {
  if (!publicRegisterEnabled) {
    throw new ApiError(403, 'Herkese açık kayıt kapalı. Lütfen yönetici ile iletişime geçin.');
  }

  const username = requireString(req.body.username, 'Kullanıcı adı', { min: 3, max: 50 });
  const password = requireString(req.body.password, 'Şifre', { min: MIN_PASSWORD, max: 200 });
  const fullname = requireString(req.body.fullname, 'Ad soyad', { min: 2, max: 100 });
  const email = req.body.email && req.body.email.trim() !== '' ? requireEmail(req.body.email) : null;

  const existing = prepareGet('SELECT id FROM users WHERE username = ?', [username]);
  if (existing) {
    throw new ApiError(409, 'Bu kullanıcı adı zaten kullanılıyor');
  }

  const hashedPassword = bcrypt.hashSync(password, 10);
  prepareExecute(
    'INSERT INTO users (username, password, fullname, email, role, balance) VALUES (?, ?, ?, ?, ?, ?)',
    [username, hashedPassword, fullname, email, 'user', 0]
  );

  res.status(201).json({ message: 'Kullanıcı başarıyla oluşturuldu' });
});

router.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: 'Kullanıcı adı ve şifre zorunludur' });
  }

  const user = prepareGet('SELECT * FROM users WHERE username = ?', [username]);
  if (!user || !user.is_active) {
    return res.status(401).json({ error: 'Geçersiz kullanıcı adı veya şifre' });
  }

  const validPassword = bcrypt.compareSync(password, user.password);
  if (!validPassword) {
    return res.status(401).json({ error: 'Geçersiz kullanıcı adı veya şifre' });
  }

  const token = jwt.sign(
    { id: user.id, username: user.username, role: user.role, fullname: user.fullname, tv: user.token_version },
    JWT_SECRET,
    { expiresIn: '24h' }
  );

  res.json({
    token,
    user: {
      id: user.id,
      username: user.username,
      fullname: user.fullname,
      email: user.email,
      role: user.role,
      balance: user.balance,
      mustChangePassword: !!user.must_change_password
    }
  });
});

router.get('/me', authMiddleware, (req, res) => {
  const user = prepareGet('SELECT id, username, fullname, email, role, balance, must_change_password, created_at FROM users WHERE id = ?', [req.user.id]);
  if (!user) {
    return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
  }
  const { must_change_password, ...rest } = user;
  res.json({ ...rest, mustChangePassword: !!must_change_password });
});

router.post('/change-password', authMiddleware, (req, res) => {
  const { oldPassword } = req.body;
  if (!oldPassword) {
    throw new ApiError(400, 'Eski şifre zorunludur');
  }
  const newPassword = requireString(req.body.newPassword, 'Yeni şifre', { min: MIN_PASSWORD, max: 200 });

  const user = prepareGet('SELECT password FROM users WHERE id = ?', [req.user.id]);
  if (!bcrypt.compareSync(oldPassword, user.password)) {
    throw new ApiError(400, 'Eski şifre hatalı');
  }

  const hashedPassword = bcrypt.hashSync(newPassword, 10);
  // Şifre değişince zorunlu-değişim bayrağını da temizle ve diğer oturumları iptal et
  prepareExecute(
    'UPDATE users SET password = ?, must_change_password = 0, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [hashedPassword, req.user.id]
  );

  res.json({ message: 'Şifre başarıyla güncellendi' });
});

module.exports = router;