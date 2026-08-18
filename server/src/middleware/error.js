// Async route handler'lardaki hataları yakalayıp Express hata zincirine iletir.
// (Express 4, async fonksiyonlardaki reject'leri otomatik yakalamaz.)
function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

// Bilinen (kullanıcıya gösterilebilir) hatalar için: throw new ApiError(400, 'mesaj')
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function notFound(req, res) {
  res.status(404).json({ error: 'Kaynak bulunamadı' });
}

// Merkezi hata yakalayıcı: stack trace'i sızdırmadan tutarlı JSON döner.
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  const status = err.status || 500;
  const message = err.status ? err.message : 'Sunucu hatası, lütfen daha sonra tekrar deneyin.';

  if (status >= 500) {
    console.error(`[HATA] ${req.method} ${req.originalUrl}:`, err.message);
  }

  res.status(status).json({ error: message });
}

module.exports = { asyncHandler, ApiError, notFound, errorHandler };
