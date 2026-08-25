// Kampanya oluşturma ortak mantığı: hem panel UI (POST /sms/send, /send/group) hem de
// entegrasyon katmanı (webhook, otomasyon, segment gönderimi) aynı atomik rezervasyon,
// filtreleme ve parçalı yazma akışını kullanır. Bu modül o mantığı paylaşılır kılar.
const { prepareGet, prepareExecute, prepareAll, transaction } = require('../models/db');
const { smsMeta } = require('./smsMeta');
const { normalizePhone } = require('./phone');
const log = require('./logger');

// Gönderim sınırları: tek istekte alıcı/karakter aşırılığını engeller (env ile artırılabilir).
const MAX_RECIPIENTS = parseInt(process.env.MAX_RECIPIENTS || '15000', 10);
const MAX_GROUP_RECIPIENTS = parseInt(process.env.MAX_GROUP_RECIPIENTS || '250000', 10);
const MAX_MESSAGE_LEN = 1600;
const MAX_SENDER_LEN = 11;
const MAX_TITLE_LEN = 200;
const RECIPIENT_INSERT_CHUNK = parseInt(process.env.RECIPIENT_INSERT_CHUNK || '5000', 10);

// Yerel saat dilimi offset'i (varsayılan Europe/Istanbul UTC+3). İYS/ticari saat kısıtı da
// bu offset üzerinden değerlendirilir (DST yok, sabit offset yeterli).
const TZ_OFFSET_MIN = (() => {
  const v = parseInt(process.env.APP_TZ_OFFSET_MIN, 10);
  return Number.isFinite(v) ? v : 180;
})();

// ---- İYS / ticari SMS saat kısıtı -----------------------------------------------------
// Promosyonel gönderimler (kampanya) yalnızca SEND_START_HOUR <= saat < SEND_END_HOUR içinde
// yapılabilir. Eylemden ÖNCE kontrol edilir: hedef aralık dışındaysa gönderim
// bir sonraki izinli başlangıca otomatik zamanlanır (isteği reddetmek yerine erteleme).
// OTP gibi transactional SMS'ler bu sınırın DIŞINDADIR. Sınır varsayılan kapalıdır;
// RESTRICT_BUSINESS_HOURS=true ile açılır.
const RESTRICT_BUSINESS_HOURS = process.env.RESTRICT_BUSINESS_HOURS === 'true';
const SEND_START_HOUR = parseInt(process.env.SEND_START_HOUR || '9', 10);
const SEND_END_HOUR = parseInt(process.env.SEND_END_HOUR || '21', 10);

// Verilen ham anı yerel saat dilimine göre saat-dakikaya çevirir (dakika cinsinden).
function localMinutes(date) {
  return (date.getUTCHours() * 60 + date.getUTCMinutes() + TZ_OFFSET_MIN) % 1440;
}

// İzinli mi (yalnız başlangıç-saat aralığı kontrol edilir; aralık gün geçmiyorsa artlar).
function allowedHour(minutes) {
  return minutes >= SEND_START_HOUR * 60 && minutes < SEND_END_HOUR * 60;
}

// "Bir sonraki" izinli an: bugünkü saat, hedef aralığın bitmişse yarın SEND_START_HOUR'a,
// hiç girmemişse bugün SEND_START_HOUR'a zamanlar. UTC ISO (SQLite datetime biçimi) döner.
function nextAllowedAt() {
  const now = new Date(Date.now() + TZ_OFFSET_MIN * 60000);
  const d = new Date(now);
  d.setUTCMinutes(d.getUTCMinutes()); // UTC yapar
  // localMinutes ile karşılık gelen UTC saatine git
  const localNow = new Date(Date.now() + TZ_OFFSET_MIN * 60000);
  const mins = localNow.getUTCHours() * 60 + localNow.getUTCMinutes();
  let target = new Date(localNow);
  if (mins >= SEND_END_HOUR * 60) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  target.setUTCHours(SEND_START_HOUR, 0, 0, 0);
  // yerel -> UTC
  const utc = new Date(target.getTime() - TZ_OFFSET_MIN * 60000);
  return utc.toISOString().slice(0, 19).replace('T', ' ');
}

