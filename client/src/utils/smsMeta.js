// Backend'deki server/src/utils/smsMeta.js ile aynı mantık — mesaj yazarken canlı
// segment/kredi göstermek için kullanılır.
const GSM7_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM7_EXTENDED = '^{}\\[~]|€';

function isGsm7(text) {
  for (const ch of text) {
    if (GSM7_BASIC.indexOf(ch) === -1 && GSM7_EXTENDED.indexOf(ch) === -1) return false;
  }
  return true;
}

export function smsMeta(text) {
  const message = text || '';
  const gsm = isGsm7(message);

  let length;
  if (gsm) {
    length = 0;
    for (const ch of message) length += GSM7_EXTENDED.indexOf(ch) !== -1 ? 2 : 1;
  } else {
    length = [...message].length;
  }

  const single = gsm ? 160 : 70;
  const multi = gsm ? 153 : 67;
  const segments = length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi);
  const remaining = length === 0 ? single : (segments === 1 ? single : segments * multi) - length;

  return { encoding: gsm ? 'GSM7' : 'UCS2', length, segments, remaining };
}
