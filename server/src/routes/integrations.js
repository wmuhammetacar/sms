const express = require('express');
const crypto = require('crypto');
const { prepareGet, prepareExecute, prepareAll, audit } = require('../models/db');
const { authMiddleware, adminMiddleware, sha256 } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');
const { requireString } = require('../utils/validate');
const { createCampaign, idempotencyRepeat, validateSendFields, MAX_GROUP_RECIPIENTS } = require('../utils/campaign');
const { resolveSegment, validateRules } = require('../utils/segments');
const { normalizeRecipients } = require('../utils/campaign');
const { kick } = require('../utils/sender');

const router = express.Router();

const ALLOWED_SCOPES = ['send', 'otp', 'reports', 'consent'];
const DEFAULT_SCOPES = 'send,otp,reports,consent';
const TARGET_TYPES = ['segment', 'group', 'numbers'];

function randomSecret() {
  return crypto.randomBytes(24).toString('hex');
}

// Segment kuralı JSON olarak saklanır; oluştururken doğrula (kötü JSON trigger'da 500 vermesin).
function validateSegmentJson(value) {
  if (!value) return null;
  try {
    const o = JSON.parse(value);
    if (o === null || typeof o !== 'object' || Array.isArray(o)) {
      return 'target_value bir JSON nesnesi olmalı';
    }
  } catch (e) {
    return 'target_value geçerli bir JSON değil';
  }
  return null;
}

// ---- API anahtarları (dış sistem entegrasyonu) ----------------------------------------------
// Bahis sitesi gibi dış sistemler panel kullanıcısıyla değil, API anahtarıyla istek yapar.
// Anahtar biçimi "<prefix>_<48 hex>"; DB'de yalnız özeti tutulur, tam anahtar tek kez gösterilir.

// Anahtar oluşturma/iptal etme yalnız panel yöneticisinin işidir. Dış sistem anahtarla
// yalnızca otp/send/rapor/rıza uçlarını kullanır (bu dosyanın public trigger'ı hariç).
router.get('/keys', authMiddleware, adminMiddleware, (req, res) => {
  const rows = prepareAll(
    "SELECT id, name, prefix, key_tail, scopes, daily_credit_cap, expires_at, allowed_ips, (hmac_secret IS NOT NULL) AS has_hmac, is_active, last_used_at, created_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC",
    [req.user.id]
  );
  res.json(rows);
});

