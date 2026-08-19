// Netgsm DLR (Delivery Report) polling: gönderilen SMS'lerin teslimat durumunu
// periyodik olarak Netgsm raporlama API'sinden sorgular ve sms_logs'u günceller.
//
// İki mekanizma desteklenir:
// 1) Poller: belirli aralıkla Netgsm'e sorgu atar (bu dosya)
// 2) Callback: Netgsm'in POST ettiği teslimat raporu (delivery.js'te)
//
// Env:
//   NETGSM_DLR_ENABLED     — true ise poller başlatılır (varsayılan false)
//   NETGSM_DLR_POLL_MS     — sorgu aralığı ms (varsayılan 60000)
//   NETGSM_DLR_BATCH       — tur başına sorgulanacak SMS sayısı (varsayılan 100)
//   NETGSM_DLR_MAX_AGE_HOURS — kaç saatlik SMS'lere bakılır (varsayılan 48)

const fetch = require('node-fetch');
const { prepareAll, prepareExecute } = require('../models/db');
const log = require('./logger');

const DLR_ENABLED   = process.env.NETGSM_DLR_ENABLED === 'true';
const POLL_MS       = parseInt(process.env.NETGSM_DLR_POLL_MS || '60000', 10);
const BATCH         = parseInt(process.env.NETGSM_DLR_BATCH || '100', 10);
const MAX_AGE_HOURS = parseInt(process.env.NETGSM_DLR_MAX_AGE_HOURS || '48', 10);

let timer = null;
let running = false;

// Netgsm DLR status kodları → bizim status modelimiz
const DLR_STATUS_MAP = {
  '0': null,          // bekliyor — henüz güncelleme yok
  '1': 'delivered',   // teslim edildi
  '2': 'failed',      // teslim edilemedi
  '3': null,          // operatörde bekliyor
};

// Netgsm raporlama API'sinden tek bir bulkId'nin durumunu sorgular.
async function queryDLR(bulkId) {
  const username = process.env.NETGSM_USERNAME;
  const password = process.env.NETGSM_PASSWORD;
  if (!username || !password) return null;

  try {
    const body = new URLSearchParams();
    body.append('usercode', username);
    body.append('password', password);
    body.append('bulkid', bulkId);
    body.append('type', '0'); // detaylı rapor

    const response = await fetch('https://api.netgsm.com.tr/sms/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const text = await response.text();
    return parseNetgsmReport(text.trim());
  } catch (e) {
    log.error('Netgsm DLR sorgu hatası', { bulkId, error: e.message });
    return null;
  }
}

// Netgsm rapor yanıtını ayrıştırır. Format: "bulkid durum telefon tarih" (satır satır)
// Hata durumu: "30", "40" vb. tek satır kod döner.
function parseNetgsmReport(text) {
  if (!text) return [];
  // Hata kodu kontrolü (tek satır sayısal)
  if (/^\d{2,3}$/.test(text)) {
    log.debug('Netgsm DLR hata kodu', { code: text });
    return [];
  }
  const results = [];
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 3) {
      results.push({
        bulkId: parts[0],
        statusCode: parts[1],
        phone: parts[2],
        date: parts[3] || null,
        status: DLR_STATUS_MAP[parts[1]] || null,
      });
    }
  }
  return results;
}

// Bir tur: status='sent', provider='netgsm' olan son MAX_AGE_HOURS saat içindeki
// SMS'lerin provider_msg_id'sini çeker ve Netgsm'e sorgular.
async function pollOnce() {
  if (running) return;
  running = true;
  try {
    const rows = prepareAll(
      `SELECT id, user_id, recipient, provider_msg_id, provider_response
       FROM sms_logs
       WHERE provider = 'netgsm'
         AND status = 'sent'
         AND provider_msg_id IS NOT NULL
         AND provider_msg_id != ''
         AND created_at >= datetime('now', ? || ' hours')
       ORDER BY created_at DESC LIMIT ?`,
      [`-${MAX_AGE_HOURS}`, BATCH]
    );

    if (rows.length === 0) { running = false; return; }

    // Bulk ID'leri tekil grupla (aynı bulk ID birden fazla log'ta olabilir)
    const bulkIds = [...new Set(rows.map((r) => r.provider_msg_id).filter(Boolean))];

    for (const bulkId of bulkIds) {
      const reports = await queryDLR(bulkId);
      if (!reports || reports.length === 0) continue;

      for (const report of reports) {
        if (!report.status) continue; // bekliyor, henüz güncelleme yok

        // Bu raporu eşleşen sms_log satırına uygula
        const matching = rows.filter((r) => r.provider_msg_id === bulkId);
        for (const row of matching) {
          try {
            let response;
            try { response = JSON.parse(row.provider_response || '{}'); } catch (e) { response = {}; }
            response.dlr_status = report.statusCode;
            response.dlr_date = report.date;

            prepareExecute(
              'UPDATE sms_logs SET status = ?, provider_response = ? WHERE id = ? AND status = ?',
              [report.status, JSON.stringify(response), row.id, 'sent']
            );

            // Event webhook yayınla (geç bağlama)
            const { emit, EVENT_DELIVERY } = require('./webhooks');
            emit(row.user_id, EVENT_DELIVERY, {
              logId: row.id,
              phone: row.recipient,
              status: report.status,
              providerStatus: report.statusCode,
              provider: 'netgsm',
              at: new Date().toISOString(),
            });
          } catch (e) {
            log.error('DLR güncelleme hatası', { logId: row.id, error: e.message });
          }
        }
      }
    }

    log.debug('Netgsm DLR poll turu tamamlandı', { checked: bulkIds.length });
  } catch (e) {
    log.error('DLR poll hatası', { error: e.message });
  } finally {
    running = false;
  }
}

function startDLRPoller() {
  if (!DLR_ENABLED || timer) return;
  log.info('Netgsm DLR poller başlatıldı', { pollMs: POLL_MS, batch: BATCH, maxAgeHours: MAX_AGE_HOURS });
  const loop = () => { pollOnce().finally(() => { timer = setTimeout(loop, POLL_MS); }); };
  timer = setTimeout(loop, POLL_MS);
  if (timer.unref) timer.unref();
}

function stopDLRPoller() {
  if (timer) { clearTimeout(timer); timer = null; }
}

module.exports = { startDLRPoller, stopDLRPoller, pollOnce, queryDLR, parseNetgsmReport };