// Kampanya oluştururken gönderim anını belirler: kullanıcı scheduledAt verdi mi o kullanılır,
// vermediyse saat kısıtı varsa izinli an otomatik seçilir. Dönüş:
// { scheduledAt, scheduled, note } — note erteleme sebebini frontend'e iletir.
function effectiveSchedule(scheduledAtRaw) {
  let scheduledAt = null;
  let scheduled = false;
  let note = null;

  if (scheduledAtRaw) {
    const t = new Date(scheduledAtRaw);
    if (!isNaN(t.getTime()) && t.getTime() > Date.now()) {
      scheduledAt = t.toISOString().slice(0, 19).replace('T', ' ');
      scheduled = true;
    }
  } else if (RESTRICT_BUSINESS_HOURS && !allowedHour(localMinutes(new Date()))) {
    scheduledAt = nextAllowedAt();
    scheduled = true;
    note = `Promosyon SMS yalnız ${SEND_START_HOUR}:00-${SEND_END_HOUR}:00 arası gönderilir; kampanya ${scheduledAt} (UTC) zamanlandı.`;
  }
  return { scheduledAt, scheduled, note };
}

// Alıcıları normalize eder. String ya da {phone, fullname} nesnesi kabul eder.
function normalizeRecipients(recipients) {
  const list = Array.isArray(recipients) ? recipients : [recipients];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const raw = typeof item === 'string' ? item : item && item.phone;
    const phone = normalizePhone(raw);
    if (!phone || seen.has(phone)) continue;
    seen.add(phone);
    out.push({ phone, fullname: (typeof item === 'object' && item) ? (item.fullname || '') : '' });
  }
  return out;
}

// Idempotency: aynı Idempotency-Key tekrar istek getirirse yeni kampanya açılmaz.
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

// ---- API anahtarı günlük kredi kotası -------------------------------------------
// Her anahtar optional bir günlük kredi tavanı taşır; gönderimin maliyeti bu tavanla
// sınırlanır (0 = sınırsız). Kullanım api_key_usage tablosunda (api_key_id, day) ile tutulur.
// Kampanya akışında kullanım, kredi rezervasyonuyla AYNI transaction içinde artırılır
// (atomik); iade edilirse kullanım da geri düşer.

function apiKeyQuotaCap(apiKeyId) {
  if (!apiKeyId) return 0;
  const r = prepareGet('SELECT daily_credit_cap FROM api_keys WHERE id = ?', [apiKeyId]);
  return (r && r.daily_credit_cap) || 0;
}

// Müşteri başına SMS ücreti: kullanıcının users.sms_per_credit override'ı varsa onu,
// yoksa global settings.sms_per_credit değerini döndürür (varsayılan 1).
function creditPerSms(userId) {
  if (userId) {
    const u = prepareGet('SELECT sms_per_credit FROM users WHERE id = ?', [userId]);
    if (u && u.sms_per_credit !== null && u.sms_per_credit !== undefined) {
      return Number(u.sms_per_credit);
    }
  }
  return parseFloat(
    (prepareGet('SELECT value FROM settings WHERE key = ?', ['sms_per_credit']) || {}).value || '1'
  );
}

// Gönderici başlığı rotasyonu: senderId belirtilmemişse kullanıcının sender_ids
// havuzundan rastgele seçer. Havuz boşsa veya rotasyon kapalıysa varsayılan 'SMS Panel'.
// SIM bank aktifse SIM kartı telefonunu sender_id olarak kullanır.
// Dönüş: { senderId, simCard } — simCard seçili SIM kartı bilgisi (yoksa null).
function resolveSenderId(userId, senderId) {
  if (senderId) return { senderId, simCard: null };

  // SIM bank rotasyonu: round-robin modunda aktif SIM kartından telefon numarasını kullan
  const user = prepareGet('SELECT sender_ids, sender_rotation, sim_rotation FROM users WHERE id = ?', [userId]);
  if (user && user.sim_rotation === 'round-robin') {
    // En az kullanılan SIM'i seç
    const leastUsed = prepareGet(
      'SELECT * FROM sim_cards WHERE user_id = ? AND is_active = 1 ORDER BY sms_sent ASC, id ASC LIMIT 1',
      [userId]
    );
    if (leastUsed) return { senderId: leastUsed.phone, simCard: leastUsed };
  }

  if (user && user.sender_rotation === 'random' && user.sender_ids) {
    let pool;
    try { pool = JSON.parse(user.sender_ids); } catch (e) { return { senderId: 'SMS Panel', simCard: null }; }
    if (Array.isArray(pool) && pool.length > 0) {
      return { senderId: pool[Math.floor(Math.random() * pool.length)], simCard: null };
    }
  }
  return { senderId: 'SMS Panel', simCard: null };
}