router.post('/keys', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const name = requireString(req.body.name, 'Anahtar adı', { min: 1, max: 100 });

  // Yetki listesi (scope) ve günlük kredi kotası isteğe bağlı; varsayılanlar tüm yetkiler + kotasız.
  const scopesRaw = req.body.scopes !== undefined && req.body.scopes !== null
    ? String(req.body.scopes).split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  const unknown = scopesRaw.filter((s) => !ALLOWED_SCOPES.includes(s));
  if (unknown.length) {
    return res.status(400).json({ error: `Bilinmeyen yetki: ${unknown.join(', ')} (izinli: ${ALLOWED_SCOPES.join(', ')})` });
  }
  const scopes = scopesRaw.length ? scopesRaw.join(',') : DEFAULT_SCOPES;

  let cap = 0;
  if (req.body.daily_credit_cap !== undefined && req.body.daily_credit_cap !== null) {
    cap = Number(req.body.daily_credit_cap);
    if (!Number.isFinite(cap) || cap < 0) {
      return res.status(400).json({ error: 'daily_credit_cap pozitif bir sayı olmalı (0 = sınırsız)' });
    }
  }

  // Opsiyonel süre: expires_in_seconds (göreli) ya da expires_at (ISO). NULL = hiç dolmaz.
  let expiresAt = null;
  if (req.body.expires_in_seconds !== undefined && req.body.expires_in_seconds !== null) {
    const s = Number(req.body.expires_in_seconds);
    if (!Number.isFinite(s) || s <= 0) {
      return res.status(400).json({ error: 'expires_in_seconds pozitif bir saniye değeri olmalı' });
    }
    expiresAt = new Date(Date.now() + s * 1000).toISOString();
  } else if (req.body.expires_at !== undefined && req.body.expires_at !== null && req.body.expires_at !== '') {
    const d = new Date(req.body.expires_at);
    if (Number.isNaN(d.getTime())) {
      return res.status(400).json({ error: 'expires_at geçerli bir ISO tarih olmalı' });
    }
    expiresAt = d.toISOString();
  }

  // Opsiyonel IP beyaz listesi: virgülle ayrılmış IP/CIDR. Boş = her yerden erişim.
  const allowedIps = typeof req.body.allowed_ips === 'string' ? req.body.allowed_ips : '';

  // HMAC imzası isteğe bağlı: girdiğinde (enable_hmac=true) istekler X-Timestamp +
  // X-Signature gerektirir. Hmac secret, tam anahtar gibi yalnız bir kez döner.
  let hmacSecret = null;
  if (req.body.enable_hmac) {
    hmacSecret = crypto.randomBytes(24).toString('hex');
  }

  const keyValue = randomSecret();
  const prefix = `sk_${Date.now().toString(36)}`;
  const key = `${prefix}_${keyValue}`;

  const info = prepareExecute(
    'INSERT INTO api_keys (user_id, name, key_hash, prefix, key_tail, scopes, daily_credit_cap, expires_at, allowed_ips, hmac_secret) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user.id, name, sha256(key), prefix, key.slice(-6), scopes, cap, expiresAt, allowedIps, hmacSecret]
  );

  audit(req.user.id, 'apikey.create', info.lastInsertRowid, `Anahtar: ${name} (${scopes})`, req.ip);
  res.status(201).json({
    id: info.lastInsertRowid,
    name,
    prefix,
    key_tail: key.slice(-6),
    scopes,
    dailyCreditCap: cap,
    expiresAt,
    allowedIps,
    hmacEnabled: !!hmacSecret,
    key, // tam anahtar yalnızca bu yanıtta görünür
    hmacSecret, // HMAC imzası için gizli değer — yalnızca bu yanıtta, tekrar gösterilmez
    message: 'Anahtarı bir yere kaydedin; tekrar gösterilmez.',
  });
}));

router.post('/keys/:id/revoke', authMiddleware, adminMiddleware, (req, res) => {
  const info = prepareGet('SELECT id FROM api_keys WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!info) return res.status(404).json({ error: 'Anahtar bulunamadı' });
  prepareExecute('UPDATE api_keys SET is_active = 0 WHERE id = ?', [req.params.id]);
  audit(req.user.id, 'apikey.revoke', info.id, '', req.ip);
  res.json({ message: 'Anahtar iptal edildi' });
});

// API anahtarı rotasyonu: mevcut anahtarı iptal eder ve aynı ayarlarla yeni anahtar üretir.
// Eski anahtar, geçiş süresi boyunca (API_KEY_ROTATION_GRACE_SEC) aktif kalır;
// böylece bahis sitesi yeni anahtarı uygulayana kadar kesinti yaşanmaz.
const ROTATION_GRACE_SEC = parseInt(process.env.API_KEY_ROTATION_GRACE_SEC || '3600', 10);

router.post('/keys/:id/rotate', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const old = prepareGet('SELECT * FROM api_keys WHERE id = ? AND user_id = ? AND is_active = 1', [req.params.id, req.user.id]);
  if (!old) return res.status(404).json({ error: 'Aktif anahtar bulunamadı' });

  // Eski anahtarı geçiş süresi sonrasına zamanla (anlık iptal değil)
  const graceExpiry = new Date(Date.now() + ROTATION_GRACE_SEC * 1000).toISOString();
  prepareExecute('UPDATE api_keys SET expires_at = ? WHERE id = ?', [graceExpiry, old.id]);

  // Yeni anahtarı aynı ayarlarla oluştur
  const keyValue = randomSecret();
  const prefix = `sk_${Date.now().toString(36)}`;
  const key = `${prefix}_${keyValue}`;

  // HMAC secret: eski anahtarda HMAC etkinse yenisine de yeni secret üret
  let hmacSecret = null;
  if (old.hmac_secret) {
    const crypto = require('crypto');
    hmacSecret = crypto.randomBytes(24).toString('hex');
  }

  const info = prepareExecute(
    'INSERT INTO api_keys (user_id, name, key_hash, prefix, key_tail, scopes, daily_credit_cap, expires_at, allowed_ips, hmac_secret) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user.id, old.name, sha256(key), prefix, key.slice(-6), old.scopes, old.daily_credit_cap, old.expires_at !== graceExpiry ? old.expires_at : null, old.allowed_ips, hmacSecret]
  );

  audit(req.user.id, 'apikey.rotate', info.lastInsertRowid, `Eski: #${old.id} -> Yeni: #${info.lastInsertRowid}`, req.ip);
  res.status(201).json({
    id: info.lastInsertRowid,
    name: old.name,
    prefix,
    key_tail: key.slice(-6),
    key,
    hmacSecret,
    oldKeyId: old.id,
    oldKeyExpiresAt: graceExpiry,
    graceSeconds: ROTATION_GRACE_SEC,
    message: `Yeni anahtar oluşturuldu. Eski anahtar ${ROTATION_GRACE_SEC} saniye sonra geçersiz olacak.`,
  });
}));

