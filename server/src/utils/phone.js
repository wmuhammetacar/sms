// Türkiye cep numaralarını tek biçime indirger: 90 ülke kodu + 10 hane (905XXXXXXXXX).
// Eşleştirme ve tekilleştirme için kullanılır. Tanımadığı biçimi olabildiğince korur.
function normalizePhone(raw) {
  if (!raw) return '';
  let d = String(raw).replace(/[^0-9]/g, '');
  if (d.startsWith('90') && d.length === 12) return d;        // 905XXXXXXXXX
  if (d.startsWith('0') && d.length === 11) return '90' + d.slice(1); // 05XXXXXXXXX
  if (d.length === 10 && d.startsWith('5')) return '90' + d;   // 5XXXXXXXXX
  return d;
}

// Mesaj içindeki {ad}, {isim}, {fullname} gibi yer tutucuları kişiye göre doldurur.
// extraVars: webhook/otomasyon payload'ından gelen ek değişkenler (ör. {bonus_kod}, {bakiye}).
// Tek geçişte tüm {anahtar} kalıpları çözülür; bilinmeyen anahtarlar olduğu gibi bırakılır.
function personalize(message, contact = {}, extraVars = {}) {
  if (!message) return '';
  const name = contact.fullname || contact.name || '';
  const firstName = name.trim().split(/\s+/)[0] || '';
  const builtIn = {
    ad: firstName,
    isim: firstName,
    adsoyad: name,
    fullname: name,
    isimsoyisim: name,
    telefon: contact.phone || '',
  };
  // Ek değişkenleri küçük harfe normalize et (case-insensitive eşleşme)
  const extras = {};
  if (extraVars && typeof extraVars === 'object') {
    for (const [k, v] of Object.entries(extraVars)) {
      if (v !== null && v !== undefined && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) {
        extras[k.toLowerCase()] = String(v);
      }
    }
  }
  return message.replace(/\{(\w+)\}/g, (match, key) => {
    const k = key.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(builtIn, k)) return builtIn[k];
    if (Object.prototype.hasOwnProperty.call(extras, k)) return extras[k];
    return match;
  });
}

module.exports = { normalizePhone, personalize };
