const express = require('express');
const { prepareGet, prepareExecute, prepareAll, transaction, audit } = require('../models/db');
const { authAny, adminMiddleware, requireScope } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');
const { parsePagination } = require('../utils/validate');
const { smsMeta } = require('../utils/smsMeta');
const { normalizePhone } = require('../utils/phone');
const { kick } = require('../utils/sender');
const {
  MAX_RECIPIENTS, MAX_GROUP_RECIPIENTS, TZ_OFFSET_MIN,
  normalizeRecipients, idempotencyRepeat, validateSendFields, createCampaign, sendCampaignResponse,
  cancelCampaign, pauseCampaign, resumeCampaign,
} = require('../utils/campaign');
const { checkBalanceAlert } = require('../utils/alerts');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const router = express.Router();
const DATE_EXPR = `date(created_at, '${TZ_OFFSET_MIN} minutes')`;
const localDateKey = () => new Date(Date.now() + TZ_OFFSET_MIN * 60000).toISOString().slice(0, 10);

// Yalnızca bilinen ayar anahtarlarının yazılmasına izin ver
const ALLOWED_SETTINGS = new Set(['sms_per_credit']);

router.use(authAny);
// API anahtarıyla gelen isteklerin gönderim/sms yönetimi yetkisine sahip olmasını şart koş.
// Panel kullanıcısı (JWT) bu denetime tabi değildir. (Kota/scope zorunluluğu: sızıntıda
// anahtarın tüm hesabı yönetememesi için.)
router.use(requireScope('send'));

// ---- Dinamik segmentler (kural tabanlı hedef) ---------------------------------------------
const { validateRules, resolveSegment, countSegment } = require('../utils/segments');
// Kural nesnesi: yalnız bilinen alanları kabul eder (kötü niyetli/ekstra alanı yok sayar).
function sanitizeRules(body) {
  const allowed = ['group', 'search', 'phone_prefix', 'created_from', 'created_to', 'has_name', 'limit'];
  const out = {};
  for (const k of allowed) {
    if (body[k] !== undefined && body[k] !== null && body[k] !== '') out[k] = body[k];
  }
  return out;
}

// Segment listesi
router.get('/segments', (req, res) => {
  const rows = prepareAll('SELECT id, name, rules, created_at FROM segments WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  res.json(rows.map((r) => ({ ...r, rules: (() => { try { return JSON.parse(r.rules); } catch (e) { return {}; } })() })));
});

// Segment oluştur / güncelle (id verilirse günceller)
router.post('/segments', (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name || name.length > 100) return res.status(400).json({ error: 'Segment adı zorunludur (en fazla 100 karakter)' });

  const rules = sanitizeRules(req.body);
  const err = validateRules(rules);
  if (err) return res.status(400).json({ error: err });

  const rulesJson = JSON.stringify(rules);
  let segmentId;
  if (req.body.id) {
    const exists = prepareGet('SELECT id FROM segments WHERE id = ? AND user_id = ?', [req.body.id, req.user.id]);
    if (!exists) return res.status(404).json({ error: 'Segment bulunamadı' });
    prepareExecute('UPDATE segments SET name = ?, rules = ? WHERE id = ?', [name, rulesJson, req.body.id]);
    segmentId = req.body.id;
  } else {
    segmentId = prepareExecute('INSERT INTO segments (user_id, name, rules) VALUES (?, ?, ?)', [req.user.id, name, rulesJson]).lastInsertRowid;
  }

  // Önizleme: kaç kişi düşer (frontend'in "hedef büyüklüğü" göstermesi için)
  const count = countSegment(req.user.id, rules);
  res.status(req.body.id ? 200 : 201).json({ id: segmentId, name, rules, count, message: 'Segment kaydedildi' });
});

// Segment sil
router.delete('/segments/:id', (req, res) => {
  const row = prepareGet('SELECT id FROM segments WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Segment bulunamadı' });
  prepareExecute('DELETE FROM segments WHERE id = ?', [req.params.id]);
  res.json({ message: 'Segment silindi' });
});

// Segment önizleme sayacı (body: kural seti)
router.post('/segments/count', (req, res) => {
  const rules = sanitizeRules(req.body);
  const count = countSegment(req.user.id, rules);
  res.json({ count });
});

// Kayıtlı segmente gönderim (send/group'a benzer ama kural tabanlı)
router.post('/send/segment', asyncHandler(async (req, res) => {
  const userId = req.user.id;

  const invalid = validateSendFields(req.body, res);
  if (invalid) return invalid;

  const idemKey = (req.get('Idempotency-Key') || req.body.idempotencyKey || '').trim();
  const repeated = idempotencyRepeat(userId, idemKey);
  if (repeated) return res.status(200).json(repeated);

  // Ya kayıtlı segment id'si ya da gömülü kural seti kullanılır
  let rules;
  if (req.body.segmentId) {
    const seg = prepareGet('SELECT * FROM segments WHERE id = ? AND user_id = ?', [req.body.segmentId, userId]);
    if (!seg) return res.status(404).json({ error: 'Segment bulunamadı' });
    rules = (() => { try { return JSON.parse(seg.rules); } catch (e) { return {}; } })();
  } else {
    rules = sanitizeRules(req.body);
    const err = validateRules(rules);
    if (err) return res.status(400).json({ error: err });
  }
  // Ön koşul: kural seti anlamlı bir hedef tarif etmeli
  if (Object.keys(rules).length === 0) {
    return res.status(400).json({ error: 'Segment kuralı veya segmentId gönderilmelidir' });
  }

  const list = resolveSegment(userId, rules, MAX_GROUP_RECIPIENTS);
  if (list.length === 0) {
    return res.status(400).json({ error: 'Segment ile eşleşen kişi bulunamadı' });
  }
  if (list.length > MAX_GROUP_RECIPIENTS) {
    return res.status(400).json({ error: `Segment en fazla ${MAX_GROUP_RECIPIENTS} alıcı içerebilir` });
  }

  let out;
  try {
    out = createCampaign(userId, list, {
      message: req.body.message,
      senderId: req.body.senderId,
      title: req.body.title,
      scheduledAtRaw: req.body.scheduledAt,
      idemKey,
      apiKeyId: req.apiKeyId,
      vars: req.body.vars && typeof req.body.vars === 'object' ? req.body.vars : null,
    });
  } catch (err) {
    if (err.message === 'Yetersiz bakiye') {
      return res.status(400).json({ error: 'Yetersiz bakiye', required: err.required, available: err.available });
    }
    throw err;
  }

  if (out.kind === 'all-filtered') {
    return res.status(400).json({ error: 'Segmentteki kişilerin tümü opt-out veya geçersiz numara listesinde', blockedCount: out.blocked, invalidSkipped: out.invalidSkipped });
  }
  if (out.kind === 'repeated') return res.status(200).json(out);

  kick();
  return sendCampaignResponse(res, out);
}));

