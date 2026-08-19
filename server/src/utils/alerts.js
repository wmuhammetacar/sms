// Bakiye alarm sistemi: kullanıcının kredisi eşiğin altına düşünce
// webhook endpoint'lerine 'balance.low' event'i yayınlar.
//
// Eşik önceliği: kullanıcıya özel (users.balance_alert_threshold) → global (env) → kapalı.
// Env:
//   BALANCE_ALERT_THRESHOLD — global eşik (varsayılan 0 = kapalı)
//   BALANCE_ALERT_COOLDOWN_SEC — aynı kullanıcıya tekrar alarm aralığı (varsayılan 3600)

const { prepareGet, prepareExecute } = require('../models/db');
const log = require('./logger');

const EVENT_BALANCE_LOW = 'balance.low';

const GLOBAL_THRESHOLD = (() => {
  const v = parseFloat(process.env.BALANCE_ALERT_THRESHOLD);
  return Number.isFinite(v) && v > 0 ? v : 0;
})();

const COOLDOWN_SEC = (() => {
  const v = parseInt(process.env.BALANCE_ALERT_COOLDOWN_SEC, 10);
  return Number.isFinite(v) && v > 0 ? v : 3600;
})();

// Kullanıcıya uygulanan eşiği döndürür (kişiye özel > global > 0=kapalı)
function getThreshold(userId) {
  if (userId) {
    const u = prepareGet('SELECT balance_alert_threshold FROM users WHERE id = ?', [userId]);
    if (u && u.balance_alert_threshold !== null && u.balance_alert_threshold !== undefined) {
      const v = Number(u.balance_alert_threshold);
      if (Number.isFinite(v) && v > 0) return v;
    }
  }
  return GLOBAL_THRESHOLD;
}

// Cooldown: son alarmdan beri COOLDOWN_SEC geçmediyse tekrar alarm gönderme.
// settings tablosunda 'balance_alert_last_<userId>' anahtarı ile izlenir.
function shouldAlert(userId) {
  const key = `balance_alert_last_${userId}`;
  const row = prepareGet('SELECT value FROM settings WHERE key = ?', [key]);
  if (!row) return true;
  const last = parseInt(row.value, 10);
  if (!Number.isFinite(last)) return true;
  return (Date.now() - last) > COOLDOWN_SEC * 1000;
}

function markAlerted(userId) {
  const key = `balance_alert_last_${userId}`;
  prepareExecute('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, String(Date.now())]);
}

// Kredi düştükten sonra çağrılır. Eşik aşılmışsa ve cooldown geçmişse event yayınlar.
// emit fonksiyonu geç bağlanır (döngüsel bağımlılığı kırmak için).
function checkBalanceAlert(userId) {
  const threshold = getThreshold(userId);
  if (threshold <= 0) return;

  const user = prepareGet('SELECT id, username, balance FROM users WHERE id = ?', [userId]);
  if (!user) return;
  if (user.balance > threshold) return;
  if (!shouldAlert(userId)) return;

  markAlerted(userId);

  // Geç bağlama: webhooks.js ← alerts.js döngüsünü kırar
  const { emit } = require('./webhooks');
  emit(userId, EVENT_BALANCE_LOW, {
    userId: user.id,
    username: user.username,
    balance: user.balance,
    threshold,
    at: new Date().toISOString(),
  });

  log.warn('Bakiye düşük alarmı', { userId, balance: user.balance, threshold });
}

module.exports = { checkBalanceAlert, EVENT_BALANCE_LOW, getThreshold, GLOBAL_THRESHOLD };
