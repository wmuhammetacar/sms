const express = require('express');
const { prepareGet, prepareAll } = require('../models/db');
const { authAny, requireScope } = require('../middleware/auth');
const { TZ_OFFSET_MIN } = require('../utils/campaign');

const router = express.Router();
// Raporlama yalnız 'reports' yetkili API anahtarlarına (ya da panel kullanıcısına) açık.
router.use(authAny, requireScope('reports'));
const DATE_EXPR = `date(created_at, '${TZ_OFFSET_MIN} minutes')`;

// Raporlama uçları: sağlayıcı karşılaştırma, maliyet analizi, günlük hacim, en yoğun kampanyalar.
// Kullanıcı kendi verisini, admin tüm paneli görür.

function scope(req) {
  return req.user.role === 'admin'
    ? { where: '', params: [] }
    : { where: 'WHERE user_id = ?', params: [req.user.id] };
}

router.get('/overview', authAny, (req, res) => {
  const { where, params } = scope(req);

  // Sağlayıcı bazında özet: toplam, başarı, başarısızlık, harcanan kredi, başarı oranı.
  const providers = prepareAll(
    `SELECT provider,
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(credits_used) AS credits_used
     FROM sms_logs ${where} GROUP BY provider ORDER BY total DESC`,
    params
  ).map((r) => ({
    provider: r.provider || 'bilinmiyor',
    total: r.total,
    sent: r.sent,
    failed: r.failed,
    creditsUsed: r.credits_used || 0,
    successRate: r.total > 0 ? Math.round((r.sent / r.total) * 1000) / 10 : 0,
  }));

  // Son 30 günün günlük hacmi (kullanıcı için) — eksik günler 0'la doldurulur.
  const dayWhere = scope(req).where
    ? `${scope(req).where} AND created_at >= datetime('now', '-29 days')`
    : "WHERE created_at >= datetime('now', '-29 days')";
  const dayRows = prepareAll(
    `SELECT ${DATE_EXPR} AS day,
            COUNT(*) AS total,
            SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
            SUM(credits_used) AS credits_used
     FROM sms_logs ${dayWhere}
     GROUP BY day ORDER BY day`,
    params
  );
  const byDay = Object.fromEntries(dayRows.map((r) => [r.day, r]));
  const now = new Date(Date.now() + TZ_OFFSET_MIN * 60000);
  const daily = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(now.getDate() - i);
    const key = d.toISOString().split('T')[0];
    const row = byDay[key];
    daily.push({ day: key, total: row?.total || 0, sent: row?.sent || 0, creditsUsed: row?.credits_used || 0 });
  }

  // Kaynak dağılımı: kampanya bazlı mı, tekli gönderim mi (campaign_id NULL) olduğu.
  const sourceRows = prepareAll(
    `SELECT CASE WHEN campaign_id IS NULL THEN 'tekil' ELSE 'kampanya' END AS source,
            COUNT(*) AS total,
            SUM(credits_used) AS credits_used
     FROM sms_logs ${where} GROUP BY source`,
    params
  );

  const totals = prepareGet(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent,
            SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
            SUM(credits_used) AS credits_used
     FROM sms_logs ${where}`,
    params
  );

  // En maliyetli / en büyük son birkaç kampanya (admin için tümü, kullanıcı için kendisi).
  const topCampaigns = prepareAll(
    `SELECT c.id, c.title, c.total_count, c.sent_count, c.failed_count, c.credits_reserved, c.credits_used,
            c.created_at, u.username
     FROM campaigns c LEFT JOIN users u ON c.user_id = u.id
     ${req.user.role === 'admin' ? '' : 'WHERE c.user_id = ?'}
     ORDER BY c.credits_used DESC LIMIT 10`,
    req.user.role === 'admin' ? [] : [req.user.id]
  );

  res.json({
totals: {
        total: totals?.total || 0,
        sent: totals?.sent || 0,
        failed: totals?.failed || 0,
        creditsUsed: totals?.credits_used || 0,
      },
      providers,
      daily,
      sources: sourceRows,
      topCampaigns,
    });
});

// F1-B: Müşteri (dış sistem) raporu — tek bir API anahtarının kullanımına özel özet.
// Bu uç yalnız API anahtarı kimliğiyle çalışır; panel kullanıcısı ise 400 alır (bulanık olmamalı).
router.get('/client', (req, res) => {
  if (req.authMethod !== 'api_key' || !req.apiKeyId) {
    return res.status(400).json({ error: 'Bu rapor yalnız API anahtarı kimliğiyle kullanılabilir' });
  }
  const keyId = req.apiKeyId;
  const today = `${new Date(Date.now() + TZ_OFFSET_MIN * 60000).toISOString().split('T')[0]}`;

  const key = prepareGet('SELECT id, name, prefix, daily_credit_cap, scopes, created_at FROM api_keys WHERE id = ?', [keyId]);
  if (!key) return res.status(404).json({ error: 'Anahtar bulunamadı' });

  const todayUsed = prepareGet(
    'SELECT COALESCE(SUM(credits_used),0) AS used FROM api_key_usage WHERE api_key_id = ? AND day = ?',
    [keyId, today]
  );

  const totals = prepareGet(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN s.status = 'sent' THEN 1 ELSE 0 END) AS sent,
            SUM(CASE WHEN s.status = 'failed' THEN 1 ELSE 0 END) AS failed,
            COALESCE(SUM(s.credits_used),0) AS credits_used
     FROM sms_logs s WHERE s.user_id = ?`, [key.user_id]
  );

  const last30 = prepareAll(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(credits_used),0) AS credits_used,
            SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent
     FROM sms_logs WHERE user_id = ? AND created_at >= datetime('now', '-29 days')`, [key.user_id]
  );

  res.json({
    key: { id: key.id, name: key.name, prefix: key.prefix },
    dailyCreditCap: key.daily_credit_cap,
    quota: {
      today: todayUsed?.used || 0,
      cap: key.daily_credit_cap || 0,
      remaining: key.daily_credit_cap ? Math.max(0, key.daily_credit_cap - (todayUsed?.used || 0)) : null,
    },
    totals: {
      allTime: totals?.total || 0,
      sent: totals?.sent || 0,
      failed: totals?.failed || 0,
      creditsUsed: totals?.credits_used || 0,
    },
    last30: {
      total: last30[0]?.total || 0,
      sent: last30[0]?.sent || 0,
      creditsUsed: last30[0]?.credits_used || 0,
    },
  });
});

module.exports = router;