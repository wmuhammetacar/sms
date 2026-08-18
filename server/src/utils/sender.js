// Arka plan gönderim işçisi (in-process kuyruk).
// /sms/send kampanyayı ve alıcılarını DB'ye yazıp anında döner; buradaki worker
// bekleyen alıcıları sırayla işler. Sunucu yeniden başlasa bile 'processing'/'queued'
// kalan kampanyalar bekleyen alıcılarıyla kaldığı yerden devam eder.
const { prepareGet, prepareAll, prepareExecute, transaction } = require('../models/db');
const { sendSMS, isInvalidNumberError } = require('./smsProvider');
const { personalize, normalizePhone } = require('./phone');

const CONCURRENCY = parseInt(process.env.SMS_CONCURRENCY || '5', 10);   // aynı anda işlenecek alıcı sayısı
const IDLE_MS = parseInt(process.env.SMS_IDLE_MS || '3000', 10);        // boştayken sonraki kontrol arası
const BATCH = parseInt(process.env.SMS_BATCH || '50', 10);             // bir turda çekilecek bekleyen alıcı sayısı

// Geçici hatalarda tekrar deneme ve sağlayıcı hız sınırı ayarları
const MAX_RETRIES = parseInt(process.env.SMS_MAX_RETRIES || '2', 10);       // ilk denemeden sonraki tekrar sayısı
const RETRY_BASE_MS = parseInt(process.env.SMS_RETRY_BASE_MS || '500', 10); // exponential backoff taban süresi
const RATE_PER_SEC = parseFloat(process.env.SMS_RATE_PER_SEC || '0');       // 0 = sınırsız; sağlayıcı saniye limiti

let ticking = false;
let timer = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Sağlayıcı yanıtındaki hassas alanları (token, secret, auth, account sid vb.)
// DB'ye yazmadan önce maskeler. message SID / textId gibi izleme alanları korunur.
const SENSITIVE_KEY = /token|secret|password|auth|apikey|api_key|account.?sid|credential/i;
function maskProviderResponse(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = Array.isArray(obj) ? [] : {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_KEY.test(k)) out[k] = '***';
    else if (v && typeof v === 'object') out[k] = maskProviderResponse(v);
    else out[k] = v;
  }
  return out;
}

// Sağlayıcı hız sınırı: eşzamanlı gönderimleri saniyede RATE_PER_SEC adede indirger.
// Her çağrı bir zaman "slotu" rezerve eder; slotlar birbirini ezmeden sıraya girer.
// Slot rezervasyonu tekil iş parçacığında atomiktir; retry'larla bile saniyelik
// başlangıç oranı RATE_PER_SEC'i aşamaz (retry'lar da kendi slotlarını bekler).
let nextSlotAt = 0;
async function throttle() {
  if (!RATE_PER_SEC || RATE_PER_SEC <= 0) return;
  const minGap = 1000 / RATE_PER_SEC;
  const now = Date.now();
  const slot = Math.max(now, nextSlotAt);
  nextSlotAt = slot + minGap;
  const wait = slot - now;
  if (wait > 0) await sleep(wait);
}

// Sağlayıcı yanıtını JSON'a çevirirken boyutu sınırlar: hatalı/uzun yanıtlar DB
// satırını şişirmesin. Sınır aşılırsa detay düşürülür, geçerli JSON korunur.
const MAX_RESPONSE_JSON = 2000;
function buildResponseJson(ok, result) {
  const summary = {
    attempts: result.attempts,
    ...(ok ? {} : { error: result.message }),
  };
  try {
    const full = JSON.stringify({ ...summary, ...maskProviderResponse(result.providerResponse || {}) });
    if (full.length <= MAX_RESPONSE_JSON) return full;
    return JSON.stringify({ ...summary, providerResponse: 'truncated' });
  } catch (e) {
    return JSON.stringify({ attempts: result.attempts, error: 'yanıt serileştirilemedi' });
  }
}

// SMS'i throttle ve backoff'lu retry ile gönderir. Başarılı olana ya da
// denemeler bitene kadar tekrarlar; sonucu deneme sayısıyla döndürür.
// sendFn testlerde sahte sağlayıcı enjekte etmeyi sağlar (varsayılan gerçek sendSMS).
async function sendWithRetry(phone, message, senderId, sendFn = sendSMS) {
  let result;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    await throttle();
    try {
      result = await sendFn(phone, message, senderId);
    } catch (err) {
      result = { success: false, message: err.message, provider: process.env.SMS_PROVIDER || 'textbelt' };
    }
    if (result.success) return { ...result, attempts: attempt + 1 };
    // Kalıcı hata (geçersiz numara, bloke gönderici vb.): retry anlamsız, krediyi boşa tüketme
    if (result.permanent) return { ...result, attempts: attempt + 1 };
    if (attempt < MAX_RETRIES) {
      await sleep(RETRY_BASE_MS * Math.pow(2, attempt)); // 500ms, 1s, 2s...
    }
  }
  return { ...result, attempts: MAX_RETRIES + 1 };
}