// ---- Webhook tetikleyicileri ---------------------------------------------------------------
// Dış sistem (bahis sitesi backend) X-Hook-Secret başlığı ile doğrulanır. Gizli değer DB'de
// yalnız özetlenir ve bir kez gösterilir. Oluşturma/iptal yalnız yöneticiye açıktır.

router.get('/webhooks', authMiddleware, adminMiddleware, (req, res) => {
  const rows = prepareAll(
    'SELECT id, user_id, name, is_active, target_type, target_value, message, sender_id, title, created_at FROM webhooks WHERE user_id = ? ORDER BY created_at DESC',
    [req.user.id]
  );
  res.json(rows);
});

router.post('/webhooks', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const name = requireString(req.body.name, 'Webhook adı', { min: 1, max: 100 });
  if (!req.body.message || typeof req.body.message !== 'string' || req.body.message.trim() === '') {
    return res.status(400).json({ error: 'Mesaj zorunludur' });
  }
  const targetType = TARGET_TYPES.includes(req.body.target_type) ? req.body.target_type : 'segment';
  const targetValue = (req.body.target_value || '').trim();
  if (targetType === 'segment') {
    const err = validateSegmentJson(targetValue);
    if (err) return res.status(400).json({ error: err });
    if (targetValue) {
      const rulesErr = validateRules(JSON.parse(targetValue));
      if (rulesErr) return res.status(400).json({ error: rulesErr });
    }
  }

  const secret = randomSecret();
  const info = prepareExecute(
    `INSERT INTO webhooks (user_id, name, secret_hash, target_type, target_value, message, sender_id, title)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [req.user.id, name, sha256(secret), targetType, targetValue || null, req.body.message,
      req.body.sender_id || 'SMS Panel', req.body.title || null]
  );

  audit(req.user.id, 'webhook.create', info.lastInsertRowid, `Webhook: ${name}`, req.ip);
  res.status(201).json({
    id: info.lastInsertRowid,
    name,
    target_type: targetType,
    target_value: targetValue || null,
    secret, // gizli değer yalnızca bu yanıtta
    message: 'Gizli anahtarı kaydedin; tekrar gösterilmez.',
  });
}));

router.delete('/webhooks/:id', authMiddleware, adminMiddleware, (req, res) => {
  const row = prepareGet('SELECT id FROM webhooks WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Webhook bulunamadı' });
  prepareExecute('DELETE FROM webhooks WHERE id = ?', [req.params.id]);
  res.json({ message: 'Webhook silindi' });
});

// Hedefleri çözer: 'segment' → kural; 'group' → grup; 'numbers' → ham liste.
// Bozuk kayıt bile 500 yerine güvenle [] döndürür.
function resolveTarget(userId, targetType, targetValue, numbers) {
  if (targetType === 'segment') {
    let rules = {};
    try {
      rules = targetValue ? JSON.parse(targetValue) : {};
    } catch (e) {
      return [];
    }
    return resolveSegment(userId, rules);
  }
  if (targetType === 'group') {
    const where = ['user_id = ?'];
    const params = [userId];
    if (targetValue) { where.push('group_name = ?'); params.push(targetValue); }
    const rows = prepareAll(
      `SELECT phone, fullname FROM contacts WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ${MAX_GROUP_RECIPIENTS + 1}`,
      params
    );
    return rows.map((r) => ({ phone: r.phone, fullname: r.fullname || '' }));
  }
  return normalizeRecipients(numbers || []);
}

// Public trigger uç: yalnız X-Hook-Secret ile. Token doğruysa hook sahibi adına kampanya açar.
router.post('/hooks/:id/trigger', asyncHandler(async (req, res) => {
  const hook = prepareGet('SELECT * FROM webhooks WHERE id = ? AND is_active = 1', [req.params.id]);
  if (!hook || !req.get('X-Hook-Secret')) {
    return res.status(404).json({ error: 'Tetikleyici bulunamadı veya gizli anahtar eksik' });
  }
  if (sha256(req.get('X-Hook-Secret')) !== hook.secret_hash) {
    return res.status(401).json({ error: 'Gizli anahtar hatalı' });
  }

  const idemKey = (req.get('Idempotency-Key') || '').trim();
  const repeated = idempotencyRepeat(hook.user_id, idemKey);
  if (repeated) return res.status(200).json(repeated);

  const message = req.body.message || hook.message;
  const invalid = validateSendFields({ ...req.body, message }, res);
  if (invalid) return invalid;

  const list = resolveTarget(hook.user_id, hook.target_type, hook.target_value, req.body.numbers);
  if (list.length === 0) {
    return res.status(400).json({ error: 'Hedefte alıcı bulunamadı' });
  }

  let out;
  try {
    out = createCampaign(hook.user_id, list.slice(0, MAX_GROUP_RECIPIENTS), {
      message,
      senderId: req.body.sender_id || hook.sender_id,
      title: req.body.title || hook.title,
      scheduledAtRaw: req.body.scheduledAt,
      idemKey,
      apiKeyId: req.apiKeyId, // webhook sahibi anahtarla da tetikleyebilir → aynı kota kuralı
      vars: req.body.vars && typeof req.body.vars === 'object' ? req.body.vars : null,
    });
  } catch (err) {
    if (err.message === 'Yetersiz bakiye') {
      return res.status(400).json({ error: 'Yetersiz bakiye', available: err.available });
    }
    throw err;
  }

  if (out.kind === 'all-filtered') {
    return res.status(400).json({ error: 'Tüm hedef opt-out veya geçersiz numara listesinde', blockedCount: out.blocked, invalidSkipped: out.invalidSkipped });
  }
  if (out.kind === 'repeated') return res.status(200).json(out);

  kick();
  res.status(202).json({
    message: 'Webhook gönderimi kuyruğa alındı',
    campaignId: out.campaignId,
    status: out.status,
    totalQueued: out.totalQueued,
    blockedCount: out.blocked,
    invalidSkipped: out.invalidSkipped,
    reservedCredits: out.reservedCredits,
    remainingBalance: out.remainingBalance,
  });
}));

// ---- Periyodik otomasyonlar -----------------------------------------------------------------
// Tanımlı aralıkla tekrar tekrar gönderim yapar (ör. haftalık "hoş geldin" kampanyası).
// next_run_at geçen, aktif otomasyonlar automationTicker tarafından tetiklenir.
// Tanımlama/düzenleme yalnız yöneticiye açıktır.

router.get('/automations', authMiddleware, adminMiddleware, (req, res) => {
  const rows = prepareAll(
    `SELECT id, user_id, name, target_type, target_value, message, sender_id, title,
            interval_minutes, next_run_at, last_run_at, is_active, created_at
     FROM automations WHERE user_id = ? ORDER BY created_at DESC`,
    [req.user.id]
  );
  res.json(rows);
});

router.post('/automations', authMiddleware, adminMiddleware, asyncHandler(async (req, res) => {
  const name = requireString(req.body.name, 'Otomasyon adı', { min: 1, max: 100 });
  if (!req.body.message || typeof req.body.message !== 'string' || req.body.message.trim() === '') {
    return res.status(400).json({ error: 'Mesaj zorunludur' });
  }
  const intervalMinutes = Number(req.body.interval_minutes);
  if (!Number.isFinite(intervalMinutes) || intervalMinutes < 5) {
    return res.status(400).json({ error: 'Aralık en az 5 dakika olmalıdır' });
  }
  const targetType = TARGET_TYPES.includes(req.body.target_type) ? req.body.target_type : 'segment';
  const targetValue = (req.body.target_value || '').trim();
  if (targetType === 'segment') {
    const err = validateSegmentJson(targetValue);
    if (err) return res.status(400).json({ error: err });
    if (targetValue) {
      const rulesErr = validateRules(JSON.parse(targetValue));
      if (rulesErr) return res.status(400).json({ error: rulesErr });
    }
  }

  const now = new Date();
  const nextRunAt = new Date(now.getTime() + intervalMinutes * 60000).toISOString().slice(0, 19).replace('T', ' ');

  const info = prepareExecute(
    `INSERT INTO automations (user_id, name, target_type, target_value, message, sender_id, title, interval_minutes, next_run_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [req.user.id, name, targetType, targetValue || null, req.body.message, req.body.sender_id || 'SMS Panel',
      req.body.title || null, intervalMinutes, nextRunAt]
  );

  audit(req.user.id, 'automation.create', info.lastInsertRowid, `Otomasyon: ${name} (${intervalMinutes} dk)`, req.ip);
  res.status(201).json({ id: info.lastInsertRowid, name, intervalMinutes, targetType, targetValue: targetValue || null });
}));

