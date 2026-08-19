// F1-B: İmzalı event webhook gönderimi (otp.verified, delivery.updated).
// webhook_endpoints tablosuna kayıtlı uçlara HMAC-SHA256 imzalı JSON payload atar.
// Imza başlıkları: X-SMS-Event, X-SMS-Signature (HMAC-SHA256 hex), X-SMS-Timestamp.
// Imza = HMAC-SHA256(secret, `${event}\n${timestamp}\n${JSON.stringify(payload)}`).
// Gönderim best-effort + en fazla 1 yeniden deneme; ağ hataları yutulmaz (loglanır),
// uç durumu last_success_at / last_error olarak güncellenir.

const crypto = require('crypto');
const { prepareAll, prepareExecute } = require('../models/db');

const EVENT_DELIVERY = 'delivery.updated';
const EVENT_OTP_VERIFIED = 'otp.verified';
const EVENT_BALANCE_LOW = 'balance.low';
const EVENT_CAMPAIGN_CANCELLED = 'campaign.cancelled';

// Bir uca imzalı event gönderir. Başarı/hatayı webhook_endpoints'e yazar.
async function dispatchToEndpoint(endpoint, event, payload) {
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac('sha256', String(endpoint.secret))
    .update(`${event}\n${ts}\n${body}`)
    .digest('hex');

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(endpoint.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SMS-Event': event,
        'X-SMS-Timestamp': String(ts),
        'X-SMS-Signature': signature,
        'User-Agent': 'SMS-Panel-Webhook/1.0',
      },
      body,
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (res.ok) {
      prepareExecute('UPDATE webhook_endpoints SET last_success_at = CURRENT_TIMESTAMP, last_error = NULL WHERE id = ?', [endpoint.id]);
      return true;
    }
    prepareExecute('UPDATE webhook_endpoints SET last_error = ? WHERE id = ?', [`HTTP ${res.status}`, endpoint.id]);
    return false;
  } catch (e) {
    prepareExecute('UPDATE webhook_endpoints SET last_error = ? WHERE id = ?', [String(e.message || e).slice(0, 300), endpoint.id]);
    return false;
  }
}

// Event'i ilgili kullanıcının tüm aktif uçlarına gönderir. Bir kez dener; başarısızsa
// bir kez daha (kısa bekleme) yener. Çağıran akışı asla bozmaz (best-effort).
async function dispatchEvent(userId, event, payload) {
  const endpoints = prepareAll(
    'SELECT id, url, secret FROM webhook_endpoints WHERE user_id = ? AND is_active = 1',
    [userId]
  );
  if (!endpoints.length) return;

  for (const ep of endpoints) {
    let ok = await dispatchToEndpoint(ep, event, payload);
    if (!ok) {
      await new Promise((r) => setTimeout(r, 250));
      await dispatchToEndpoint(ep, event, payload);
    }
  }
}

// Kullanıcının olay akışını senkron bloklamamak için fire-and-forget sarmalar.
function emit(userId, event, payload) {
  dispatchEvent(userId, event, payload).catch(() => {});
}

module.exports = { dispatchEvent, dispatchToEndpoint, emit, EVENT_DELIVERY, EVENT_OTP_VERIFIED, EVENT_BALANCE_LOW, EVENT_CAMPAIGN_CANCELLED };
