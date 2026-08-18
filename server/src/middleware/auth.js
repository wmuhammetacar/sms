const jwt = require('jsonwebtoken');
const dotenv = require('dotenv');
const path = require('path');
const { prepareGet } = require('../models/db');
const { getJwtSecret } = require('../utils/jwtSecret');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const JWT_SECRET = getJwtSecret();

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Yetkilendirme gerekli' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    // Her istekte kullanıcının güncel durumunu DB'den al: pasifleştirilmiş veya
    // silinmiş kullanıcılar (ve rolü düşürülenler) token bitmeden yetkisini yitirir.
    const user = prepareGet('SELECT id, username, role, is_active, token_version FROM users WHERE id = ?', [decoded.id]);
    if (!user || !user.is_active) {
      return res.status(401).json({ error: 'Hesap pasif veya geçersiz' });
    }
    // token_version eşleşmezse (şifre değişti / pasifleştirildi) eski token geçersizdir
    if (decoded.tv !== user.token_version) {
      return res.status(401).json({ error: 'Oturum geçersiz, lütfen yeniden giriş yapın' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Geçersiz token' });
  }
}

function adminMiddleware(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Bu işlem için admin yetkisi gerekli' });
  }
  next();
}

module.exports = { authMiddleware, adminMiddleware };