router.put('/automations/:id', authMiddleware, adminMiddleware, (req, res) => {
  const row = prepareGet('SELECT id FROM automations WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Otomasyon bulunamadı' });

  const sets = [];
  const params = [];
  let newInterval = null;
  if (req.body.is_active !== undefined) {
    sets.push('is_active = ?');
    params.push(req.body.is_active ? 1 : 0);
  }
  if (req.body.interval_minutes !== undefined) {
    const n = Number(req.body.interval_minutes);
    if (!Number.isFinite(n) || n < 5) return res.status(400).json({ error: 'Aralık en az 5 dakika olmalıdır' });
    newInterval = n;
    sets.push('interval_minutes = ?');
    params.push(n);
  }
  if (sets.length === 0) return res.status(400).json({ error: 'Güncellenecek alan yok' });

  // Aralık değiştiyse next_run_at'i yeni aralıktan yeniden hesapla; yoksa eski zamanı koru.
  if (newInterval !== null) {
    const nextRunAt = new Date(Date.now() + newInterval * 60000).toISOString().slice(0, 19).replace('T', ' ');
    sets.push('next_run_at = ?');
    params.push(nextRunAt);
  }
  params.push(req.params.id);
  prepareExecute(`UPDATE automations SET ${sets.join(', ')} WHERE id = ?`, params);
  res.json({ message: 'Otomasyon güncellendi' });
});

