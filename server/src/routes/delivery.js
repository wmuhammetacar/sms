const express = require('express');
const crypto = require('crypto');
const { getDB } = require('../models/db');
const { emit, EVENT_DELIVERY } = require('../utils/webhooks');

const router = express.Router();

// Twilio status callback imzası: X-Twilio-Signature doğrulanır (TWILIO_AUTH_TOKEN ayarlıysa).
// Sahtelenmiş callback'in SMS'leri 'delivered' göstermesini engeller. Best-effort: token yoksa
// atlanır (mock test akışları bozulmasın).
function twilioVerify(req) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return true;
  const sig = req.header('X-Twilio-Signature');
  if (!sig) return false;
  const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;
  const params = Object.keys(req.body || {}).sort();
  let message = url;
  for (const k of params) {
    message += k + req.body[k];
  }
  const expected = crypto.createHmac('sha256', token).update(message).digest('base64');
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Sağlayıcı teslim (delivery) raporları: Twilio status callback'i.
// sms_logs durumunu 'delivered'/'failed' yapar ve gerçek num_segments'i kaydeder.
// Doğrulama: imza + SID ile eşleştirilir; yalnız ilgili satırı günceller. Best-effort.
router.post('/', (req, res) => {
  if (!twilioVerify(req)) {
    return res.status(401).json({ ok: false, error: 'Geçersiz imza' });
  }
  const { MessageSid, MessageStatus, NumSegments } = req.body || {};
  if (!MessageSid || !MessageStatus) {
    return res.status(400).json({ ok: false, error: 'Bilinmeyen rapor biçimi' });
  }

  const status = MessageStatus === 'delivered' ? 'delivered'
    : (MessageStatus === 'failed' || MessageStatus === 'undelivered') ? 'failed' : null;

  if (!status) return res.json({ ok: true, note: 'Ara durum, güncellenmedi' });

  const db = getDB();
  const rows = db.prepare(
    "SELECT id, user_id, provider_response, recipient FROM sms_logs WHERE provider = 'twilio' AND provider_response LIKE ?"
  ).all(`%"sid":"${MessageSid}"%`);

  for (const row of rows) {
    let response;
    try {
      response = JSON.parse(row.provider_response);
    } catch (e) {
      response = null;
    }
    if (response) {
      response.delivery_status = MessageStatus;
      if (NumSegments) response.num_segments = parseInt(NumSegments, 10) || 1;
      db.prepare("UPDATE sms_logs SET status = ?, provider_response = ? WHERE id = ?")
        .run(status, JSON.stringify(response), row.id);
    } else {
      db.prepare('UPDATE sms_logs SET status = ? WHERE id = ?').run(status, row.id);
    }
    emit(row.user_id, EVENT_DELIVERY, {
      logId: row.id,
      phone: row.recipient,
      status,
      providerStatus: MessageStatus,
      numSegments: NumSegments ? parseInt(NumSegments, 10) : undefined,
      at: new Date().toISOString(),
    });
  }

  res.json({ ok: true, updated: rows.length });
});

// ---- Netgsm DLR callback ---------------------------------------------------------------
// Netgsm panelinden callback URL olarak bu uç set edilir. Gönderim formatı:
//   POST msgid=BULKID&status=1&phone=905XXXXXXXXX (form-encoded veya query)
// Status kodları: 0=bekliyor, 1=teslim, 2=teslim edilmedi, 3=operatörde
// Güvenlik: NETGSM_DLR_CALLBACK_SECRET set edilmişse X-DLR-Secret başlığı zorunludur.
const NETGSM_DLR_SECRET = process.env.NETGSM_DLR_CALLBACK_SECRET || '';
const NETGSM_DLR_STATUS = { '0': null, '1': 'delivered', '2': 'failed', '3': null };

router.post('/netgsm', (req, res) => {
  // Opsiyonel paylaşılan sır doğrulaması
  if (NETGSM_DLR_SECRET && req.get('X-DLR-Secret') !== NETGSM_DLR_SECRET) {
    return res.status(401).json({ ok: false, error: 'Geçersiz DLR secret' });
  }

  const msgid = req.body.msgid || req.query.msgid || '';
  const statusCode = String(req.body.status || req.query.status || '').trim();
  const phone = req.body.phone || req.query.phone || '';

  if (!msgid || !statusCode) {
    return res.status(400).json({ ok: false, error: 'msgid ve status zorunludur' });
  }

  const newStatus = NETGSM_DLR_STATUS[statusCode];
  if (!newStatus) {
    return res.json({ ok: true, note: 'Ara durum, güncellenmedi' });
  }

  const db = getDB();
  const rows = db.prepare(
    "SELECT id, user_id, recipient, provider_response FROM sms_logs WHERE provider = 'netgsm' AND provider_msg_id = ? AND status = 'sent'"
  ).all(msgid);

  for (const row of rows) {
    let response;
    try { response = JSON.parse(row.provider_response || '{}'); } catch (e) { response = {}; }
    response.dlr_status = statusCode;
    response.dlr_phone = phone;
    response.dlr_at = new Date().toISOString();

    db.prepare('UPDATE sms_logs SET status = ?, provider_response = ? WHERE id = ?')
      .run(newStatus, JSON.stringify(response), row.id);

    emit(row.user_id, EVENT_DELIVERY, {
      logId: row.id,
      phone: row.recipient,
      status: newStatus,
      providerStatus: statusCode,
      provider: 'netgsm',
      at: new Date().toISOString(),
    });
  }

  res.json({ ok: true, updated: rows.length });
});

module.exports = router;