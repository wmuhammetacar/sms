const fetch = require('node-fetch');
const twilio = require('twilio');

// Çoklu sağlayıcı yönlendirmesi (failover): SMS_PROVIDER_ORDER virgülle ayrılmış öncelik
// sırasıdır (ör. "netgsm,textbelt"). Önceki sağlayıcı "geçici" hatayla düşerse (ağ/hız/HTTP
// 5xx) sıradaki sağlayıcıya düşülür. "Kalıcı" hatalar (geçersiz numara, bloke gönderici) diğer
// sağlayıcıda da düzelmeyeceği için failover denenmez. Başarısız son denemedeki sonuç döner.
const PROVIDER_ORDER = () =>
  (process.env.SMS_PROVIDER_ORDER || process.env.SMS_PROVIDER || 'textbelt')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

async function sendSMS(phone, message, senderId) {
  const order = PROVIDER_ORDER();

  let lastResult = null;
  for (const provider of order) {
    let result;
    let fn;
    switch (provider) {
      case 'twilio': fn = () => sendWithTwilio(phone, message, senderId); break;
      case 'netgsm': fn = () => sendWithNetgsm(phone, message, senderId); break;
      case 'mock': fn = () => sendWithMock(phone, message, senderId); break;
      case 'textbelt':
      default: fn = () => sendWithTextBelt(phone, message, senderId); break;
    }
    try {
      result = await fn();
    } catch (err) {
      // Sağlayıcının kendisi throw ettiyse (nadir) geçici hata say — sıradakine geç.
      result = { success: false, message: `Sağlayıcı hatası: ${err.message}`, permanent: false };
    }

    if (result.success) {
      return { provider, ...result };
    }
    lastResult = { provider, ...result };
    // Kalıcı hata (geçersiz numara, bloke gönderici vb.): başka sağlayıcıda da düzelmez,
    // failover mantığına girmek anlamsız. Sonucu hemen döndür.
    if (result.permanent) {
      return lastResult;
    }
    // Geçici hata: sıradaki sağlayıcıyı dene.
  }

  // Tüm sıra geçici hatayla tamamlanırsa son sonucu raporla.
  return lastResult || { provider: 'textbelt', success: false, message: 'Gönderim sağlayıcısı tanımsız', permanent: false };
}

async function sendWithTextBelt(phone, message, senderId) {
  try {
    const apiKey = process.env.TEXTBELT_API_KEY || 'textbelt';
    const cleanedPhone = phone.replace(/[^0-9]/g, '');

    const response = await fetch('https://textbelt.com/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: cleanedPhone,
        message: `${senderId ? `[${senderId}] ` : ''}${message}`,
        key: apiKey,
      }),
    });

    const data = await response.json();

    if (data.success) {
      return {
        success: true,
        message: `SMS gönderildi. Text ID: ${data.textId}`,
        providerResponse: data
      };
    } else {
      // Geçersiz numara / bloke hesap gibi kalıcı hatalar tekrar denemekle düzelmez
      const permanent = PERMANENT_TEXTBELT.test(data.error || '');
      return {
        success: false,
        message: data.error || 'Bilinmeyen hata',
        providerResponse: data,
        permanent,
      };
    }
  } catch (error) {
    return {
      success: false,
      message: `Bağlantı hatası: ${error.message}`,
      permanent: false, // geçici ağ hatası — retry mantıklı
    };
  }
}

// Textbelt hata mesajlarında kalıcılığı belirleyen desenler
const PERMANENT_TEXTBELT = /invalid|suspended|no credit|unauthorized|blocked|not permitted|does not exist|rejected/i;

// Twilio hata kodları: tekrar denemeyle düzelmeyecek kalıcı hatalar
const TWILIO_PERMANENT_CODES = new Set([
  21211, // geçersiz 'To' numarası
  21610, // numara iletilemez durumda
  30034, // gönderici izni yok
  30035, // gönderici izni yok (bölgesel)
  30039, // numara engelli
  30089, // 'From' iznen verilmemiş
  61000, // From numarası yapılandırılmamış
]);

async function sendWithTwilio(phone, message, senderId) {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_FROM_NUMBER;

  if (!accountSid || !authToken || !fromNumber) {
    return {
      success: false,
      message: 'Twilio konfigürasyonu eksik',
      permanent: true,
    };
  }

  const client = twilio(accountSid, authToken);
  const cleanedPhone = phone.replace(/[^0-9+]/g, '');

  try {
    const msg = await client.messages.create({
      body: `${senderId ? `[${senderId}] ` : ''}${message}`,
      from: fromNumber,
      to: cleanedPhone,
    });
    return {
      success: true,
      message: `SMS gönderildi. SID: ${msg.sid}`,
      providerResponse: msg,
    };
  } catch (error) {
    return {
      success: false,
      message: error.message || 'Twilio gönderim hatası',
      providerResponse: { code: error.code || null },
      permanent: TWILIO_PERMANENT_CODES.has(error.code),
    };
  }
}

function sendWithMock(phone, message, senderId) {
  console.log(`[MOCK SMS] From: ${senderId || 'SMS Panel'} To: ${phone} – ${message}`);
  return {
    success: true,
    message: 'Mock SMS sent (no real delivery)',
    providerResponse: {},
  };
}

// Netgsm yanıt kodları: kalıcı (geçersiz numara/gönderici/duplicate) hatalar tekrar denenmez
const PERMANENT_NETGSM = /^(40|41|42|50|51|60|61|85|90)\b/;