// Tek bir alıcıyı işler: SMS gönderir, log yazar, sayaçları ve (başarısızsa) iadeyi kaydeder.
// sendFn testlerde sahte sağlayıcı enjekte etmeyi sağlar (varsayılan gerçek sendSMS).
async function processRecipient(campaign, recipient, sendFn) {
  const message = personalize(campaign.message, recipient);
  const result = await sendWithRetry(recipient.phone, message, campaign.sender_id || 'SMS Panel', sendFn);
  const ok = !!result.success;
  const cpm = campaign.credit_per_message;

  transaction(() => {
    prepareExecute(
      'INSERT INTO sms_logs (user_id, campaign_id, recipient, message, sender_id, status, provider, provider_response, credits_used) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        campaign.user_id, campaign.id, recipient.phone, message, campaign.sender_id,
        ok ? 'sent' : 'failed',
        result.provider,
        buildResponseJson(ok, result),
        ok ? cpm : 0,
      ]
    );
    prepareExecute('UPDATE campaign_recipients SET status = ? WHERE id = ?', [ok ? 'sent' : 'failed', recipient.id]);

    if (ok) {
      prepareExecute('UPDATE campaigns SET sent_count = sent_count + 1, credits_used = credits_used + ? WHERE id = ?', [cpm, campaign.id]);
      // Numara artık çalışıyor: eskiden geçersiz listesindeyse (yeniden atanmış olabilir) çıkar
      prepareExecute('DELETE FROM invalid_numbers WHERE user_id = ? AND phone = ?', [campaign.user_id, recipient.phone]);
    } else {
      // Rezerve edilen kredi başarısız gönderim için iade edilir
      prepareExecute('UPDATE campaigns SET failed_count = failed_count + 1 WHERE id = ?', [campaign.id]);
      prepareExecute('UPDATE users SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [cpm, campaign.user_id]);
      prepareExecute(
        'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
        [campaign.user_id, cpm, 'add', `Kampanya #${campaign.id} iade (başarısız: ${recipient.phone})`]
      );
      // "Geçersiz/eskimiş numara" hatasıysa otomatik olarak listelemeye al (sonraki gönderimlerde atlanır)
      if (isInvalidNumberError(result)) {
        prepareExecute(
          'INSERT OR IGNORE INTO invalid_numbers (user_id, phone, reason, provider, provider_response) VALUES (?, ?, ?, ?, ?)',
          [
            campaign.user_id, normalizePhone(recipient.phone), 'otomatik_tespit',
            result.provider, buildResponseJson(ok, result),
          ]
        );
      }
    }
  });
  return ok;
}

// Bir kampanyanın bekleyen alıcılarını CONCURRENCY kadar paralel işleyerek bitirir.
async function processCampaign(campaign) {
  prepareExecute("UPDATE campaigns SET status = 'processing' WHERE id = ?", [campaign.id]);

  // campaign nesnesini güncel kredi alanıyla tazele
  const fresh = prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaign.id]);

  for (;;) {
    const pending = prepareAll(
      "SELECT * FROM campaign_recipients WHERE campaign_id = ? AND status = 'pending' LIMIT ?",
      [fresh.id, BATCH]
    );
    if (pending.length === 0) break;

    for (let i = 0; i < pending.length; i += CONCURRENCY) {
      const chunk = pending.slice(i, i + CONCURRENCY);
      await Promise.all(chunk.map((r) => processRecipient(fresh, r)));
    }
  }

  prepareExecute("UPDATE campaigns SET status = 'completed' WHERE id = ?", [campaign.id]);
}

// Zamanı gelmiş (queued/processing) kampanyaları en eskiden yeniye işler.
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    for (;;) {
      const campaign = prepareGet(
        `SELECT * FROM campaigns
         WHERE status IN ('queued', 'processing', 'scheduled')
           AND (scheduled_at IS NULL OR scheduled_at <= datetime('now'))
         ORDER BY created_at ASC LIMIT 1`
      );
      if (!campaign) break;
      try {
        await processCampaign(campaign);
      } catch (err) {
        console.error(`[worker] Kampanya #${campaign.id} işlenemedi:`, err.message);
        prepareExecute("UPDATE campaigns SET status = 'failed' WHERE id = ?", [campaign.id]);
      }
    }
  } finally {
    ticking = false;
  }
}

// Worker'ı başlatır: düzenli aralıkla zamanı gelen kampanyaları kontrol eder.
function startWorker() {
  if (timer) return;
  const loop = () => { tick().finally(() => { timer = setTimeout(loop, IDLE_MS); }); };
  timer = setTimeout(loop, 500);
}

// Yeni kampanya kuyruğa alındığında beklemeden tetiklemek için.
function kick() {
  tick();
}

function stopWorker() {
  if (timer) { clearTimeout(timer); timer = null; }
}

// Worker'ı durdurur ve devam eden tick'in bitmesini bekler (graceful shutdown).
async function stopWorkerAndWait(timeoutMs = 10000) {
  stopWorker();
  const started = Date.now();
  while (ticking) {
    if (Date.now() - started > timeoutMs) break;
    await new Promise((r) => setTimeout(r, 50));
  }
}

module.exports = { startWorker, kick, stopWorker, stopWorkerAndWait, tick, sendWithRetry, throttle, maskProviderResponse, processRecipient };