router.post('/send', asyncHandler(async (req, res) => {
  const { recipients } = req.body;
  const userId = req.user.id;

  const invalid = validateSendFields(req.body, res);
  if (invalid) return invalid;

  const idemKey = (req.get('Idempotency-Key') || req.body.idempotencyKey || '').trim();
  const repeated = idempotencyRepeat(userId, idemKey);
  if (repeated) return res.status(200).json(repeated);

  const recipientList = normalizeRecipients(recipients);
  if (recipientList.length === 0) {
    return res.status(400).json({ error: 'Geçerli alıcı numarası bulunamadı' });
  }
  if (recipientList.length > MAX_RECIPIENTS) {
    return res.status(400).json({ error: `Tek istekte en fazla ${MAX_RECIPIENTS} alıcı gönderilebilir` });
  }

  let out;
  try {
    out = createCampaign(userId, recipientList, {
      message: req.body.message,
      senderId: req.body.senderId,
      title: req.body.title,
      scheduledAtRaw: req.body.scheduledAt,
      idemKey,
      apiKeyId: req.apiKeyId,
      vars: req.body.vars && typeof req.body.vars === 'object' ? req.body.vars : null,
    });
  } catch (err) {
    if (err.message === 'Yetersiz bakiye') {
      return res.status(400).json({ error: 'Yetersiz bakiye', required: err.required, available: err.available });
    }
    throw err;
  }

  if (out.kind === 'all-filtered') {
    return res.status(400).json({
      error: 'Tüm alıcılar SMS almayı reddetmiş (opt-out) veya geçersiz numara kaydı var',
      blockedCount: out.blocked,
      invalidSkipped: out.invalidSkipped,
    });
  }
  if (out.kind === 'repeated') return res.status(200).json(out);

  kick(); // worker'ı hemen tetikle (zamanlanmış değilse hemen işlemeye başlar)
  return sendCampaignResponse(res, out);
}));

// Rehber gruplarından server tarafında alıcı toplayarak toplu gönderim. Milyonluk listeler
// istemciye taşınmaz; doğrudan DB'den çekilir ve parçalı yazılır (kara cuma blast senaryosu).
router.post('/send/group', asyncHandler(async (req, res) => {
  const userId = req.user.id;

  const invalid = validateSendFields(req.body, res);
  if (invalid) return invalid;

  const idemKey = (req.get('Idempotency-Key') || req.body.idempotencyKey || '').trim();
  const repeated = idempotencyRepeat(userId, idemKey);
  if (repeated) return res.status(200).json(repeated);

  const group = (req.body.group || '').trim();
  const where = ['user_id = ?'];
  const params = [userId];
  if (group) { where.push('group_name = ?'); params.push(group); }

  const rows = prepareAll(
    `SELECT phone, fullname FROM contacts WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ${MAX_GROUP_RECIPIENTS + 1}`,
    params
  );
  if (rows.length === 0) {
    return res.status(400).json({ error: group ? `'${group}' grubunda kişi bulunamadı` : 'Rehberde kişi bulunamadı' });
  }
  if (rows.length > MAX_GROUP_RECIPIENTS) {
    return res.status(400).json({
      error: `Tek kampanyada en fazla ${MAX_GROUP_RECIPIENTS} alıcı gönderilebilir (env MAX_GROUP_RECIPIENTS ile artırılabilir)`,
    });
  }

  const list = rows.map((r) => ({ phone: r.phone, fullname: r.fullname || '' }));
  let out;
  try {
    out = createCampaign(userId, list, {
      message: req.body.message,
      senderId: req.body.senderId,
      title: req.body.title,
      scheduledAtRaw: req.body.scheduledAt,
      idemKey,
      apiKeyId: req.apiKeyId,
      vars: req.body.vars && typeof req.body.vars === 'object' ? req.body.vars : null,
    });
  } catch (err) {
    if (err.message === 'Yetersiz bakiye') {
      return res.status(400).json({ error: 'Yetersiz bakiye', required: err.required, available: err.available });
    }
    throw err;
  }

  if (out.kind === 'all-filtered') {
    return res.status(400).json({
      error: 'Seçilen alıcıların tümü opt-out veya geçersiz numara listesinde',
      blockedCount: out.blocked,
      invalidSkipped: out.invalidSkipped,
    });
  }
  if (out.kind === 'repeated') return res.status(200).json(out);

  kick();
  return sendCampaignResponse(res, out);
}));

