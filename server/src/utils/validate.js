const { ApiError } = require('../middleware/error');

// Gövde alanları için basit, açıklayıcı doğrulama yardımcıları.
// Hata durumunda ApiError fırlatır; merkezi errorHandler tarafından 400 olarak döner.

function requireFields(body, fields) {
  for (const f of fields) {
    const v = body[f];
    if (v === undefined || v === null || (typeof v === 'string' && v.trim() === '')) {
      throw new ApiError(400, `Zorunlu alan eksik: ${f}`);
    }
  }
}

function requireString(value, name, { min = 1, max = 1000 } = {}) {
  if (typeof value !== 'string') throw new ApiError(400, `${name} metin olmalı`);
  const v = value.trim();
  if (v.length < min) throw new ApiError(400, `${name} en az ${min} karakter olmalı`);
  if (v.length > max) throw new ApiError(400, `${name} en fazla ${max} karakter olabilir`);
  return v;
}

function requirePositiveNumber(value, name) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new ApiError(400, `${name} pozitif bir sayı olmalı`);
  return n;
}

// E-posta: zorunlu değil; verilirse metin doğrulaması + biçim kontrolü
function requireEmail(value, name = 'E-posta') {
  const v = requireString(value, name, { max: 150 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) {
    throw new ApiError(400, `${name} geçerli bir e-posta adresi olmalı`);
  }
  return v;
}

// Sayfalama parametrelerini güvenli aralığa sıkıştırır (aşırı büyük limit DoS'unu önler).
function parsePagination(query, { defaultLimit = 20, maxLimit = 100 } = {}) {
  let page = parseInt(query.page, 10);
  let limit = parseInt(query.limit, 10);
  if (!Number.isFinite(page) || page < 1) page = 1;
  if (!Number.isFinite(limit) || limit < 1) limit = defaultLimit;
  if (limit > maxLimit) limit = maxLimit;
  return { page, limit, offset: (page - 1) * limit };
}

module.exports = { requireFields, requireString, requirePositiveNumber, requireEmail, parsePagination };
