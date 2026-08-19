// Periyodik otomasyon zamanlayıcısı: next_run_at geçmiş ve aktif (is_active=1) otomasyonları
// konumlandırılmış bir aralıkla seçer, her biri için kendi adına yeni bir kampanya + kredi
// rezervasyonu açar ve worker'ı tetikler. Kredi yetersizliği gibi kalıcı tekrarlayan hatalarda
// otomasyon kendini pasifleştirir (her çevrim tekrar denememek için).
const { prepareAll, prepareExecute, transaction } = require('../models/db');
const { createCampaign } = require('./campaign');
const { kick } = require('./sender');

const CHECK_MS = parseInt(process.env.AUTOMATION_CHECK_MS || '30000', 10); // 30 sn

let timer = null;

function nextRun(intervalMinutes) {
  return new Date(Date.now() + intervalMinutes * 60000).toISOString().slice(0, 19).replace('T', ' ');
}

// Bir otomasyonu çalıştırır. Başarı/başarısızlık sonucunu döndürür.
async function runAutomation(auto) {
  // Hedefi çöz
  let list = [];
  const MAX = 250000;
  if (auto.target_type === 'segment') {
    const { resolveSegment } = require('./segments');
    let rules = {};
    try {
      rules = auto.target_value ? JSON.parse(auto.target_value) : {};
    } catch (e) {
      return { error: 'segment kuralı bozuk' };
    }
    list = resolveSegment(auto.user_id, rules, MAX);
  } else if (auto.target_type === 'group') {
    const where = ['user_id = ?'];
    const params = [auto.user_id];
    if (auto.target_value) { where.push('group_name = ?'); params.push(auto.target_value); }
    list = prepareAll(
      `SELECT phone, fullname FROM contacts WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ${MAX + 1}`,
      params
    ).map((r) => ({ phone: r.phone, fullname: r.fullname || '' }));
  }
  if (list.length === 0) return { skipped: true, reason: 'hedef boş' };

  let out;
  try {
    out = createCampaign(auto.user_id, list.slice(0, MAX), {
      message: auto.message,
      senderId: auto.sender_id || 'SMS Panel',
      title: auto.title || auto.name,
      scheduledAtRaw: undefined,
      idemKey: undefined,
    });
  } catch (err) {
    return { error: err.message };
  }
  if (out.kind !== 'ok') return { error: `hedef tümü filtrelendi (${out.kind})` };
  kick();
  return { campaignId: out.campaignId, totalQueued: out.totalQueued };
}

async function tickAutomations() {
  const due = prepareAll(
    "SELECT * FROM automations WHERE is_active = 1 AND next_run_at <= datetime('now') ORDER BY next_run_at ASC LIMIT 20"
  );
  for (const auto of due) {
    const result = await runAutomation(auto);
    transaction(() => {
      // next_run_at her koşuda interval kadar ileri alınır (kaçırılanları topluca göndermez).
      prepareExecute('UPDATE automations SET last_run_at = CURRENT_TIMESTAMP, next_run_at = ? WHERE id = ?', [nextRun(auto.interval_minutes), auto.id]);
      if (result.error) {
        // Kalıcı hata (bakiye, hedef boş) durumunda otomasyonu pasifleştir: her çevrimde
        // aynı hatayı tekrar işleme. Kullanıcı sonradan tekrar açabilir.
        prepareExecute('UPDATE automations SET is_active = 0 WHERE id = ?', [auto.id]);
        console.error(`[automation] #${auto.id} durduruldu:`, result.error);
      }
    });
  }
}

function startAutomationTicker() {
  if (timer) return;
  const loop = () => { tickAutomations().finally(() => { timer = setTimeout(loop, CHECK_MS); }); };
  timer = setTimeout(loop, CHECK_MS);
  timer.unref();
}

function stopAutomationTicker() {
  if (timer) { clearTimeout(timer); timer = null; }
}

module.exports = { startAutomationTicker, stopAutomationTicker, tickAutomations, runAutomation };