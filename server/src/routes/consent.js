const express = require('express');
const { prepareGet, prepareExecute, prepareAll } = require('../models/db');
const { authAny, requireScope } = require('../middleware/auth');
const { parsePagination } = require('../utils/validate');
const { normalizePhone } = require('../utils/phone');

const router = express.Router();
// Rıza kayıtları yalnız 'consent' yetkili API anahtarlarına (ya da panel kullanıcısına) açık.
router.use(authAny, requireScope('consent'));

// ---- Rıza kayıtları (çift opt-in / KVKK-İYS) -----------------------------------------------
// Her alıcının SMS onayı (consent=1) veya ret (consent=0), ne zaman ve hangi kanal/donanımdan
// verildiğiyle birlikte loglanır. Opt-out eklenirken (sms.js'te) ve opt-in yapılırken buraya
// yazılır. Böylece İYS denetimlerinde "rıza ne zaman, hangi kanal aracılığıyla alındı"
// sorusuna yanıt verilebilir.

// Onay kayıtlarını listeler (admin tüm kullanıcıları görebilir, kullanıcı kendine ait).
router.get('/', authAny, (req, res) => {
  const { page, limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
  const search = (req.query.search || '').trim();
  const isAdmin = req.user.role === 'admin';

  const where = [];
  const params = [];
  if (!isAdmin) { where.push('user_id = ?'); params.push(req.user.id); }
  if (search) { where.push('phone LIKE ?'); params.push(`%${search}%`); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = prepareAll(
    `SELECT c.*, u.username FROM consent_logs c LEFT JOIN users u ON c.user_id = u.id
     ${whereSql} ORDER BY c.created_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const total = prepareGet(`SELECT COUNT(*) AS c FROM consent_logs c ${whereSql}`, params)?.c || 0;
  res.json({ consents: rows, total, page, limit });
});

// Kullanıcıya ait onay kaydı ekler. consent=1 ise aynı anda opt-out listesinden çıkarır
// (çift opt-in akışı: "evet" diyen kişi yeniden ulaşılabilir olur).
router.post('/', authAny, (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'Geçerli telefon numarası zorunludur' });
  const consent = Number(req.body.consent) === 1 ? 1 : 0;
  const channel = (req.body.channel || '').trim().slice(0, 50) || null;
  const source = (req.body.source || '').trim().slice(0, 100) || null;
  const ip = req.get('x-forwarded-for') ? req.get('x-forwarded-for').split(',')[0].trim() : req.ip;

  prepareExecute(
    'INSERT INTO consent_logs (user_id, phone, consent, channel, source, ip) VALUES (?, ?, ?, ?, ?, ?)',
    [req.user.id, phone, consent, channel, source, ip]
  );

  if (consent === 1) {
    prepareExecute('DELETE FROM opt_outs WHERE user_id = ? AND phone = ?', [req.user.id, phone]);
  }
  res.status(201).json({ phone, consent, channel, source });
});

module.exports = router;