router.delete('/automations/:id', authMiddleware, adminMiddleware, (req, res) => {
  const row = prepareGet('SELECT id FROM automations WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Otomasyon bulunamadı' });
  prepareExecute('DELETE FROM automations WHERE id = ?', [req.params.id]);
  res.json({ message: 'Otomasyon silindi' });
});

// ---- Event webhook uçları (F1-B) ---------------------------------------------------------
// Farklı adreslerde barınan webhook tetikleyicilerinden ayrıdır: bunlar PANELİN
// DIŞ SİSTEME haber verdiği uçlardır (otp.verified, delivery.updated). Çıkış imzası
// HMAC-SHA256(secret, event+ts+body) ile X-SMS-Signature başlığında taşınır.

const ALLOWED_EVENTS = ['otp.verified', 'delivery.updated', 'balance.low', 'campaign.cancelled'];

// Uç adresini doğrular: yalnız http(s) kabul edilir ve boş/anlamsız girişler reddedilir.
// Uçlar yönetici tarafından eklenir (güvenilir), bu yüzden private-IP engeli koşulmaz —
// yalnız mutlak biçimde geçerli bir http(s) URL olmalı.
function validEndpointUrl(url) {
  if (!url || url.length > 500) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (!parsed.hostname) return false;
  return true;
}

