// GSM 03.38 temel karakter kümesi (7-bit). Bu kümenin dışında bir karakter varsa
// mesaj UCS-2 (Unicode) olarak kodlanır ve segment başına düşen karakter azalır.
const GSM7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
// Bu karakterler GSM7'de 2 birim (escape + karakter) yer kaplar
const GSM7_EXTENDED = '^{}\\[~]|€';

function isGsm7(text) {
  for (const ch of text) {
    if (GSM7_BASIC.indexOf(ch) === -1 && GSM7_EXTENDED.indexOf(ch) === -1) {
      return false;
    }
  }
  return true;
}

// Mesajın kodlamasını, segment (SMS parçası) sayısını ve karakter uzunluğunu döndürür.
// Türkçe karakterler (ı, ş, ğ, İ vb.) GSM7'de olmadığından mesajı UCS-2'ye düşürür.
function smsMeta(text) {
  const message = text || '';
  const gsm = isGsm7(message);

  let length;
  if (gsm) {
    length = 0;
    for (const ch of message) {
      length += GSM7_EXTENDED.indexOf(ch) !== -1 ? 2 : 1;
    }
  } else {
    length = [...message].length; // kod noktası sayısı
  }

  const single = gsm ? 160 : 70;
  const multi = gsm ? 153 : 67;
  const segments = length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi);

  return { encoding: gsm ? 'GSM7' : 'UCS2', length, segments };
}

module.exports = { smsMeta };
