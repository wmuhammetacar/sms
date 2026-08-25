// Arka plan gönderim işçisi (in-process kuyruk).
// /sms/send kampanyayı ve alıcılarını DB'ye yazıp anında döner; buradaki worker
// bekleyen alıcıları sırayla işler. Sunucu yeniden başlasa bile 'processing'/'queued'
// kalan kampanyalar bekleyen alıcılarıyla kaldığı yerden devam eder.
const { prepareGet, prepareAll, prepareExecute, transaction } = require('../models/db');
const { sendSMS, sendWithProvider, isInvalidNumberError } = require('./smsProvider');
const { personalize, normalizePhone } = require('./phone');

const CONCURRENCY = parseInt(process.env.SMS_CONCURRENCY || '20', 10);   // aynı anda işlenecek alıcı sayısı
const IDLE_MS = parseInt(process.env.SMS_IDLE_MS || '3000', 10);        // boştayken sonraki kontrol arası
const BATCH = parseInt(process.env.SMS_BATCH || '500', 10);             // bir turda çekilecek bekleyen alıcı sayısı
// Aynı anda işlenecek kampanya sayısı: sağlayıcı beklemeleri (await) diğer kampanyanın
// gönderimleriyle iç içe geçer, böylece toplam verim tek kampanyanın CONCURRENCY'siyle sınırlanmaz.
const CAMPAIGN_CONCURRENCY = parseInt(process.env.SMS_CAMPAIGN_CONCURRENCY || '2', 10);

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

// Tek bir alıcıyı gönderir ve yazma için gereken veriyi hazırlar (DB'ye dokunmaz).
// Sonuçlar processCampaign'de toplanıp batch olarak tek transaction'da yazılır;
// böylece milyonluk kampanyalarda transaction/lock yükü ciddi biçimde azalır.
// SIM bank: campaign'de sim_card_id varsa o SIM'in sağlayıcısı kullanılır.
async function prepareRecipient(campaign, recipient, sendFn) {
  let vars = {};
  try { if (campaign.vars) vars = JSON.parse(campaign.vars); } catch (e) { /* varsayılan boş kalsın */ }
  const message = personalize(campaign.message, recipient, vars);

  // SIM bank: kampanya bir SIM kartı ile ilişkiliyse o sağlayıcıyı kullan
  let result;
  if (campaign.sim_card_id) {
    const sim = prepareGet('SELECT * FROM sim_cards WHERE id = ? AND is_active = 1', [campaign.sim_card_id]);
    if (sim && sim.provider && sim.api_key) {
      const providerConfig = {
        provider: sim.provider,
        api_key: sim.api_key,
        api_secret: sim.api_secret,
        from_number: sim.from_number,
        api_url: sim.api_url,
        extra: sim.extra ? JSON.parse(sim.extra) : {},
      };
      result = await sendWithProvider(recipient.phone, message, campaign.sender_id || 'SMS Panel', providerConfig);
      result.provider = sim.provider;
    } else {
      result = await sendWithRetry(recipient.phone, message, campaign.sender_id || 'SMS Panel', sendFn);
    }
  } else {
    result = await sendWithRetry(recipient.phone, message, campaign.sender_id || 'SMS Panel', sendFn);
  }

  return {
    recipientId: recipient.id,
    phone: recipient.phone,
    userId: campaign.user_id,
    campaignId: campaign.id,
    senderId: campaign.sender_id || 'SMS Panel',
    ok: !!result.success,
    cpm: campaign.credit_per_message,
    provider: result.provider || 'unknown',
    providerMsgId: result.providerMsgId || null,
    responseJson: buildResponseJson(!!result.success, result),
    message,
    invalidRegister: !result.success && isInvalidNumberError(result),
  };
}

