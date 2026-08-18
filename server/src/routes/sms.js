const express = require('express');
const { prepareGet, prepareExecute, prepareAll, transaction, audit } = require('../models/db');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');
const { parsePagination } = require('../utils/validate');
const { smsMeta } = require('../utils/smsMeta');
const { normalizePhone } = require('../utils/phone');
const { kick } = require('../utils/sender');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const router = express.Router();

// Gönderim sınırları: tek istekte alıcı/karakter aşırılığını (kötüye kullanım/DoS) engeller.
// Yüksek hacimli senaryolar (milyonluk Kara Cuma kampanyası) için env ile artırılabilir.
const MAX_RECIPIENTS = parseInt(process.env.MAX_RECIPIENTS || '15000', 10);
const MAX_GROUP_RECIPIENTS = parseInt(process.env.MAX_GROUP_RECIPIENTS || '250000', 10);
const MAX_MESSAGE_LEN = 1600;
const MAX_SENDER_LEN = 11;
const MAX_TITLE_LEN = 200;
// Gruba gönderimde alıcı kayıtları tek dev transaction yerine parçalı (chunked) yazılır;
// bu parça boyutu uzun kilidi sınırlar, 1M kaydın eklenmesini makul sürelere indirir.
const RECIPIENT_INSERT_CHUNK = parseInt(process.env.RECIPIENT_INSERT_CHUNK || '5000', 10);

// Yalnızca bilinen ayar anahtarlarının yazılmasına izin ver
const ALLOWED_SETTINGS = new Set(['sms_per_credit']);

// Gün sınırı hesabı: SMS günlük sayaçlarının yerel güne göre sayılması için.
// SQLite tarihleri UTC saklar; uygulama zaman dilimi (varsayılan Europe/Istanbul, UTC+3)
// kaydırılır. DST yoktur, sabit offset yeterlidir.
const TZ_OFFSET_MIN = (() => {
  const v = parseInt(process.env.APP_TZ_OFFSET_MIN, 10);
  return Number.isFinite(v) ? v : 180;
})();
const DATE_EXPR = `date(created_at, '${TZ_OFFSET_MIN} minutes')`;
const localDateKey = () => new Date(Date.now() + TZ_OFFSET_MIN * 60000).toISOString().slice(0, 10);

router.use(authMiddleware);

// Alıcıları normalize eder. String ya da {phone, fullname} nesnesi kabul eder.
function normalizeRecipients(recipients) {
  const list = Array.isArray(recipients) ? recipients : [recipients];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const raw = typeof item === 'string' ? item : item && item.phone;
    const phone = normalizePhone(raw);
    if (!phone || seen.has(phone)) continue; // boş ve tekrar edenleri ele
    seen.add(phone);
    out.push({ phone, fullname: (typeof item === 'object' && item) ? (item.fullname || '') : '' });
  }
  return out;
}

// Gönderim ortak yardımcıları ------------------------------------------------------------------
// Idempotency: aynı Idempotency-Key ile gelen tekrar isteklerde (çift tıklama, ağ retry'ı)
// yeni kampanya oluşturup tekrar ücretlendirme yapma. Tekrar varsa yanıt yükü döner, yoksa null.
function idempotencyRepeat(userId, idemKey) {
  if (!idemKey) return null;
  const prev = prepareGet('SELECT campaign_id FROM idempotency_keys WHERE user_id = ? AND key = ?', [userId, idemKey]);
  if (!prev) return null;
  const camp = prepareGet('SELECT status, total_count FROM campaigns WHERE id = ?', [prev.campaign_id]);
  return {
    message: 'Bu istek daha önce alındı (idempotent tekrar)',
    campaignId: prev.campaign_id,
    status: camp ? camp.status : 'unknown',
    totalQueued: camp ? camp.total_count : 0,
    idempotent: true,
  };
}

