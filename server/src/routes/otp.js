const express = require('express');
const { prepareGet, prepareExecute, transaction } = require('../models/db');
const { authAny, requireScope } = require('../middleware/auth');
const { asyncHandler } = require('../middleware/error');
const { normalizePhone } = require('../utils/phone');
const { issueCode, verifyCode, MAX_ATTEMPTS } = require('../utils/otp');
const { sendWithRetry } = require('../utils/sender');
const { emit, EVENT_OTP_VERIFIED } = require('../utils/webhooks');
const { apiKeyQuotaCap, apiKeyQuotaDay, apiKeyQuotaUsed, apiKeyQuotaIncrement, apiKeyQuotaRelease, creditPerSms } = require('../utils/campaign');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const router = express.Router();
// OTP uçları yalnızca 'otp' yetkisi olan API anahtarlarına (ya da panel kullanıcısına) açık.
router.use(authAny, requireScope('otp'));

// Tek noktadan kredi çıkışı + sms_log kaydı. OTP gönderimi transactional sayıldığı
// için bu akış kampanyaya girmez; gönderim anında ve senkron gerçekleşir.
// Başarılı gönderimde müşteri başına ücret kadar kredi düşülür, başarısızda ücret alınmaz.
// API anahtarının günlük kotası, gönderim ÖNCESİ ayrıca rezerve edilir (otp.js send).
function chargeAndLog(userId, phone, message, ok, result) {
  const credits = ok ? creditPerSms(userId) : 0;
  // Hata yutulmaz: kredi/log kaydı başarısızsa istek 500 ile yüzeye çıkar ki "ücreti düşmeden
  // SMS gönderme"sessizce yaşanmasın. (Kod zaten issueCode ile şimdiden oluşturulmuştur.)
  transaction(() => {
    if (ok) {
      prepareExecute('UPDATE users SET balance = balance - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [credits, userId]);
      prepareExecute(
        'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
        [userId, -credits, 'subtract', `OTP gönderimi (${phone})`]
      );
    }
    prepareExecute(
      'INSERT INTO sms_logs (user_id, campaign_id, recipient, message, sender_id, status, provider, provider_response, credits_used) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [userId, null, phone, message, 'SMS Panel', ok ? 'sent' : 'failed', result.provider,
        JSON.stringify({ attempts: result.attempts || 1, error: ok ? undefined : result.message }), credits]
    );
  });
  return credits;
}

// OTP gönder: telefon numarasına tek kullanımlık kod gönderir.
// Yetkilendirme: panel kullanıcı JWT'si VEYA dış sistem API anahtarı (bahis sitesi) kullanabilir.
// API anahtarıyla gelirse günlük kota gönderimden önce atomik rezerve edilir.
router.post('/send', asyncHandler(async (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) {
    return res.status(400).json({ error: 'Geçerli telefon numarası zorunludur' });
  }
  const purpose = (req.body.purpose || 'otp').trim().slice(0, 20);

  const issued = issueCode(req.user.id, phone, purpose);
  if (!issued.ok) {
    return res.status((issued.cooldown || issued.daily) ? 429 : 400).json({ error: issued.error, limit: issued.daily });
  }

  const message = `Doğrulama kodunuz: ${issued.code}. Kod ${issued.ttlSec / 60} dakika geçerlidir.`;

  // API anahtarı günlük kota: başarılı gönderimin maliyeti kadarını önceden ayır.
  const apiKeyId = req.apiKeyId;
  const cap = apiKeyQuotaCap(apiKeyId);
  const day = cap > 0 ? apiKeyQuotaDay() : null;
  if (apiKeyId && day) {
    const credits = creditPerSms(req.user.id);
    const overLimit = transaction(() => {
      const used = apiKeyQuotaUsed(apiKeyId, day);
      if (used + credits > cap) return true;
      apiKeyQuotaIncrement(apiKeyId, credits, day);
      return false;
    });
    if (overLimit) {
      // Kotayı aştı ve rezerve edilmedi; kod hâlâ geçerli ama olduğu gibi görmezden gelinemez.
      return res.status(429).json({ error: 'Günlük API anahtarı kotası aşıldı', remaining: Math.max(0, cap - apiKeyQuotaUsed(apiKeyId, day)) });
    }
  }

  const result = await sendWithRetry(phone, message, 'SMS Panel');

  if (!result.success) {
    // Başarısız gönderim: rezerve edilen kota geri alınır; kod harcanır (yeniden iste).
    if (apiKeyId && day) apiKeyQuotaRelease(apiKeyId, creditPerSms(req.user.id), day);
    prepareExecute('UPDATE otp_codes SET used = 1 WHERE user_id = ? AND phone = ? AND used = 0', [req.user.id, phone]);
    return res.status(502).json({ error: `SMS gönderilemedi: ${result.message}` });
  }

  chargeAndLog(req.user.id, phone, message, true, result);
  // Kredi d\u00fc\u015ft\u00fckten sonra bakiye alarm\u0131n\u0131 kontrol et
  const { checkBalanceAlert } = require('../utils/alerts');
  checkBalanceAlert(req.user.id);
  res.json({ ok: true, expiresIn: issued.ttlSec, provider: result.provider, remainingBalance: prepareGet('SELECT balance FROM users WHERE id = ?', [req.user.id])?.balance ?? 0 });
}));

// OTP doğrula: kodu kontrol eder (süre + deneme limiti + tek kullanımlık).
router.post('/verify', (req, res) => {
  const phone = normalizePhone(req.body.phone);
  if (!phone) {
    return res.status(400).json({ error: 'Geçerli telefon numarası zorunludur' });
  }
  const code = String(req.body.code || '').trim();
  if (!code) {
    return res.status(400).json({ error: 'Kod zorunludur' });
  }
  const purpose = (req.body.purpose || 'otp').trim().slice(0, 20);

  const result = verifyCode(req.user.id, phone, code, purpose);
  if (result.ok) {
    emit(req.user.id, EVENT_OTP_VERIFIED, { phone, purpose, verified: true, at: new Date().toISOString() });
    return res.json({ ok: true, verified: true });
  }
  return res.status(400).json({ ok: false, verified: false, error: result.error, retryAfter: result.retryAfter ?? 0 });
});

module.exports = router;
module.exports.MAX_ATTEMPTS = MAX_ATTEMPTS;