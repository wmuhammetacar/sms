// OTP (tek kullanımlık doğrulama kodu) yardımcıları: bahis sitesi kayıt/giriş/şifre
// akışları için kısa süreli, harcanabilir, hız sınırlı kod üretimi ve doğrulaması.
//
// Güvenlik noktaları:
//  - Code düz metin saklanmaz; DB'de yalnızca sha256 özeti tutulur (DB sızıntısında kod açığa çıkmaz).
//  - Kod belirli süre (OTP_TTL_SEC) sonra süresi dolmuş kabul edilir.
//  - Doğru kod yalnızca bir kez kullanılabilir (used=1).
//  - Başarısız denemeler attempts ile sayılır; OTP_MAX_ATTEMPTS'a ulaşan kod geçersiz kılınır
//    (brute-force koruması).
//  - Aynı telefon+purpose için OTP_RESEND_COOLDOWN_SEC aralığına takılan istek reddedilir
//    (yeni kod üretmeden önce eski kod hâlâ geçerlidir).
const crypto = require('crypto');
const { prepareGet, prepareExecute } = require('../models/db');

const TTL_SEC = parseInt(process.env.OTP_TTL_SEC || '600', 10);             // 10 dk
const MAX_ATTEMPTS = parseInt(process.env.OTP_MAX_ATTEMPTS || '5', 10);
const RESEND_COOLDOWN_SEC = parseInt(process.env.OTP_RESEND_COOLDOWN_SEC || '60', 10);
const LENGTH = parseInt(process.env.OTP_LENGTH || '6', 10);
// Aynı telefon numarasına (kullanıcı başına) günde gönderilebilecek maksimum OTP.
// Anahtar/hesap sızıntısında SMS bombalama ve maliyet kötüye kullanımını durdurur. 0 = sınırsız.
const PHONE_DAILY_MAX = parseInt(process.env.OTP_PHONE_DAILY_MAX || '10', 10);

function sha256(v) {
  return crypto.createHash('sha256').update(String(v)).digest('hex');
}

// N haneli sayısal kod üretir (ozelde tekrarlanabilir olmaması için crypto kullanılır).
function generateCode() {
  const max = BigInt(10) ** BigInt(LENGTH);
  // crypto.randomInt üst sınırı 2^48-1 ile sınırlıdır; LENGTH<=14 için parça parça harmanla.
  let buf = crypto.randomBytes(8);
  let n = buf.readBigUInt64BE(0) % max;
  return n.toString(10).padStart(LENGTH, '0');
}

// Yeni bir kod üretir ve özetini DB'ye yazar. Cooldown'a takılırsa { cooldown } döndürür.
function issueCode(userId, phone, purpose = 'otp') {
  const normalized = String(phone).replace(/[^0-9]/g, '');
  if (!normalized) return { ok: false, error: 'Geçerli telefon numarası zorunludur' };

  // Aynı telefon+purpose için kısa süre önce üretilmiş kod varsa reddet (yenisi verilmez).
  const recent = prepareGet(
    `SELECT id FROM otp_codes
     WHERE user_id = ? AND phone = ? AND purpose = ? AND used = 0
       AND attempts < ? AND created_at >= datetime('now', ?)`,
    [userId, normalized, purpose, MAX_ATTEMPTS, `-${RESEND_COOLDOWN_SEC} seconds`]
  );
  if (recent) {
    return { ok: false, cooldown: true, error: `Yeni kod göndermeden önce ${RESEND_COOLDOWN_SEC} saniye bekleyin` };
  }

  // Günlük telefon limiti: aynı numaraya bugün (UTC gün) gönderilen kod sayısı.
  if (PHONE_DAILY_MAX > 0) {
    const usedToday = prepareGet(
      `SELECT COUNT(*) AS c FROM otp_codes
       WHERE user_id = ? AND phone = ? AND date(created_at) = date('now')`,
      [userId, normalized]
    )?.c || 0;
    if (usedToday >= PHONE_DAILY_MAX) {
      return { ok: false, daily: true, error: `Bu numara için günlük limit doldu (${PHONE_DAILY_MAX})` };
    }
  }

  const code = generateCode();
  const expiresAt = new Date(Date.now() + TTL_SEC * 1000).toISOString().slice(0, 19).replace('T', ' ');
  // Eski, harcanmamış kodları geçersiz bırak (aynı anda yalnızca bir aktif kod).
  prepareExecute('UPDATE otp_codes SET used = 1 WHERE user_id = ? AND phone = ? AND purpose = ? AND used = 0', [userId, normalized, purpose]);
  prepareExecute('INSERT INTO otp_codes (user_id, phone, code_hash, purpose, expires_at, attempts, used) VALUES (?, ?, ?, ?, ?, 0, 0)', [userId, normalized, sha256(code), purpose, expiresAt]);
  return { ok: true, code, ttlSec: TTL_SEC };
}

// Çağrıldığında isteğin geçerli olduğu telefon: doğrulanan kod kaydını döndürür (boşsa null).
function findActiveCode(userId, phone, purpose = 'otp') {
  return prepareGet(
    `SELECT id, code_hash, attempts, expires_at FROM otp_codes
     WHERE user_id = ? AND phone = ? AND purpose = ? AND used = 0 AND attempts < ?
     ORDER BY id DESC LIMIT 1`,
    [userId, String(phone).replace(/[^0-9]/g, ''), purpose, MAX_ATTEMPTS]
  );
}

// Kod doğrular: süre, deneme sayısı, özet eşleşmesi. Başarılıysa kodu tek kullanımlık yapar.
// Dönen { ok, error, retryAfter } JSON'ı route'un yanıtına uygundur.
function verifyCode(userId, phone, code, purpose = 'otp') {
  const normalized = String(phone).replace(/[^0-9]/g, '');
  const row = findActiveCode(userId, normalized, purpose);
  if (!row) {
    return { ok: false, error: 'Geçerli kod bulunamadı' };
  }
  if (row.expires_at <= new Date().toISOString().slice(0, 19).replace('T', ' ')) {
    return { ok: false, error: 'Kodun süresi dolmuş, tekrar isteyin' };
  }

  const supplied = String(code || '').trim();
  const match = sha256(supplied) === row.code_hash;
  if (match) {
    prepareExecute('UPDATE otp_codes SET used = 1 WHERE id = ?', [row.id]);
    return { ok: true };
  }

  prepareExecute('UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?', [row.id]);
  const remain = MAX_ATTEMPTS - (row.attempts + 1);
  if (remain <= 0) {
    prepareExecute('UPDATE otp_codes SET used = 1 WHERE id = ?', [row.id]);
    return { ok: false, error: 'Çok fazla deneme, yeni kod isteyin' };
  }
  return { ok: false, error: 'Kod hatalı', retryAfter: remain };
}

// Kod sayısı / telefon başına son kodun üretilme zamanı gibi operasyonel bilgiler (opsiyonel).
function statusInfo(userId, phone) {
  return prepareGet(
    "SELECT COUNT(*) AS count, MAX(created_at) AS last_sent FROM otp_codes WHERE user_id = ? AND phone = ?",
    [userId, String(phone).replace(/[^0-9]/g, '')]
  );
}

module.exports = { generateCode, issueCode, verifyCode, statusInfo, MAX_ATTEMPTS };