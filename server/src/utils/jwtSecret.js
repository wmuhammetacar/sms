// JWT imzalama anahtarını döndürür. Production'da tanımlı değilse süreci durdurur
// (güvensiz fallback'i production'a taşırmaz). Dev'de uyarılarak bilinen bir
// varsayılan kullanılır; index.js ayrıca console uyarısı yazar.
function getJwtSecret() {
  if (process.env.JWT_SECRET) return process.env.JWT_SECRET;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('JWT_SECRET tanımlı değil. Production ortamında JWT_SECRET zorunludur.');
  }
  return 'default_secret';
}

module.exports = { getJwtSecret };