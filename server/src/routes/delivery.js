const express = require('express');
const { getDB } = require('../models/db');

const router = express.Router();

// Sağlayıcı teslim (delivery) raporları: Twilio status callback'i.
// sms_logs durumunu 'delivered'/'failed' yapar ve gerçek num_segments'i kaydeder.
// Doğrulama: SID ile eşleştirilir; yalnız ilgili satırı günceller. Auth'suz/best-effort.
router.post('/', (req, res) => {
  const { MessageSid, MessageStatus, NumSegments } = req.body || {};
  if (!MessageSid || !MessageStatus) {
    return res.status(400).json({ ok: false, error: 'Bilinmeyen rapor biçimi' });
  }

  const status = MessageStatus === 'delivered' ? 'delivered'
    : (MessageStatus === 'failed' || MessageStatus === 'undelivered') ? 'failed' : null;

  if (!status) return res.json({ ok: true, note: 'Ara durum, güncellenmedi' });

  const db = getDB();
  const rows = db.prepare(
    "SELECT id, provider_response FROM sms_logs WHERE provider = 'twilio' AND provider_response LIKE ?"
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
  }

  res.json({ ok: true, updated: rows.length });
});

module.exports = router;