// SIM bank kullanım sayacını artırır
function incrementSimUsage(userId, simCardId) {
  if (!simCardId) return;
  prepareExecute(
    "UPDATE sim_cards SET sms_sent = sms_sent + 1, last_used_at = CURRENT_TIMESTAMP WHERE id = ?",
    [simCardId]
  );
}

function apiKeyQuotaDay() {
  return new Date().toISOString().slice(0, 10);
}

function apiKeyQuotaUsed(apiKeyId, day) {
  const r = prepareGet('SELECT credits_used FROM api_key_usage WHERE api_key_id = ? AND day = ?', [apiKeyId, day]);
  return (r && r.credits_used) || 0;
}

function apiKeyQuotaIncrement(apiKeyId, credits, day) {
  prepareExecute(
    `INSERT INTO api_key_usage (api_key_id, day, credits_used) VALUES (?, ?, ?)
     ON CONFLICT(api_key_id, day) DO UPDATE SET credits_used = credits_used + excluded.credits_used`,
    [apiKeyId, day, credits]
  );
}

function apiKeyQuotaRelease(apiKeyId, credits, day) {
  prepareExecute(
    `UPDATE api_key_usage SET credits_used = CASE WHEN credits_used - ? < 0 THEN 0 ELSE credits_used - ? END
     WHERE api_key_id = ? AND day = ?`,
    [credits, credits, apiKeyId, day]
  );
}