// Tek kampanyanın anlık ilerlemesi (frontend polling için)
router.get('/campaigns/:id', (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const campaign = isAdmin
    ? prepareGet('SELECT c.*, u.username FROM campaigns c LEFT JOIN users u ON c.user_id = u.id WHERE c.id = ?', [req.params.id])
    : prepareGet('SELECT * FROM campaigns WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);

  if (!campaign) return res.status(404).json({ error: 'Kampanya bulunamadı' });

  const processed = campaign.sent_count + campaign.failed_count;
  const progress = campaign.total_count > 0 ? Math.round((processed / campaign.total_count) * 100) : 100;
  res.json({ ...campaign, processed, progress });
});

// Kampanya iptal: devam eden/bekleyen gönderimi durdurur ve kalan krediyi iade eder.
router.post('/campaigns/:id/cancel', (req, res) => {
  const userId = req.user.role === 'admin' ? null : req.user.id;
  const result = cancelCampaign(parseInt(req.params.id, 10), userId);
  if (result.error) return res.status(400).json({ error: result.error });
  audit(req.user.id, 'campaign.cancel', parseInt(req.params.id, 10), `İade: ${result.refund}`, req.ip);
  res.json(result);
});

// Kampanya duraklat: gönderimi durdurur ama kredi iade etmez (devam edilebilir).
router.post('/campaigns/:id/pause', (req, res) => {
  const userId = req.user.role === 'admin' ? null : req.user.id;
  const result = pauseCampaign(parseInt(req.params.id, 10), userId);
  if (result.error) return res.status(400).json({ error: result.error });
  audit(req.user.id, 'campaign.pause', parseInt(req.params.id, 10), '', req.ip);
  res.json(result);
});

// Kampanya devam: duraklatılmış kampanyayı kaldığı yerden devam ettirir.
router.post('/campaigns/:id/resume', (req, res) => {
  const userId = req.user.role === 'admin' ? null : req.user.id;
  const result = resumeCampaign(parseInt(req.params.id, 10), userId);
  if (result.error) return res.status(400).json({ error: result.error });
  audit(req.user.id, 'campaign.resume', parseInt(req.params.id, 10), '', req.ip);
  kick();
  res.json(result);
});

// Kampanya alıcı listesi (detay sayfası için, sayfalı)
router.get('/campaigns/:id/recipients', (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const camp = isAdmin
    ? prepareGet('SELECT id FROM campaigns WHERE id = ?', [req.params.id])
    : prepareGet('SELECT id FROM campaigns WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!camp) return res.status(404).json({ error: 'Kampanya bulunamadı' });

  const { page, limit, offset } = parsePagination(req.query);
  const rows = prepareAll(
    `SELECT * FROM campaign_recipients WHERE campaign_id = ? ORDER BY id ASC LIMIT ? OFFSET ?`,
    [req.params.id, limit, offset]
  );
  const count = prepareGet('SELECT COUNT(*) as total FROM campaign_recipients WHERE campaign_id = ?', [req.params.id]);
  res.json({ recipients: rows, total: count?.total || 0, page, limit });
});

router.get('/history', (req, res) => {
  const userId = req.user.id;
  const status = req.query.status || 'all';
  const { page, limit, offset } = parsePagination(req.query);

  // Build query based on role and optional status filter
  let logs = [];
  if (req.user.role === 'admin') {
    if (status && status !== 'all') {
      logs = prepareAll(
        'SELECT sl.*, u.username, u.fullname FROM sms_logs sl LEFT JOIN users u ON sl.user_id = u.id WHERE sl.status = ? ORDER BY sl.created_at DESC LIMIT ? OFFSET ?',
        [status, limit, offset]
      );
    } else {
      logs = prepareAll(
        'SELECT sl.*, u.username, u.fullname FROM sms_logs sl LEFT JOIN users u ON sl.user_id = u.id ORDER BY sl.created_at DESC LIMIT ? OFFSET ?',
        [limit, offset]
      );
    }
  } else {
    if (status && status !== 'all') {
      logs = prepareAll(
        'SELECT * FROM sms_logs WHERE user_id = ? AND status = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
        [userId, status, limit, offset]
      );
    } else {
      logs = prepareAll(
        'SELECT * FROM sms_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
        [userId, limit, offset]
      );
    }
  }

  const countQuery = req.user.role === 'admin'
    ? status && status !== 'all'
      ? prepareGet('SELECT COUNT(*) as total FROM sms_logs WHERE status = ?', [status])
      : prepareGet('SELECT COUNT(*) as total FROM sms_logs')
    : status && status !== 'all'
      ? prepareGet('SELECT COUNT(*) as total FROM sms_logs WHERE user_id = ? AND status = ?', [userId, status])
      : prepareGet('SELECT COUNT(*) as total FROM sms_logs WHERE user_id = ?', [userId]);

  const total = countQuery?.total || 0;

  res.json({ logs, total, page, limit });
});


// ---- Gönderici başlığı havuzu (rotasyon) ----
router.get('/sender-ids', (req, res) => {
  const user = prepareGet('SELECT sender_ids, sender_rotation FROM users WHERE id = ?', [req.user.id]);
  let pool = [];
  try { pool = JSON.parse(user?.sender_ids || '[]'); } catch (e) { pool = []; }
  res.json({ senderIds: pool, rotation: user?.sender_rotation || 'none' });
});

router.put('/sender-ids', (req, res) => {
  const { senderIds, rotation } = req.body;
  if (rotation && !['none', 'random'].includes(rotation)) {
    return res.status(400).json({ error: "Rotation 'none' veya 'random' olmalıdır" });
  }
  let pool = [];
  if (Array.isArray(senderIds)) {
    pool = senderIds
      .map((s) => (typeof s === 'string' ? s.trim() : ''))
      .filter((s) => s.length > 0 && s.length <= 11);
  }
  const poolJson = pool.length > 0 ? JSON.stringify(pool) : null;
  prepareExecute('UPDATE users SET sender_ids = ?, sender_rotation = ? WHERE id = ?', [
    poolJson,
    rotation || 'none',
    req.user.id,
  ]);
  res.json({ senderIds: pool, rotation: rotation || 'none', message: 'Gönderici başlıkları güncellendi' });
});

// ---- SIM bank (çoklu SIM kartı havuzu) ----
router.get('/sim-cards', (req, res) => {
  const sims = prepareAll('SELECT * FROM sim_cards WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  const user = prepareGet('SELECT sim_rotation FROM users WHERE id = ?', [req.user.id]);
  res.json({ simCards: sims, rotation: user?.sim_rotation || 'none' });
});

router.post('/sim-cards', (req, res) => {
  const { phone, operator, label, provider, api_key, api_secret, from_number, api_url, extra } = req.body;
  const normalized = normalizePhone(phone);
  if (!normalized) {
    return res.status(400).json({ error: 'Geçerli telefon numarası zorunludur' });
  }
  const existing = prepareGet('SELECT id FROM sim_cards WHERE user_id = ? AND phone = ?', [req.user.id, normalized]);
  if (existing) {
    return res.status(409).json({ error: 'Bu SIM kartı zaten kayıtlı' });
  }
  const allowedProviders = ['twilio', 'vonage', 'plivo', 'msg91', 'infobip', 'httpapi', 'mock'];
  const simProvider = allowedProviders.includes(provider) ? provider : 'twilio';
  const extraJson = extra ? JSON.stringify(extra) : null;
  const info = prepareExecute(
    'INSERT INTO sim_cards (user_id, phone, operator, label, provider, api_key, api_secret, from_number, api_url, extra) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [req.user.id, normalized, operator || null, label || null, simProvider, api_key || null, api_secret || null, from_number || null, api_url || null, extraJson]
  );
  res.status(201).json({ id: info.lastInsertRowid, phone: normalized, operator: operator || null, label: label || null, provider: simProvider });
});

router.put('/sim-cards/:id', (req, res) => {
  const sim = prepareGet('SELECT * FROM sim_cards WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!sim) return res.status(404).json({ error: 'SIM kartı bulunamadı' });

  const { operator, label, is_active, provider, api_key, api_secret, from_number, api_url, extra } = req.body;
  const fields = [];
  const params = [];
  if (operator !== undefined) { fields.push('operator = ?'); params.push(operator || null); }
  if (label !== undefined) { fields.push('label = ?'); params.push(label || null); }
  if (is_active !== undefined) { fields.push('is_active = ?'); params.push(is_active ? 1 : 0); }
  if (provider !== undefined) { fields.push('provider = ?'); params.push(provider || 'twilio'); }
  if (api_key !== undefined) { fields.push('api_key = ?'); params.push(api_key || null); }
  if (api_secret !== undefined) { fields.push('api_secret = ?'); params.push(api_secret || null); }
  if (from_number !== undefined) { fields.push('from_number = ?'); params.push(from_number || null); }
  if (api_url !== undefined) { fields.push('api_url = ?'); params.push(api_url || null); }
  if (extra !== undefined) { fields.push('extra = ?'); params.push(extra ? JSON.stringify(extra) : null); }
  if (fields.length === 0) return res.json(sim);

  params.push(req.params.id);
  prepareExecute(`UPDATE sim_cards SET ${fields.join(', ')} WHERE id = ?`, params);
  res.json({ message: 'SIM kartı güncellendi' });
});

router.delete('/sim-cards/:id', (req, res) => {
  const sim = prepareGet('SELECT id FROM sim_cards WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!sim) return res.status(404).json({ error: 'SIM kartı bulunamadı' });
  prepareExecute('DELETE FROM sim_cards WHERE id = ?', [req.params.id]);
  res.json({ message: 'SIM kartı silindi' });
});

router.put('/sim-rotation', (req, res) => {
  const { rotation } = req.body;
  if (rotation && !['none', 'round-robin'].includes(rotation)) {
    return res.status(400).json({ error: "Rotation 'none' veya 'round-robin' olmalıdır" });
  }
  prepareExecute('UPDATE users SET sim_rotation = ? WHERE id = ?', [rotation || 'none', req.user.id]);
  res.json({ rotation: rotation || 'none', message: 'SIM rotasyonu güncellendi' });
});

// ---- Otomatik mesaj başlığı (samimi giriş + boşluk + mesaj) ----
router.get('/message-headers', (req, res) => {
  const headers = prepareAll('SELECT * FROM message_headers WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  const user = prepareGet('SELECT auto_header, auto_header_lines FROM users WHERE id = ?', [req.user.id]);
  res.json({
    headers,
    autoHeader: user?.auto_header === 1,
    autoHeaderLines: user?.auto_header_lines || 3,
  });
});

router.post('/message-headers', (req, res) => {
  const { text } = req.body;
  if (!text || !text.trim()) {
    return res.status(400).json({ error: 'Başlık metni zorunludur' });
  }
  if (text.length > 100) {
    return res.status(400).json({ error: 'Başlık en fazla 100 karakter olabilir' });
  }
  const info = prepareExecute(
    'INSERT INTO message_headers (user_id, text) VALUES (?, ?)',
    [req.user.id, text.trim()]
  );
  res.status(201).json({ id: info.lastInsertRowid, text: text.trim() });
});

router.delete('/message-headers/:id', (req, res) => {
  const row = prepareGet('SELECT id FROM message_headers WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!row) return res.status(404).json({ error: 'Başlık bulunamadı' });
  prepareExecute('DELETE FROM message_headers WHERE id = ?', [req.params.id]);
  res.json({ message: 'Başlık silindi' });
});

router.put('/auto-header', (req, res) => {
  const { enabled, lines } = req.body;
  if (lines !== undefined && (lines < 1 || lines > 10)) {
    return res.status(400).json({ error: 'Satır sayısı 1-10 arasında olmalıdır' });
  }
  prepareExecute('UPDATE users SET auto_header = ?, auto_header_lines = ? WHERE id = ?', [
    enabled ? 1 : 0,
    lines || 3,
    req.user.id,
  ]);
  res.json({ enabled: !!enabled, lines: lines || 3, message: 'Otomatik başlık ayarı güncellendi' });
});

router.get('/balance', (req, res) => {
  const user = prepareGet('SELECT balance FROM users WHERE id = ?', [req.user.id]);

  const transactions = prepareAll(
    'SELECT * FROM balance_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
    [req.user.id]
  );

  const today = localDateKey();
  const todaySms = prepareGet(
    `SELECT COUNT(*) as count FROM sms_logs WHERE user_id = ? AND status = 'sent' AND ${DATE_EXPR} = ?`,
    [req.user.id, today]
  );

  res.json({
    balance: user?.balance || 0,
    todaySent: todaySms?.count || 0,
    transactions
  });
});

router.post('/balance/add', adminMiddleware, (req, res) => {
  const { userId, amount, description } = req.body;
  if (!userId || !amount || amount <= 0) {
    return res.status(400).json({ error: 'Kullanıcı ID ve pozitif miktar zorunludur' });
  }

  const target = prepareGet('SELECT id FROM users WHERE id = ?', [userId]);
  if (!target) {
    return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
  }

  prepareExecute('UPDATE users SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [amount, userId]);
  prepareExecute(
    'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
    [userId, amount, 'add', description || 'Admin tarafından bakiye eklendi']
  );

  audit(req.user.id, 'balance.add', userId, `Tutar: ${amount}`, req.ip);
  checkBalanceAlert(userId); // Bakiye eklendiyse alarm gerekmez ama eşik mantığını günceller

  const user = prepareGet('SELECT username, balance FROM users WHERE id = ?', [userId]);

  res.json({ message: `${user.username} kullanıcısına ${amount} kredi eklendi`, newBalance: user.balance });
});

router.get('/templates', (req, res) => {
  const templates = prepareAll('SELECT * FROM sms_templates WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  res.json(templates);
});

router.post('/templates', (req, res) => {
  const { title, content } = req.body;
  if (!title || !content) {
    return res.status(400).json({ error: 'Başlık ve içerik zorunludur' });
  }

  prepareExecute(
    'INSERT INTO sms_templates (user_id, title, content) VALUES (?, ?, ?)',
    [req.user.id, title, content]
  );

  res.status(201).json({ title, content });
});

router.delete('/templates/:id', (req, res) => {
  const template = prepareGet('SELECT * FROM sms_templates WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!template) {
    return res.status(404).json({ error: 'Şablon bulunamadı' });
  }

  prepareExecute('DELETE FROM sms_templates WHERE id = ?', [req.params.id]);
  res.json({ message: 'Şablon silindi' });
});

router.get('/contacts', (req, res) => {
  const { page, limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
  const search = (req.query.search || '').trim();
  const group = (req.query.group || '').trim();

  const where = ['user_id = ?'];
  const params = [req.user.id];
  if (search) {
    where.push('(phone LIKE ? OR fullname LIKE ?)');
    params.push(`%${search}%`, `%${search}%`);
  }
  if (group) {
    where.push('group_name = ?');
    params.push(group);
  }
  const whereSql = where.join(' AND ');

  const contacts = prepareAll(
    `SELECT * FROM contacts WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const total = prepareGet(`SELECT COUNT(*) AS c FROM contacts WHERE ${whereSql}`, params)?.c || 0;

  res.json({ contacts, total, page, limit });
});

// Grup adları ve kişi sayıları (filtre ve SendSMS grup seçimi için)
router.get('/contacts/groups', (req, res) => {
  const groups = prepareAll(
    'SELECT group_name, COUNT(*) AS count FROM contacts WHERE user_id = ? GROUP BY group_name ORDER BY group_name',
    [req.user.id]
  );
  res.json(groups);
});

// "Tümünü seç" için: filtreye uyan kişilerin telefon+ismi (üst sınırlı)
router.get('/contacts/select', (req, res) => {
  const search = (req.query.search || '').trim();
  const group = (req.query.group || '').trim();
  const where = ['user_id = ?'];
  const params = [req.user.id];
  if (search) { where.push('(phone LIKE ? OR fullname LIKE ?)'); params.push(`%${search}%`, `%${search}%`); }
  if (group) { where.push('group_name = ?'); params.push(group); }

  const rows = prepareAll(
    `SELECT phone, fullname, group_name FROM contacts WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 5000`,
    params
  );
  res.json(rows);
});

router.post('/contacts', (req, res) => {
  const { phone, fullname, group_name } = req.body;
  const normalized = normalizePhone(phone);
  if (!normalized) {
    return res.status(400).json({ error: 'Geçerli telefon numarası zorunludur' });
  }

  const existing = prepareGet('SELECT id FROM contacts WHERE user_id = ? AND phone = ?', [req.user.id, normalized]);
  if (existing) {
    return res.status(409).json({ error: 'Bu numara zaten kayıtlı' });
  }

  const info = prepareExecute(
    'INSERT INTO contacts (user_id, phone, fullname, group_name) VALUES (?, ?, ?, ?)',
    [req.user.id, normalized, fullname || '', group_name || 'Genel']
  );

  res.status(201).json({ id: info.lastInsertRowid, phone: normalized, fullname, group_name: group_name || 'Genel' });
});

// Toplu kişi içe aktarma: [{phone, fullname, group_name}] listesi. Numaralar normalize edilir,
// tekrar edenler ve zaten kayıtlı olanlar atlanır. Tümü tek transaction'da yazılır.
router.post('/contacts/bulk', (req, res) => {
  const { contacts } = req.body;
  if (!Array.isArray(contacts) || contacts.length === 0) {
    return res.status(400).json({ error: 'Kişi listesi zorunludur' });
  }

  let added = 0;
  let skipped = 0;
  const seen = new Set();

  transaction(() => {
    const insert = 'INSERT OR IGNORE INTO contacts (user_id, phone, fullname, group_name) VALUES (?, ?, ?, ?)';
    for (const c of contacts) {
      const phone = normalizePhone(typeof c === 'string' ? c : c.phone);
      if (!phone || seen.has(phone)) { skipped++; continue; }
      seen.add(phone);
      const info = prepareExecute(insert, [
        req.user.id,
        phone,
        (typeof c === 'object' && c.fullname) ? c.fullname : '',
        (typeof c === 'object' && c.group_name) ? c.group_name : 'Genel',
      ]);
      if (info.changes > 0) added++; else skipped++;
    }
  });

  res.json({ message: `${added} kişi eklendi, ${skipped} atlandı`, added, skipped });
});

router.delete('/contacts/:id', (req, res) => {
  const contact = prepareGet('SELECT * FROM contacts WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!contact) {
    return res.status(404).json({ error: 'Kişi bulunamadı' });
  }
  prepareExecute('DELETE FROM contacts WHERE id = ?', [req.params.id]);
  res.json({ message: 'Kişi silindi' });
});

// Kişi düzenleme: gönderilen alanlar güncellenir, gönderilmeyenler korunur
router.put('/contacts/:id', (req, res) => {
  const contact = prepareGet('SELECT * FROM contacts WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!contact) {
    return res.status(404).json({ error: 'Kişi bulunamadı' });
  }

  const fullname = req.body.fullname !== undefined ? (req.body.fullname || '') : contact.fullname;
  const group_name = req.body.group_name !== undefined ? (req.body.group_name || 'Genel') : contact.group_name;

  let phone = contact.phone;
  if (req.body.phone !== undefined) {
    const normalized = normalizePhone(req.body.phone);
    if (!normalized) {
      return res.status(400).json({ error: 'Geçerli telefon numarası zorunludur' });
    }
    if (normalized !== contact.phone) {
      const dup = prepareGet('SELECT id FROM contacts WHERE user_id = ? AND phone = ?', [req.user.id, normalized]);
      if (dup) {
        return res.status(409).json({ error: 'Bu numara zaten başka bir kişide kayıtlı' });
      }
    }
    phone = normalized;
  }

  prepareExecute(
    'UPDATE contacts SET phone = ?, fullname = ?, group_name = ? WHERE id = ?',
    [phone, fullname, group_name, req.params.id]
  );
  res.json({ id: parseInt(req.params.id), phone, fullname, group_name });
});

router.get('/dashboard', (req, res) => {
  const userId = req.user.role === 'admin' ? null : req.user.id;

  const totalSms = prepareGet(
    userId
      ? 'SELECT COUNT(*) as cnt FROM sms_logs WHERE user_id = ?'
      : 'SELECT COUNT(*) as cnt FROM sms_logs',
    userId ? [userId] : []
  );

  const totalSent = prepareGet(
    userId
      ? "SELECT COUNT(*) as cnt FROM sms_logs WHERE user_id = ? AND status = 'sent'"
      : "SELECT COUNT(*) as cnt FROM sms_logs WHERE status = 'sent'",
    userId ? [userId] : []
  );

  const totalFailed = prepareGet(
    userId
      ? "SELECT COUNT(*) as cnt FROM sms_logs WHERE user_id = ? AND status = 'failed'"
      : "SELECT COUNT(*) as cnt FROM sms_logs WHERE status = 'failed'",
    userId ? [userId] : []
  );

  const today = localDateKey();
  const todaySMS = prepareGet(
    userId
      ? `SELECT COUNT(*) as cnt FROM sms_logs WHERE user_id = ? AND status = 'sent' AND ${DATE_EXPR} = ?`
      : `SELECT COUNT(*) as cnt FROM sms_logs WHERE status = 'sent' AND ${DATE_EXPR} = ?`,
    userId ? [userId, today] : [today]
  );

  const userBalance = prepareGet('SELECT balance FROM users WHERE id = ?', [req.user.id]);

  let totalUsers = 0;
  let activeUsers = 0;
  if (req.user.role === 'admin') {
    totalUsers = prepareGet('SELECT COUNT(*) as cnt FROM users')?.cnt || 0;
    activeUsers = prepareGet('SELECT COUNT(*) as cnt FROM users WHERE is_active = 1')?.cnt || 0;
  }

  // Son 14 günün günlük gönderim trendi (grafik için) — yerel güne göre grupla
  const trendRows = prepareAll(
    userId
      ? `SELECT ${DATE_EXPR} AS day,
                SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM sms_logs WHERE user_id = ? AND created_at >= datetime('now', '${-TZ_OFFSET_MIN} minutes', '-13 days')
         GROUP BY day ORDER BY day`
      : `SELECT ${DATE_EXPR} AS day,
                SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM sms_logs WHERE created_at >= datetime('now', '${-TZ_OFFSET_MIN} minutes', '-13 days')
         GROUP BY day ORDER BY day`,
    userId ? [userId] : []
  );

  // Eksik günleri 0 ile doldurarak 14 günlük tam seri üret (yerel gün değerleri)
  const byDay = Object.fromEntries(trendRows.map((r) => [r.day, r]));
  const trend = [];
  const now = new Date(Date.now() + TZ_OFFSET_MIN * 60000);
  for (let i = 13; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const key = d.toISOString().split('T')[0];
    const row = byDay[key];
    trend.push({ day: key, sent: row?.sent || 0, failed: row?.failed || 0 });
  }

  // Sağlayıcı bazlı dağılım
  const providerRows = prepareAll(
    userId
      ? 'SELECT provider, COUNT(*) AS cnt FROM sms_logs WHERE user_id = ? GROUP BY provider'
      : 'SELECT provider, COUNT(*) AS cnt FROM sms_logs GROUP BY provider',
    userId ? [userId] : []
  );

  res.json({
    totalSMS: totalSms?.cnt || 0,
    totalSent: totalSent?.cnt || 0,
    totalFailed: totalFailed?.cnt || 0,
    todaySMS: todaySMS?.cnt || 0,
    balance: userBalance?.balance || 0,
    totalUsers,
    activeUsers,
    trend,
    providers: providerRows,
  });
});

// Mesaj metninin segment/kredi maliyetini önizler (gönderim öncesi tahmin)
router.post('/estimate', (req, res) => {
  const { message, recipientCount = 1 } = req.body;
  const smsPerCredit = parseFloat(
    (prepareGet('SELECT value FROM settings WHERE key = ?', ['sms_per_credit']) || {}).value || '1'
  );
  const meta = smsMeta(message || '');
  const segments = Math.max(1, meta.segments);
  const perMessage = segments * smsPerCredit;
  res.json({
    encoding: meta.encoding,
    length: meta.length,
    segments,
    creditPerMessage: perMessage,
    totalCredits: perMessage * (parseInt(recipientCount) || 1),
  });
});

// Kampanya listesi
router.get('/campaigns', (req, res) => {
  const { page, limit, offset } = parsePagination(req.query);
  const isAdmin = req.user.role === 'admin';

  const campaigns = isAdmin
    ? prepareAll(
        'SELECT c.*, u.username FROM campaigns c LEFT JOIN users u ON c.user_id = u.id ORDER BY c.created_at DESC LIMIT ? OFFSET ?',
        [limit, offset]
      )
    : prepareAll(
        'SELECT * FROM campaigns WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
        [req.user.id, limit, offset]
      );

  const total = isAdmin
    ? prepareGet('SELECT COUNT(*) AS total FROM campaigns')?.total || 0
    : prepareGet('SELECT COUNT(*) AS total FROM campaigns WHERE user_id = ?', [req.user.id])?.total || 0;

  res.json({ campaigns, total, page, limit });
});

// Geçmişi CSV olarak dışa aktar
router.get('/history/export', (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const logs = isAdmin
    ? prepareAll('SELECT sl.*, u.username FROM sms_logs sl LEFT JOIN users u ON sl.user_id = u.id ORDER BY sl.created_at DESC LIMIT 10000')
    : prepareAll('SELECT * FROM sms_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 10000', [req.user.id]);

  const esc = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    // CSV formül enjeksiyonu koruması: = + - @ ile başlayan hücreleri Excel formül olarak
    // çalıştırmasın diye başına tek tırnak eklenir (ör. alıcı adı "=WEBSERVICE(...)").
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const header = ['Tarih', 'Alıcı', 'Mesaj', 'Başlık', 'Durum', 'Sağlayıcı', 'Kredi'];
  const rows = logs.map((l) =>
    [l.created_at, l.recipient, l.message, l.sender_id, l.status, l.provider, l.credits_used].map(esc).join(',')
  );
  const csv = '﻿' + header.join(',') + '\n' + rows.join('\n'); // BOM: Excel Türkçe uyumu

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="sms-gecmis.csv"');
  res.send(csv);
});

// ---- KVKK opt-out (SMS almak istemeyen numaralar) ----
router.get('/opt-outs', (req, res) => {
  const { page, limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
  const search = (req.query.search || '').trim();

  const where = ['user_id = ?'];
  const params = [req.user.id];
  if (search) { where.push('phone LIKE ?'); params.push(`%${search}%`); }
  const whereSql = where.join(' AND ');

  const list = prepareAll(
    `SELECT * FROM opt_outs WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const total = prepareGet(`SELECT COUNT(*) AS c FROM opt_outs WHERE ${whereSql}`, params)?.c || 0;

  res.json({ optOuts: list, total, page, limit });
});

router.post('/opt-outs', (req, res) => {
  const { phone, reason } = req.body;
  const normalized = normalizePhone(phone);
  if (!normalized) {
    return res.status(400).json({ error: 'Geçerli telefon numarası zorunludur' });
  }
  prepareExecute(
    'INSERT OR IGNORE INTO opt_outs (user_id, phone, reason) VALUES (?, ?, ?)',
    [req.user.id, normalized, reason || null]
  );
  // İYS/KVKK denetimi: ret rızası (consent=0) bir kanal/source ile loglanır.
  prepareExecute(
    'INSERT INTO consent_logs (user_id, phone, consent, channel, source, ip) VALUES (?, ?, 0, ?, ?, ?)',
    [req.user.id, normalized, (req.body.channel || 'panel').slice(0, 50), (req.body.source || 'opt-out').slice(0, 100), req.ip]
  );
  res.status(201).json({ phone: normalized, reason: reason || null });
});

router.delete('/opt-outs/:id', (req, res) => {
  const row = prepareGet('SELECT id FROM opt_outs WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!row) {
    return res.status(404).json({ error: 'Kayıt bulunamadı' });
  }
  prepareExecute('DELETE FROM opt_outs WHERE id = ?', [req.params.id]);
  res.json({ message: 'Numara opt-out listesinden çıkarıldı' });
});

// ---- Eski/geçersiz numaralar (otomatik tespit + manuel yönetim) ----
// Gönderimde sağlayıcının "geçersiz numara" döndürdüğü numaralar worker tarafından
// otomatik listelenir; /send bu listeyi her gönderimde filtreler (opt-out gibi).
router.get('/invalid-numbers', (req, res) => {
  const { page, limit, offset } = parsePagination(req.query, { defaultLimit: 50, maxLimit: 200 });
  const search = (req.query.search || '').trim();

  const where = ['user_id = ?'];
  const params = [req.user.id];
  if (search) { where.push('phone LIKE ?'); params.push(`%${search}%`); }
  const whereSql = where.join(' AND ');

  const list = prepareAll(
    `SELECT * FROM invalid_numbers WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const total = prepareGet(`SELECT COUNT(*) AS c FROM invalid_numbers WHERE ${whereSql}`, params)?.c || 0;

  res.json({ invalidNumbers: list, total, page, limit });
});

router.post('/invalid-numbers', (req, res) => {
  const { phone, reason } = req.body;
  const normalized = normalizePhone(phone);
  if (!normalized) {
    return res.status(400).json({ error: 'Geçerli telefon numarası zorunludur' });
  }
  prepareExecute(
    'INSERT OR IGNORE INTO invalid_numbers (user_id, phone, reason, provider) VALUES (?, ?, ?, ?)',
    [req.user.id, normalized, reason || 'manuel', 'manual']
  );
  res.status(201).json({ phone: normalized, reason: reason || 'manuel' });
});

// Toplu numara ekleme: [{phone}] veya {phone, fullname} listesi. Tekrarlar atlanır.
router.post('/invalid-numbers/bulk', (req, res) => {
  const list = Array.isArray(req.body.numbers) ? req.body.numbers : [];
  const normalized = list.map((n) => normalizePhone(typeof n === 'object' ? n.phone : n)).filter(Boolean);
  if (normalized.length === 0) {
    return res.status(400).json({ error: 'Geçerli numara bulunamadı' });
  }

  const stmt = 'INSERT OR IGNORE INTO invalid_numbers (user_id, phone, reason, provider) VALUES (?, ?, ?, ?)';
  transaction(() => {
    for (const phone of normalized) {
      prepareExecute(stmt, [req.user.id, phone, 'toplu_ekleme', 'manual']);
    }
  });
  res.status(201).json({ inserted: normalized.length, total: normalized.length });
});

router.delete('/invalid-numbers/:id', (req, res) => {
  const row = prepareGet('SELECT id FROM invalid_numbers WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!row) {
    return res.status(404).json({ error: 'Kayıt bulunamadı' });
  }
  prepareExecute('DELETE FROM invalid_numbers WHERE id = ?', [req.params.id]);
  res.json({ message: 'Numara geçersiz listesinden çıkarıldı' });
});

// Toplu doğrulama: verilen numaraları sağlayıcıya sorar (yalnız sağlayıcı destekliyorsa).
// Mock: deterministik simülasyon; Netgsm/Twilio/Textbelt: şimdilik desteklenmiyor döner.
router.post('/invalid-numbers/validate', asyncHandler(async (req, res) => {
  const raw = Array.isArray(req.body.numbers) ? req.body.numbers : [];
  const numbers = raw.map((n) => normalizePhone(typeof n === 'object' ? n.phone : n)).filter(Boolean);
  if (numbers.length === 0) {
    return res.status(400).json({ error: 'Geçerli numara bulunamadı' });
  }
  if (numbers.length > 1000) {
    return res.status(400).json({ error: 'Tek istekte en fazla 1000 numara doğrulanabilir' });
  }

  const provider = process.env.SMS_PROVIDER || 'textbelt';
  const { validateNumbers } = require('../utils/smsProvider');
  const supported = provider === 'mock' || provider === 'netgsm';
  const results = supported ? await validateNumbers(numbers, provider) : [];
  const invalid = results.filter((r) => !r.valid);

  if (invalid.length > 0) {
    transaction(() => {
      const stmt = 'INSERT OR IGNORE INTO invalid_numbers (user_id, phone, reason, provider, provider_response) VALUES (?, ?, ?, ?, ?)';
      for (const r of invalid) {
        prepareExecute(stmt, [req.user.id, r.phone, 'toplu_dogrulama', provider, r.error || null]);
      }
    });
  }

  res.json({
    supported,
    checked: numbers.length,
    invalid: invalid.length,
    valid: results.filter((r) => r.valid).length,
  });
}));

// Aktif SMS sağlayıcısının durumunu döndürür (API anahtarları gibi sırlar gösterilmez)
router.get('/provider', adminMiddleware, (req, res) => {
  const provider = process.env.SMS_PROVIDER || 'textbelt';
  const configured = {
    textbelt: !!process.env.TEXTBELT_API_KEY,
    twilio: !!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM_NUMBER),
    netgsm: !!(process.env.NETGSM_USERNAME && process.env.NETGSM_PASSWORD),
    mock: true,
  };
  res.json({
    active: provider,
    configured: configured[provider] || false,
    all: configured,
  });
});

router.get('/settings', adminMiddleware, (req, res) => {
  const settings = prepareAll('SELECT * FROM settings');
  res.json(settings);
});

router.put('/settings', adminMiddleware, (req, res) => {
  const { key, value } = req.body;
  if (!key) {
    return res.status(400).json({ error: 'Key zorunludur' });
  }
  if (!ALLOWED_SETTINGS.has(key)) {
    return res.status(400).json({ error: 'Bu ayar anahtarı düzenlenemez' });
  }

  prepareExecute('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
  audit(req.user.id, 'settings.update', null, `${key} = ${value}`, req.ip);
  res.json({ message: 'Ayar güncellendi' });
});

module.exports = router;