// Hazırlanan sonuçları normalize edilmiş aynı kampanyanın yazmalarıyla tek transaction'da
// diske basar: loglar, alıcı durumları, kampanya sayaçları, (başarısızsa) iadeler ve
// otomatik geçersiz numara kaydı. Ok yazım sayısını döndürür.
function persistResults(results = []) {
  if (results.length === 0) return 0;
  const first = results[0];
  transaction(() => {
    let okCount = 0;
    let failCount = 0;
    let creditSum = 0;
    let refundSum = 0;

    for (const r of results) {
      prepareExecute(
        'INSERT INTO sms_logs (user_id, campaign_id, recipient, message, sender_id, status, provider, provider_response, credits_used, provider_msg_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [r.userId, r.campaignId, r.phone, r.message, r.senderId, r.ok ? 'sent' : 'failed', r.provider, r.responseJson, r.ok ? r.cpm : 0, r.providerMsgId || null]
      );
      prepareExecute('UPDATE campaign_recipients SET status = ? WHERE id = ?', [r.ok ? 'sent' : 'failed', r.recipientId]);

      if (r.ok) {
        okCount++;
        creditSum += r.cpm;
        // Numara artık çalışıyor: eskiden geçersiz listesindeyse (yeniden atanmış olabilir) çıkar
        prepareExecute('DELETE FROM invalid_numbers WHERE user_id = ? AND phone = ?', [r.userId, r.phone]);
      } else {
        failCount++;
        refundSum += r.cpm;
        // Rezerve edilen kredi başarısız gönderim için iade edilir
        prepareExecute(
          'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
          [r.userId, r.cpm, 'add', `Kampanya #${r.campaignId} iade (başarısız: ${r.phone})`]
        );
        // "Geçersiz/eskimiş numara" hatasıysa otomatik olarak listelemeye al (sonraki gönderimlerde atlanır)
        if (r.invalidRegister) {
          prepareExecute(
            'INSERT OR IGNORE INTO invalid_numbers (user_id, phone, reason, provider, provider_response) VALUES (?, ?, ?, ?, ?)',
            [r.userId, normalizePhone(r.phone), 'otomatik_tespit', r.provider, r.responseJson]
          );
        }
      }
    }

    if (okCount > 0) {
      prepareExecute('UPDATE campaigns SET sent_count = sent_count + ?, credits_used = credits_used + ? WHERE id = ?', [okCount, creditSum, first.campaignId]);
    }
    if (failCount > 0) {
      prepareExecute('UPDATE campaigns SET failed_count = failed_count + ? WHERE id = ?', [failCount, first.campaignId]);
    }
    if (refundSum > 0) {
      prepareExecute('UPDATE users SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [refundSum, first.userId]);
    }
  });
  return results.length;
}

// Tek bir alıcıyı işler: SMS gönderir ve sonucu kalıcılaştırır.
// sendFn testlerde sahte sağlayıcı enjekte etmeyi sağlar (varsayılan gerçek sendSMS).
async function processRecipient(campaign, recipient, sendFn = sendSMS) {
  const prepared = await prepareRecipient(campaign, recipient, sendFn);
  persistResults([prepared]);
  return prepared.ok;
}

// Bir kampanyanın bekleyen alıcılarını CONCURRENCY kadar paralel işleyerek bitirir.
// Sonuçlar BATCH ölçeğinde toplanır ve tek transaction kuşaklarında diske yazılır.
// sendFn testlerde sahte sağlayıcı enjekte etmeyi sağlar (varsayılan gerçek sendSMS).
async function processCampaign(campaign, sendFn = sendSMS) {
  // Güvenlik: bu tur başlamadan önce kampanya iptal/duraklat/tamamlanmışsa dokunma
  // (koşulsuz 'processing' yazımı iptal edilmiş bir kampanyayı diriltmesin — çift iade önlemi).
  const startStatus = prepareGet('SELECT status FROM campaigns WHERE id = ?', [campaign.id]);
  if (!startStatus || ['cancelled', 'paused', 'completed', 'failed'].includes(startStatus.status)) {
    return;
  }
  prepareExecute("UPDATE campaigns SET status = 'processing' WHERE id = ?", [campaign.id]);

  // campaign nesnesini güncel kredi alanıyla tazele
  const fresh = prepareGet('SELECT * FROM campaigns WHERE id = ?', [campaign.id]);

  for (;;) {
    // İptal/duraklatma kontrolü: her batch arasında kampanya durumunu kontrol et.
    // Başka bir istek kampanyayı iptal/duraklatmışsa işlemeyi durdur.
    const currentStatus = prepareGet('SELECT status FROM campaigns WHERE id = ?', [fresh.id]);
    if (currentStatus && (currentStatus.status === 'cancelled' || currentStatus.status === 'paused')) {
      break;
    }

    const pending = prepareAll(
      "SELECT * FROM campaign_recipients WHERE campaign_id = ? AND status = 'pending' LIMIT ?",
      [fresh.id, BATCH]
    );
    if (pending.length === 0) break;

    const batch = [];
    for (let i = 0; i < pending.length; i += CONCURRENCY) {
      // Chunk arasında da iptal kontrolü (büyük batch'lerde hızlı tepki)
      const midCheck = prepareGet('SELECT status FROM campaigns WHERE id = ?', [fresh.id]);
      if (midCheck && (midCheck.status === 'cancelled' || midCheck.status === 'paused')) break;

      const chunk = pending.slice(i, i + CONCURRENCY);
      batch.push(...(await Promise.all(chunk.map((r) => prepareRecipient(fresh, r, sendFn)))));
    }

    try {
      persistResults(batch);
    } catch (err) {
      // Batch yazma hatası: tek bir sorunlu satır tüm batch'i engellemesin, tek tek yeniden denenir
      console.error(`[worker] Kampanya #${fresh.id} toplu yazma hatası, tek tek deneniyor:`, err.message);
      for (const r of batch) {
        try {
          persistResults([r]);
        } catch (e) {
          console.error(`[worker] alıcı #${r.recipientId} yazılamadı:`, e.message);
          // Son çare: SMS zaten gönderildi. Tam kayıt (log/kredi) yazılamasa bile alıcıyı
          // 'pending' dışına al ki sonraki tick'te MÜKERRER gönderim yapılmasın.
          try {
            prepareExecute('UPDATE campaign_recipients SET status = ? WHERE id = ?', [r.ok ? 'sent' : 'failed', r.recipientId]);
          } catch (e2) { console.error(`[worker] alıcı #${r.recipientId} durumu işaretlenemedi:`, e2.message); }
        }
      }
    }
  }

  // Kampanya tamamlandı veya iptal/duraklatıldı — final durumu belirle
  const finalStatus = prepareGet('SELECT status FROM campaigns WHERE id = ?', [campaign.id]);
  if (finalStatus && finalStatus.status === 'cancelled') {
    // İptal: kalan rezerve krediyi iade et
    const camp = prepareGet('SELECT credits_reserved, credits_used, user_id FROM campaigns WHERE id = ?', [campaign.id]);
    if (camp) {
      const refund = Math.max(0, camp.credits_reserved - camp.credits_used);
      if (refund > 0) {
        transaction(() => {
          prepareExecute('UPDATE users SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [refund, camp.user_id]);
          prepareExecute(
            'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
            [camp.user_id, refund, 'add', `Kampanya #${campaign.id} iptal iadesi`]
          );
        });
      }
    }
  } else if (!finalStatus || finalStatus.status !== 'paused') {
    prepareExecute("UPDATE campaigns SET status = 'completed' WHERE id = ?", [campaign.id]);
  }
}

// Zamanı gelmiş (queued/processing/scheduled) kampanyaları en eskiden yeniye, CAMPAIGN_CONCURRENCY
// kadarını bir arada işler. Farklı kampanyaların sağlayıcı beklemeleri iç içe geçer (paralel verim).
async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    for (;;) {
      const campaigns = prepareAll(
        `SELECT * FROM campaigns
         WHERE status IN ('queued', 'processing', 'scheduled')
           AND (scheduled_at IS NULL OR scheduled_at <= datetime('now'))
         ORDER BY created_at ASC LIMIT ?`,
        [CAMPAIGN_CONCURRENCY]
      );
      if (campaigns.length === 0) break;
      await Promise.all(campaigns.map(async (campaign) => {
        try {
          await processCampaign(campaign);
        } catch (err) {
          console.error(`[worker] Kampanya #${campaign.id} işlenemedi:`, err.message);
          prepareExecute("UPDATE campaigns SET status = 'failed' WHERE id = ?", [campaign.id]);
        }
      }));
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

module.exports = { startWorker, kick, stopWorker, stopWorkerAndWait, tick, sendWithRetry, throttle, maskProviderResponse, processRecipient, processCampaign, persistResults, prepareRecipient };
