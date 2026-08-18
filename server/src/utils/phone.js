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
function personalize(message, contact = {}) {
  if (!message) return '';
  const name = contact.fullname || contact.name || '';
  const firstName = name.trim().split(/\s+/)[0] || '';
  const values = {
    ad: firstName,
    isim: firstName,
    adsoyad: name,
    fullname: name,
    isimsoyisim: name,
    telefon: contact.phone || '',
  };
  return message.replace(/\{(\w+)\}/g, (match, key) => {
    const k = key.toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, k) ? values[k] : match;
  });
}

module.exports = { normalizePhone, personalize };