// Kredi rezervasyonu + kampanya + alıcı kayıtları. Alıcılar RECIPIENT_INSERT_CHUNK'lık parçalar
// halinde yazılır. Dönüş {kind, ...} şeklindedir. scheduledAtRaw VEYA saat kısıtı nedeniyle
// otomatik zamanlama uygulanır (effectiveSchedule'e bakın).
function createCampaign(userId, list, { message, senderId, title, scheduledAtRaw, idemKey, apiKeyId, vars }) {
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

  // Gönderici başlığı rotasyonu: senderId belirtilmemişse havuzdan otomatik seçim
  const { senderId: resolvedSenderId, simCard } = resolveSenderId(userId, senderId);

  // SIM bank sayacını artır
  incrementSimUsage(userId, simCard?.id);

  // Otomatik mesaj başlığı: enabled ise rastgele başlık + boşluk + mesaj
  const user = prepareGet('SELECT auto_header, auto_header_lines FROM users WHERE id = ?', [userId]);
  let finalMessage = message;
  let appliedHeader = null;
  if (user && user.auto_header === 1) {
    const headers = prepareAll('SELECT text FROM message_headers WHERE user_id = ? AND is_active = 1', [userId]);
    if (headers.length > 0) {
      const randomHeader = headers[Math.floor(Math.random() * headers.length)];
      const emptyLines = '\n'.repeat(user.auto_header_lines || 3);
      finalMessage = `${randomHeader.text}${emptyLines}${message}`;
      appliedHeader = randomHeader.text;
    }
  }

  const smsPerCredit = creditPerSms(userId);
  const segments = Math.max(1, smsMeta(finalMessage).segments);
  const creditPerMessage = segments * smsPerCredit;
  const maxCredits = filtered.length * creditPerMessage;

  const schedule = effectiveSchedule(scheduledAtRaw);
  const scheduledAt = schedule.scheduledAt;

  // API anahtarı günlük kotası: rezervasyondan önce salt-okunu kontrol et (aşımı atomik
  // transaction'a bırakmadan erken ve anlamlı bir yanıt ver), aşım yoksa transaction
  // içinde bakiye + kotayı birlikte artır.
  const cap = apiKeyQuotaCap(apiKeyId);
  const quotaDay = cap > 0 ? apiKeyQuotaDay() : null;
  if (cap > 0 && apiKeyQuotaUsed(apiKeyId, quotaDay) + maxCredits > cap) {
    return { kind: 'quota-exceeded', remaining: Math.max(0, cap - apiKeyQuotaUsed(apiKeyId, quotaDay)) };
  }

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
      if (apiKeyId && quotaDay) {
        apiKeyQuotaIncrement(apiKeyId, maxCredits, quotaDay);
      }
      const camp = prepareExecute(
        `INSERT INTO campaigns
           (user_id, title, message, sender_id, total_count, credit_per_message, credits_reserved, status, scheduled_at, vars, sim_card_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userId, title || null, finalMessage, resolvedSenderId, filtered.length, creditPerMessage, maxCredits,
          schedule.scheduled ? 'scheduled' : 'queued', scheduledAt, vars ? JSON.stringify(vars) : null, simCard?.id || null]
      );
      const id = camp.lastInsertRowid;
      if (idemKey) {
        prepareExecute('INSERT INTO idempotency_keys (user_id, key, campaign_id) VALUES (?, ?, ?)', [userId, idemKey, id]);
      }
      return id;
    });
  } catch (err) {
    if (err.message === 'Yetersiz bakiye') throw err;
    if (idemKey && err.code && err.code.startsWith('SQLITE_CONSTRAINT')) {
      const prev = prepareGet('SELECT campaign_id FROM idempotency_keys WHERE user_id = ? AND key = ?', [userId, idemKey]);
      if (prev) {
        const camp = prepareGet('SELECT status, total_count FROM campaigns WHERE id = ?', [prev.campaign_id]);
        return { kind: 'repeated', campaignId: prev.campaign_id, status: camp ? camp.status : 'unknown', totalQueued: camp ? camp.total_count : 0 };
      }
    }
    throw err;
  }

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
      if (apiKeyId && quotaDay) {
        apiKeyQuotaRelease(apiKeyId, maxCredits, quotaDay);
      }
    });
    console.error('[send] alıcı kayıtları yazılamadı, kampanya iptal edildi:', err.message);
    throw new Error('Alıcı kayıtları yazılamadı');
  }

  // Kredi rezervasyonu sonrası bakiye alarm kontrolü
  try { const { checkBalanceAlert } = require('./alerts'); checkBalanceAlert(userId); } catch (e) { /* best-effort */ }

  return {
    kind: 'ok',
    campaignId,
    status: schedule.scheduled ? 'scheduled' : 'queued',
    totalQueued: filtered.length,
    blocked: blocked.length,
    invalidSkipped: invalidSkipped.length,
    reservedCredits: maxCredits,
    remainingBalance: prepareGet('SELECT balance FROM users WHERE id = ?', [userId])?.balance || 0,
    scheduled: schedule.scheduled,
    scheduleNote: schedule.note,
    appliedHeader: appliedHeader,
  };
}

// Kampanyayı iptal eder: worker durmasını sağlar, kalan krediyi iade eder.
// Worker zaten cancel/pause kontrolü yapıyor; burada sadece DB durumunu değiştiriyoruz.
function cancelCampaign(campaignId, userId) {
  const camp = prepareGet(
    'SELECT id, user_id, status, credits_reserved, credits_used FROM campaigns WHERE id = ?',
    [campaignId]
  );
  if (!camp) return { error: 'Kampanya bulunamadı' };
  if (userId && camp.user_id !== userId) return { error: 'Kampanya bulunamadı' };

  const cancellable = ['queued', 'processing', 'scheduled', 'paused'];
  if (!cancellable.includes(camp.status)) {
    return { error: `Kampanya '${camp.status}' durumunda iptal edilemez` };
  }

  const refund = Math.max(0, camp.credits_reserved - camp.credits_used);
  transaction(() => {
    // credits_used = credits_reserved yaparak iadeyi tek seferlik (idempotent) kılıyoruz:
    // kampanya 'processing' iken iptal edilirse worker'ın final iade hesabı 0 verir, çift iade olmaz.
    prepareExecute("UPDATE campaigns SET status = 'cancelled', credits_used = credits_reserved WHERE id = ?", [campaignId]);
    if (refund > 0) {
      prepareExecute('UPDATE users SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [refund, camp.user_id]);
      prepareExecute(
        'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
        [camp.user_id, refund, 'add', `Kampanya #${campaignId} iptal iadesi`]
      );
    }
  });

  log.info('Kampanya iptal edildi', { campaignId, refund, userId: camp.user_id });

  // Event webhook yayınla (geç bağlama)
  const { emit, EVENT_CAMPAIGN_CANCELLED } = require('./webhooks');
  emit(camp.user_id, EVENT_CAMPAIGN_CANCELLED, {
    campaignId,
    refundedCredits: refund,
    at: new Date().toISOString(),
  });

  return { ok: true, refund, message: `Kampanya iptal edildi, ${refund} kredi iade edildi` };
}

