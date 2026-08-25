const express = require('express');
const bcrypt = require('bcryptjs');
const { prepareGet, prepareExecute, prepareAll, deleteUserCascade, audit } = require('../models/db');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');
const { ApiError } = require('../middleware/error');
const { requireString, requireEmail, parsePagination } = require('../utils/validate');

const router = express.Router();

router.use(authMiddleware);
router.use(adminMiddleware);

const USER_FIELDS = 'id, username, fullname, email, role, balance, sms_per_credit, sender_ids, sender_rotation, sim_rotation, is_active, created_at';

router.get('/', (req, res) => {
  const { page, limit, offset } = parsePagination(req.query);
  const search = (req.query.search || '').trim();

  let users, total;
  if (search) {
    const like = `%${search}%`;
    users = prepareAll(
      `SELECT ${USER_FIELDS} FROM users WHERE username LIKE ? OR fullname LIKE ? ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [like, like, limit, offset]
    );
    total = prepareGet('SELECT COUNT(*) as count FROM users WHERE username LIKE ? OR fullname LIKE ?', [like, like])?.count || 0;
  } else {
    users = prepareAll(
      `SELECT ${USER_FIELDS} FROM users ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [limit, offset]
    );
    total = prepareGet('SELECT COUNT(*) as count FROM users')?.count || 0;
  }

  res.json({ users, total, page, limit });
});

// Admin tarafından yeni kullanıcı oluşturma
router.post('/', (req, res) => {
  const username = requireString(req.body.username, 'Kullanıcı adı', { min: 3, max: 50 });
  const password = requireString(req.body.password, 'Şifre', { min: 6, max: 200 });
  const fullname = requireString(req.body.fullname, 'Ad soyad', { min: 2, max: 100 });
  const email = req.body.email && req.body.email.trim() !== '' ? requireEmail(req.body.email) : null;
  const role = req.body.role === 'admin' ? 'admin' : 'user';
  const balance = Number.isFinite(Number(req.body.balance)) && Number(req.body.balance) >= 0 ? Number(req.body.balance) : 0;
  let smsPerCredit = null;
  if (req.body.sms_per_credit !== undefined && req.body.sms_per_credit !== null) {
    smsPerCredit = Number(req.body.sms_per_credit);
    if (!Number.isFinite(smsPerCredit) || smsPerCredit < 0) {
      throw new ApiError(400, 'sms_per_credit pozitif bir sayı olmalı (boş = global ayar)');
    }
  }

  if (prepareGet('SELECT id FROM users WHERE username = ?', [username])) {
    throw new ApiError(409, 'Bu kullanıcı adı zaten kullanılıyor');
  }

  const hashed = bcrypt.hashSync(password, 10);
  const info = prepareExecute(
    'INSERT INTO users (username, password, fullname, email, role, balance, sms_per_credit) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [username, hashed, fullname, email, role, balance, smsPerCredit]
  );

  audit(req.user.id, 'user.create', info.lastInsertRowid, `Kullanıcı: ${username}`, req.ip);
  res.status(201).json({ id: info.lastInsertRowid, username, fullname, email, role, balance, sms_per_credit: smsPerCredit });
});