// Mesaj/sender/title alanlarını ortak doğrular; hatalıysa 400 yanıtını iletir, sorun yoksa null.
function validateSendFields(body, res) {
  const { message, senderId, title } = body;
  if (!message) return res.status(400).json({ error: 'Alıcı numara ve mesaj zorunludur' });
  if (typeof message !== 'string' || message.trim().length === 0) {
    return res.status(400).json({ error: 'Mesaj geçersiz' });
  }
  if (message.length > MAX_MESSAGE_LEN) {
    return res.status(400).json({ error: `Mesaj en fazla ${MAX_MESSAGE_LEN} karakter olabilir` });
  }
  if (senderId && (typeof senderId !== 'string' || senderId.length > MAX_SENDER_LEN)) {
    return res.status(400).json({ error: `Gönderici ismi en fazla ${MAX_SENDER_LEN} karakter olabilir` });
  }
  if (title && typeof title === 'string' && title.length > MAX_TITLE_LEN) {
    return res.status(400).json({ error: `Kampanya başlığı en fazla ${MAX_TITLE_LEN} karakter olabilir` });
  }
  return null;
}

// Kredi rezervasyonu + kampanya + alıcı kayıtları. Alıcılar RECIPIENT_INSERT_CHUNK'lık parçalar
// halinde yazılır (uzun kilit tutmamak için). Filtersizlenen alıcılara göre kredi hesaplanır;
// bakiye yetersizse "Yetersiz bakiye" hatalı Error fırlatılır. Dönüş {kind, ...} şeklindedir.
function createCampaign(userId, list, { message, senderId, title, scheduledAtRaw, idemKey }) {
  const optOutRows = prepareAll('SELECT phone FROM opt_outs WHERE user_id = ?', [userId]);
  const optOutSet = new Set(optOutRows.map((r) => normalizePhone(r.phone)));
  const invalidRows = prepareAll('SELECT phone FROM invalid_numbers WHERE user_id = ?', [userId]);
  const invalidSet = new Set(invalidRows.map((r) => normalizePhone(r.phone)));

  const blocked = [];
  const invalidSkipped = [];
  const filtered = [];
  for (const r of list) {
    if (optOutSet.has(r.phone)) { blocked.push(r.phone); continue; }
    if (invalidSet.has(r.phone)) { invalidSkipped.push(r.phone); continue; }
    filtered.push({ phone: r.phone, fullname: r.fullname || '' });
  }
  if (filtered.length === 0) {
    return { kind: 'all-filtered', blocked: blocked.length, invalidSkipped: invalidSkipped.length };
  }

  const smsPerCredit = parseFloat(
    (prepareGet('SELECT value FROM settings WHERE key = ?', ['sms_per_credit']) || {}).value || '1'
  );
  const segments = Math.max(1, smsMeta(message).segments);
  const creditPerMessage = segments * smsPerCredit;
  const maxCredits = filtered.length * creditPerMessage;

  let scheduledAt = null;
  if (scheduledAtRaw) {
    const t = new Date(scheduledAtRaw);
    if (!isNaN(t.getTime()) && t.getTime() > Date.now()) {
      scheduledAt = t.toISOString().slice(0, 19).replace('T', ' '); // SQLite datetime formatı (UTC)
    }
  }
  const scheduled = !!scheduledAt;

  // Tüm gönderim için gereken krediyi baştan rezerve et (atomik): bakiye kontrolü + düşme +
  // kampanya + idempotency anahtarı tek transaction içinde. Böylece istek anında döner,
  // eşzamanlı gönderimler birbirinin bakiyesini eksiye düşüremez.
  let campaignId;
  try {
    campaignId = transaction(() => {
      const current = prepareGet('SELECT balance FROM users WHERE id = ?', [userId]);
      if (!current || current.balance < maxCredits) {
        const e = new Error('Yetersiz bakiye');
        e.required = maxCredits;
        e.available = current ? current.balance : 0;
        throw e;
      }
      prepareExecute('UPDATE users SET balance = balance - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [maxCredits, userId]);
      prepareExecute(
        'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
        [userId, -maxCredits, 'subtract', `Kampanya rezervasyonu (${filtered.length} SMS)`]
      );
      const camp = prepareExecute(
        `INSERT INTO campaigns
           (user_id, title, message, sender_id, total_count, credit_per_message, credits_reserved, status, scheduled_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, title || null, message, senderId || 'SMS Panel', filtered.length, creditPerMessage, maxCredits,
          scheduled ? 'scheduled' : 'queued', scheduledAt]
      );
      const id = camp.lastInsertRowid;
      if (idemKey) {
        prepareExecute('INSERT INTO idempotency_keys (user_id, key, campaign_id) VALUES (?, ?, ?)', [userId, idemKey, id]);
      }
      return id;
    });
  } catch (err) {
    if (err.message === 'Yetersiz bakiye') throw err;
    // Eşzamanlı çift istek: anahtar başka istekçe yeni oluşturulmuş — mevcut kampanyayı döndür
    if (idemKey && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      const prev = prepareGet('SELECT campaign_id FROM idempotency_keys WHERE user_id = ? AND key = ?', [userId, idemKey]);
      if (prev) {
        const camp = prepareGet('SELECT status, total_count FROM campaigns WHERE id = ?', [prev.campaign_id]);
        return { kind: 'repeated', campaignId: prev.campaign_id, status: camp ? camp.status : 'unknown', totalQueued: camp ? camp.total_count : 0 };
      }
    }
    throw err;
  }

  // Alıcıları parçalı yaz: milyonluk listelerde tek dev transaction event loop'u uzun süre bloke eder,
  // parçalı yazma her parçayı kısa kilitle bitirir. Parça hatalarında kampanya + rezervasyon geri alınır.
  try {
    const insertStmt = 'INSERT INTO campaign_recipients (campaign_id, phone, fullname) VALUES (?, ?, ?)';
    for (let i = 0; i < filtered.length; i += RECIPIENT_INSERT_CHUNK) {
      const slice = filtered.slice(i, i + RECIPIENT_INSERT_CHUNK);
      transaction(() => {
        for (const r of slice) prepareExecute(insertStmt, [campaignId, r.phone, r.fullname || null]);
      });
    }
  } catch (err) {
    transaction(() => {
      prepareExecute('DELETE FROM campaign_recipients WHERE campaign_id = ?', [campaignId]);
      prepareExecute('DELETE FROM campaigns WHERE id = ?', [campaignId]);
      prepareExecute('DELETE FROM idempotency_keys WHERE campaign_id = ?', [campaignId]);
      prepareExecute('UPDATE users SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [maxCredits, userId]);
      prepareExecute(
        'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
        [userId, maxCredits, 'add', `Kampanya #${campaignId} iade (alıcı kaydı başarısız)`]
      );
    });
    console.error('[send] alıcı kayıtları yazılamadı, kampanya iptal edildi:', err.message);
    throw new Error('Alıcı kayıtları yazılamadı');
  }

  return {
    kind: 'ok',
    campaignId,
    status: scheduled ? 'scheduled' : 'queued',
    totalQueued: filtered.length,
    blocked: blocked.length,
    invalidSkipped: invalidSkipped.length,
    reservedCredits: maxCredits,
    remainingBalance: prepareGet('SELECT balance FROM users WHERE id = ?', [userId])?.balance || 0,
    scheduled,
  };
}

// 202 başarı yanıtını ortak biçimlendirir (hem /send hem /send/group)
function sendCampaignResponse(res, out) {
  return res.status(202).json({
    message: out.scheduled
      ? `Kampanya zamanlandı (${out.totalQueued} alıcı)`
      : `Kampanya kuyruğa alındı (${out.totalQueued} alıcı)`,
    campaignId: out.campaignId,
    status: out.status,
    totalQueued: out.totalQueued,
    blockedCount: out.blocked,
    invalidSkipped: out.invalidSkipped,
    reservedCredits: out.reservedCredits,
    remainingBalance: out.remainingBalance,
  });
}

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