// Kampanyayı duraklatir: worker durmasını sağlar ama kredi iade etmez.
function pauseCampaign(campaignId, userId) {
  const camp = prepareGet('SELECT id, user_id, status FROM campaigns WHERE id = ?', [campaignId]);
  if (!camp) return { error: 'Kampanya bulunamadı' };
  if (userId && camp.user_id !== userId) return { error: 'Kampanya bulunamadı' };

  const pausable = ['queued', 'processing', 'scheduled'];
  if (!pausable.includes(camp.status)) {
    return { error: `Kampanya '${camp.status}' durumunda duraklatılamaz` };
  }

  prepareExecute("UPDATE campaigns SET status = 'paused' WHERE id = ?", [campaignId]);
  log.info('Kampanya duraklatıldı', { campaignId });
  return { ok: true, message: 'Kampanya duraklatıldı' };
}

// Duraklatılmış kampanyayı kaldığı yerden devam ettirir.
function resumeCampaign(campaignId, userId) {
  const camp = prepareGet('SELECT id, user_id, status FROM campaigns WHERE id = ?', [campaignId]);
  if (!camp) return { error: 'Kampanya bulunamadı' };
  if (userId && camp.user_id !== userId) return { error: 'Kampanya bulunamadı' };

  if (camp.status !== 'paused') {
    return { error: `Kampanya '${camp.status}' durumunda devam ettirilemez (sadece 'paused')` };
  }

  prepareExecute("UPDATE campaigns SET status = 'queued' WHERE id = ?", [campaignId]);
  log.info('Kampanya devam ettiriliyor', { campaignId });
  return { ok: true, message: 'Kampanya devam ettiriliyor' };
}

// 202 başarı yanıtını ortak biçimlendirir. Kota aşımı 429 ile bildirilir.
function sendCampaignResponse(res, out) {
  if (out.kind === 'quota-exceeded') {
    return res.status(429).json({ error: 'Günlük API anahtarı kotası aşıldı', remaining: out.remaining });
  }
  return res.status(202).json({
    message: out.scheduled
      ? `Kampanya zamanlandı (${out.totalQueued} alıcı)${out.scheduleNote ? ' ' + out.scheduleNote : ''}`
      : `Kampanya kuyruğa alındı (${out.totalQueued} alıcı)`,
    campaignId: out.campaignId,
    status: out.status,
    totalQueued: out.totalQueued,
    blockedCount: out.blocked,
    invalidSkipped: out.invalidSkipped,
    reservedCredits: out.reservedCredits,
    remainingBalance: out.remainingBalance,
    scheduled: out.scheduled,
    scheduleNote: out.scheduleNote || null,
    appliedHeader: out.appliedHeader || null,
  });
}

module.exports = {
  MAX_RECIPIENTS, MAX_GROUP_RECIPIENTS, MAX_MESSAGE_LEN, MAX_SENDER_LEN, MAX_TITLE_LEN,
  RECIPIENT_INSERT_CHUNK, TZ_OFFSET_MIN,
  normalizeRecipients, idempotencyRepeat, validateSendFields, createCampaign, sendCampaignResponse,
  effectiveSchedule, RESTRICT_BUSINESS_HOURS, SEND_START_HOUR, SEND_END_HOUR, allowedHour, localMinutes,
  apiKeyQuotaCap, apiKeyQuotaDay, apiKeyQuotaUsed, apiKeyQuotaIncrement, apiKeyQuotaRelease, creditPerSms,
  resolveSenderId, incrementSimUsage,
  cancelCampaign, pauseCampaign, resumeCampaign,
};