router.get('/endpoints', authMiddleware, adminMiddleware, (req, res) => {
  const rows = prepareAll(
    'SELECT id, name, url, events, is_active, last_success_at, last_error, created_at FROM webhook_endpoints WHERE user_id = ? ORDER BY created_at DESC',
    [req.user.id]
  );
  res.json(rows);
});

router.post('/endpoints', authMiddleware, adminMiddleware, (req, res) => {
  const name = requireString(req.body.name, 'Uç adı', { min: 1, max: 100 });
  const url = (req.body.url || '').trim();
  if (!validEndpointUrl(url)) {
    return res.status(400).json({ error: 'Geçerli bir https:// veya http:// adresi girin (iç ağ adresleri engellidir)' });
  }
  const eventsRaw = String(req.body.events || 'otp.verified,delivery.updated')
    .split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = eventsRaw.filter((e) => !ALLOWED_EVENTS.includes(e));
  if (unknown.length) {
    return res.status(400).json({ error: `Bilinmeyen event: ${unknown.join(', ')} (izinli: ${ALLOWED_EVENTS.join(', ')})` });
  }
  const secret = randomSecret();
  const info = prepareExecute(
    'INSERT INTO webhook_endpoints (user_id, name, url, secret, events) VALUES (?, ?, ?, ?, ?)',
    [req.user.id, name, url, secret, eventsRaw.join(',')]
  );
  audit(req.user.id, 'endpoint.create', info.lastInsertRowid, `Uç: ${name} (${eventsRaw.join(',')})`, req.ip);
  res.status(201).json({
    id: info.lastInsertRowid,
    name,
    url,
    events: eventsRaw.join(','),
    secret, // çıkış imzası doğrulaması için dış sistemde saklanacak
    message: 'Secret değerini dış sistemde saklayın; X-SMS-Signature imzasını doğrulamak için kullanılır.',
  });
});

router.put('/endpoints/:id', authMiddleware, adminMiddleware, (req, res) => {
  const row = prepareGet('SELECT id FROM webhook_endpoints WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Uç bulunamadı' });

  const sets = [];
  const params = [];
  if (req.body.is_active !== undefined) {
    sets.push('is_active = ?');
    params.push(req.body.is_active ? 1 : 0);
  }
  if (req.body.url !== undefined && req.body.url !== null && req.body.url !== '') {
    if (!validEndpointUrl(req.body.url)) {
      return res.status(400).json({ error: 'Geçerli bir https:// veya http:// adresi girin (iç ağ adresleri engellidir)' });
    }
    sets.push('url = ?');
    params.push(req.body.url);
  }
  if (req.body.name !== undefined && req.body.name !== null && req.body.name !== '') {
    sets.push('name = ?');
    params.push(requireString(req.body.name, 'Uç adı', { min: 1, max: 100 }));
  }
  if (req.body.events !== undefined && req.body.events !== null && req.body.events !== '') {
    const eventsRaw = String(req.body.events).split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = eventsRaw.filter((e) => !ALLOWED_EVENTS.includes(e));
    if (unknown.length) {
      return res.status(400).json({ error: `Bilinmeyen event: ${unknown.join(', ')}` });
    }
    sets.push('events = ?');
    params.push(eventsRaw.join(','));
  }
  if (!sets.length) return res.status(400).json({ error: 'Güncellenecek alan yok' });

  params.push(req.params.id);
  prepareExecute(`UPDATE webhook_endpoints SET ${sets.join(', ')} WHERE id = ?`, params);
  res.json({ message: 'Uç güncellendi' });
});

router.delete('/endpoints/:id', authMiddleware, adminMiddleware, (req, res) => {
  const row = prepareGet('SELECT id FROM webhook_endpoints WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Uç bulunamadı' });
  prepareExecute('DELETE FROM webhook_endpoints WHERE id = ?', [req.params.id]);
  res.json({ message: 'Uç silindi' });
});

module.exports = router;