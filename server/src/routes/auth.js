const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { prepareGet, prepareExecute, prepareAll } = require('../models/db');
const { authMiddleware } = require('../middleware/auth');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET || 'default_secret';

router.post('/register', (req, res) => {
  const { username, password, fullname, email } = req.body;
  if (!username || !password || !fullname) {
    return res.status(400).json({ error: 'Kullanıcı adı, şifre ve ad soyad zorunludur' });
  }

  const existing = prepareGet('SELECT id FROM users WHERE username = ?', [username]);
  if (existing) {
    return res.status(400).json({ error: 'Bu kullanıcı adı zaten kullanılıyor' });
  }

  const hashedPassword = bcrypt.hashSync(password, 10);
  prepareExecute(
    'INSERT INTO users (username, password, fullname, email, role, balance) VALUES (?, ?, ?, ?, ?, ?)',
    [username, hashedPassword, fullname, email || null, 'user', 0]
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
    { id: user.id, username: user.username, role: user.role, fullname: user.fullname },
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
      balance: user.balance
    }
  });
});

router.get('/me', authMiddleware, (req, res) => {
  const user = prepareGet('SELECT id, username, fullname, email, role, balance, created_at FROM users WHERE id = ?', [req.user.id]);
  if (!user) {
    return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
  }
  res.json(user);
});

router.post('/change-password', authMiddleware, (req, res) => {
  const { oldPassword, newPassword } = req.body;
  if (!oldPassword || !newPassword) {
    return res.status(400).json({ error: 'Eski ve yeni şifre zorunludur' });
  }

  const user = prepareGet('SELECT password FROM users WHERE id = ?', [req.user.id]);
  if (!bcrypt.compareSync(oldPassword, user.password)) {
    return res.status(400).json({ error: 'Eski şifre hatalı' });
  }

  const hashedPassword = bcrypt.hashSync(newPassword, 10);
  prepareExecute('UPDATE users SET password = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [hashedPassword, req.user.id]);

  res.json({ message: 'Şifre başarıyla güncellendi' });
});

module.exports = router;