// Kullanıcı bilgilerini düzenleme (ad, e-posta, rol)
router.put('/:id', (req, res) => {
  const user = prepareGet('SELECT id, role FROM users WHERE id = ?', [req.params.id]);
  if (!user) throw new ApiError(404, 'Kullanıcı bulunamadı');

  const fullname = req.body.fullname !== undefined ? requireString(req.body.fullname, 'Ad soyad', { min: 2, max: 100 }) : null;
  // E-posta: alan hiç gönderilmezse mevcut değer korunur; boş gönderilirse bilinçli temizlenir
  const emailProvided = req.body.email !== undefined;
  const email = emailProvided
    ? (req.body.email && req.body.email.trim() !== '' ? requireEmail(req.body.email) : null)
    : null;
  let role = req.body.role;

  // Kendi admin rolünü düşürmeyi ve son admini kaldırmayı engelle
  if (role && role !== user.role) {
    role = role === 'admin' ? 'admin' : 'user';
    if (user.role === 'admin' && role === 'user') {
      const adminCount = prepareGet("SELECT COUNT(*) as c FROM users WHERE role = 'admin'")?.c || 0;
      if (adminCount <= 1) throw new ApiError(400, 'Son admin kullanıcının rolü değiştirilemez');
    }
  } else {
    role = user.role;
  }

  const sets = ['fullname = COALESCE(?, fullname)'];
  const params = [fullname];
  if (emailProvided) {
    sets.push('email = ?');
    params.push(email);
  }
  // sms_per_credit: gönderilirse güncelle (null = global ayarı kullan). Numara geçersizse 400.
  if (req.body.sms_per_credit !== undefined) {
    let spc = null;
    if (req.body.sms_per_credit !== null && req.body.sms_per_credit !== '') {
      spc = Number(req.body.sms_per_credit);
      if (!Number.isFinite(spc) || spc < 0) {
        throw new ApiError(400, 'sms_per_credit pozitif bir sayı olmalı (boş = global ayar)');
      }
    }
    sets.push('sms_per_credit = ?');
    params.push(spc);
  }
  sets.push('role = ?');
  params.push(role, req.params.id);

  prepareExecute(`UPDATE users SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, params);

  audit(req.user.id, 'user.update', user.id, `Rol: ${role}`, req.ip);
  res.json({ message: 'Kullanıcı güncellendi' });
});

// Admin tarafından kullanıcı şifresi sıfırlama
router.put('/:id/password', (req, res) => {
  const user = prepareGet('SELECT id FROM users WHERE id = ?', [req.params.id]);
  if (!user) throw new ApiError(404, 'Kullanıcı bulunamadı');

  const newPassword = requireString(req.body.newPassword, 'Yeni şifre', { min: 6, max: 200 });
  const hashed = bcrypt.hashSync(newPassword, 10);
  prepareExecute(
    'UPDATE users SET password = ?, must_change_password = 1, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [hashed, req.params.id]
  );

  audit(req.user.id, 'user.reset_password', user.id, '', req.ip);
  res.json({ message: 'Şifre sıfırlandı' });
});

router.put('/:id/status', (req, res) => {
  const user = prepareGet('SELECT id, role FROM users WHERE id = ?', [req.params.id]);
  if (!user) throw new ApiError(404, 'Kullanıcı bulunamadı');
  if (parseInt(req.params.id, 10) === req.user.id) {
    throw new ApiError(400, 'Kendi hesabınızı pasifleştiremezsiniz');
  }

  const { is_active } = req.body;
  // Durum değişince token sürümünü artır: pasifleştirilen kullanıcının mevcut oturumu anında ölür
  prepareExecute(
    'UPDATE users SET is_active = ?, token_version = token_version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [is_active ? 1 : 0, req.params.id]
  );
  audit(req.user.id, 'user.status', user.id, `Aktif: ${is_active ? 1 : 0}`, req.ip);
  res.json({ message: 'Kullanıcı durumu güncellendi' });
});

router.delete('/:id', (req, res) => {
  if (parseInt(req.params.id, 10) === req.user.id) {
    throw new ApiError(400, 'Kendinizi silemezsiniz');
  }
  const user = prepareGet('SELECT id, username, role FROM users WHERE id = ?', [req.params.id]);
  if (!user) throw new ApiError(404, 'Kullanıcı bulunamadı');
  if (user.role === 'admin') {
    const adminCount = prepareGet("SELECT COUNT(*) as c FROM users WHERE role = 'admin'")?.c || 0;
    if (adminCount <= 1) throw new ApiError(400, 'Son admin kullanıcı silinemez');
  }

  // İlişkili kayıtları tek transaction'da temizler (FK korumalı)
  deleteUserCascade(parseInt(req.params.id, 10));
  audit(req.user.id, 'user.delete', user.id, `Kullanıcı: ${user.username}`, req.ip);
  res.json({ message: 'Kullanıcı silindi' });
});

module.exports = router;