// Geçersiz/ESKİ numara tespiti: sağlayıcı yanıtındaki kalıcı "numara yok" hataları.
// Bunlar "kişi numarasını değiştirmiş" senaryosunu temsil eder; numara otomatik olarak
// invalid_numbers listesine alınır (sonraki gönderimlerde atlanır).
// textbelt: "Invalid number", "does not exist" vb.
const INVALID_TEXTBELT = /invalid number|does not exist|no longer in service|not in service|unallocated|inactive/i;
// Netgsm 2 blok: 40/41/42/43/44 = numara hatalı/geçersiz/bağlantı yok/pasif/operatör yok
const INVALID_NETGSM = /^(40|41|42|43|44)\b/;
// Twilio: 21211 geçersiz 'To', 21614 numara kullanılamaz, 30004/30011 geçersiz numara biçimi
const INVALID_TWILIO = new Set([21211, 21614, 30004, 30011]);

// Sağlayıcıdan gelen sonucun "geçersiz/eskimiş numara" kategorisinde olup olmadığını söyler.
// result: sendSMS'ten dönen { success, message, providerResponse, permanent }.
function isInvalidNumberError(result = {}) {
  const provider = result.provider || 'textbelt';
  const msg = result.message || '';
  const response = result.providerResponse || {};

  switch (provider) {
    case 'netgsm': {
      const code = String(response.code || '').trim();
      return INVALID_NETGSM.test(code);
    }
    case 'twilio': {
      return INVALID_TWILIO.has(Number(response.code));
    }
    case 'textbelt':
    default: {
      return INVALID_TEXTBELT.test(msg);
    }
  }
}

async function sendWithNetgsm(phone, message, senderId) {
  const username = process.env.NETGSM_USERNAME;
  const password = process.env.NETGSM_PASSWORD;
  const header = process.env.NETGSM_HEADER || senderId || 'SMS Panel';

  if (!username || !password) {
    return {
      success: false,
      message: 'Netgsm konfigürasyonu eksik',
      permanent: true,
    };
  }

  const cleanedPhone = phone.replace(/[^0-9]/g, '');
  const gsm = cleanedPhone.length === 10 ? cleanedPhone : cleanedPhone.replace(/^0/, '').replace(/^90/, '').replace(/^9/, '');

  // POST kullanır: uzun/Unicode mesajlarda GET sorgu uzunluğu sınırına takılmayız
  try {
    const body = new URLSearchParams();
    body.append('usercode', username);
    body.append('password', password);
    body.append('gsmno', gsm);
    body.append('message', message);
    body.append('msgheader', header);
    body.append('dil', 'TR');

    const response = await fetch('https://api.netgsm.com.tr/sms/send/post', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    const text = await response.text();

    if (text.startsWith('00') || text.startsWith('01') || text.startsWith('02')) {
      // Yanıt biçimi: "KOD BULKID" (ör. "00 12345678"); bulk ID DLR sorgusunda kullanılır.
      const parts = text.trim().split(/\s+/);
      const code = parts[0];
      const bulkId = parts.length > 1 ? parts.slice(1).join(' ').trim() : null;
      return {
        success: true,
        message: 'SMS Netgsm üzerinden gönderildi',
        providerResponse: { code, bulkId },
        providerMsgId: bulkId || null,
      };
    } else {
      const code = text.trim();
      return {
        success: false,
        message: 'Netgsm hata kodu: ' + code,
        providerResponse: { code },
        permanent: PERMANENT_NETGSM.test(code),
      };
    }
  } catch (error) {
    return {
      success: false,
      message: 'Netgsm bağlantı hatası: ' + error.message,
      permanent: false,
    };
  }
}

// Toplu numara doğrulama: sağlayıcıya sorar ve her numaranın geçerli olup olmadığını döndürür.
// Yalnızca desteklenen sağlayıcılar gerçek doğrulama yapar; diğerleri [] döner (çağıran "unsupported" der).
//   - mock: deterministik simülasyon (test/demo için), düzenli makul numaralar geçerlidir
//   - netgsm: gerçek doğrulama; NETGSM_USERNAME/PASSWORD zorunlu
async function validateNumbers(numbers, provider) {
  const results = [];

  if (provider === 'mock') {
    for (const phone of numbers) {
      const valid = /^905\d{9}$/.test(phone);
      results.push({ phone, valid, error: valid ? null : 'Geçersiz numara (mock doğrulama)' });
    }
    return results;
  }

  if (provider === 'netgsm') {
    const username = process.env.NETGSM_USERNAME;
    const password = process.env.NETGSM_PASSWORD;
    if (!username || !password) return [];
    for (const phone of numbers) {
      try {
        const body = new URLSearchParams();
        body.append('usercode', username);
        body.append('password', password);
        body.append('gsmno', phone.replace(/^0/, '').replace(/^90/, ''));
        const response = await fetch('https://api.netgsm.com.tr/sms/query', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
        const text = await response.text();
        const trimmed = text.trim();
        results.push({
          phone,
          valid: trimmed.startsWith('00'),
          error: trimmed.startsWith('00') ? null : `Netgsm doğrulama kodu: ${trimmed}`,
        });
      } catch (e) {
        results.push({ phone, valid: false, error: `Doğrulama hatası: ${e.message}` });
      }
    }
    return results;
  }

  // twilio / textbelt: bulk doğrulama desteği yok (ya da ücretli/ayrı) -> desteklenmiyor
  return [];
}

module.exports = { sendSMS, isInvalidNumberError, validateNumbers };