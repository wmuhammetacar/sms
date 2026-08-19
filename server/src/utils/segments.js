// Dinamik segment (kural tabanlı hedef) çözümleyici.
// Statik grupların aksine kişi listesi "kural" ile tarif edilir ve gönderim anında
// contacts tablosundan çözülür. Desteklenen kurallar:
//   group:      group_name eşleşmesi
//   search:     telefon/ad-soyad içinde geçen metin (ILIKE)
//   phone_prefix: telefonun başlangıç haneleri (ör. 90533 → 0533 lü müşteriler)
//   created_from / created_to: kayıt tarihi aralığı (YYYY-MM-DD)
//   has_name:   ad-soyad dolu olanlar (1) / boş olanlar (0)
//   limit:      dönen kişi üst sınırı (güvenlik; 0 = sınırsız)
const { prepareAll, prepareGet } = require('../models/db');
const { MAX_GROUP_RECIPIENTS } = require('./campaign');

// Kural nesnesini SQL WHERE + params'e çevirir. userId her zaman eklenir (izolasyon).
function buildWhere(rules = {}) {
  const where = ['user_id = ?'];
  const params = [rules.userId || 0];

  if (rules.group) { where.push('group_name = ?'); params.push(String(rules.group)); }
  if (rules.search) {
    where.push('(phone LIKE ? OR fullname LIKE ?)');
    const like = `%${String(rules.search).trim()}%`;
    params.push(like, like);
  }
  if (rules.phone_prefix) {
    where.push('phone LIKE ?');
    params.push(`${String(rules.phone_prefix).replace(/\D/g, '')}%`);
  }
  if (rules.created_from) {
    where.push("date(created_at) >= date(?)");
    params.push(String(rules.created_from).slice(0, 10));
  }
  if (rules.created_to) {
    where.push("date(created_at) <= date(?)");
    params.push(String(rules.created_to).slice(0, 10));
  }
  if (rules.has_name !== undefined && Number(rules.has_name) === 1) {
    where.push("fullname IS NOT NULL AND fullname <> ''");
  } else if (rules.has_name !== undefined && Number(rules.has_name) === 0) {
    where.push("(fullname IS NULL OR fullname = '')");
  }
  return { where, params };
}

// Kuralları doğrular; sorun yoksa null döner.
function validateRules(rules = {}) {
  const known = new Set(['group', 'search', 'phone_prefix', 'created_from', 'created_to', 'has_name', 'limit', 'userId']);
  for (const k of Object.keys(rules)) {
    if (!known.has(k) && rules[k] !== undefined) return `Bilinmeyen segment kuralı: ${k}`;
  }
  const limit = Number(rules.limit);
  if (rules.limit !== undefined && (!Number.isFinite(limit) || limit < 0)) {
    return 'limit pozitif bir sayı olmalı';
  }
  return null;
}

// Kurala uyan kişileri telefon+ad olarak döndürür. limit verilmezse MAX_GROUP_RECIPIENTS+1
// üst sınırıyla çekilir (çağıran sınır aşımını 400 ile bildirir).
function resolveSegment(userId, rules = {}, maxRows = MAX_GROUP_RECIPIENTS) {
  const { where, params } = buildWhere({ ...rules, userId });
  const limit = Number.isFinite(Number(rules.limit)) && Number(rules.limit) > 0
    ? Math.min(Number(rules.limit), maxRows)
    : maxRows;
  // Beklenmeyen devasa listeleri önlemek için +1: çağıran aşımı algılayıp 400 döner.
  const rows = prepareAll(
    `SELECT phone, fullname FROM contacts WHERE ${where.join(' AND ')} ORDER BY id ASC LIMIT ?`,
    [...params, limit + 1]
  );
  return rows.map((r) => ({ phone: r.phone, fullname: r.fullname || '' }));
}

// Sorgulanabilir şekilde segment büyüklüğünü döndürür (önizleme ekranı için).
function countSegment(userId, rules = {}) {
  const { where, params } = buildWhere({ ...rules, userId });
  return prepareGet(`SELECT COUNT(*) AS c FROM contacts WHERE ${where.join(' AND ')}`, params)?.c || 0;
}

module.exports = { buildWhere, validateRules, resolveSegment, countSegment };