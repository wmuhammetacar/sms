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
      case 'vonage': fn = () => sendWithVonage(phone, message, senderId); break;
      case 'plivo': fn = () => sendWithPlivo(phone, message, senderId); break;
      case 'msg91': fn = () => sendWithMSG91(phone, message, senderId); break;
      case 'infobip': fn = () => sendWithInfobip(phone, message, senderId); break;
      case 'httpapi': fn = () => sendWithHttpApi(phone, message, senderId); break;
      case 'mock': fn = () => sendWithMock(phone, message, senderId); break;
      case 'textbelt':
      default: fn = () => sendWithTextBelt(phone, message, senderId); break;
    }
    try {
      result = await fn();
    } catch (err) {
      result = { success: false, message: `Sağlayıcı hatası: ${err.message}`, permanent: false };
    }

    if (result.success) {
      return { provider, ...result };
    }
    lastResult = { provider, ...result };
    if (result.permanent) {
      return lastResult;
    }
  }

  return lastResult || { provider: 'textbelt', success: false, message: 'Gönderim sağlayıcısı tanımsız', permanent: false };
}

// ─── Sağlayıcı çekirdekleri ───
// Hem global env tabanlı fonksiyonlar (sendWith*) hem de SIM bank'ın kart başına
// yapılandırması (sendWithProvider) aynı çekirdekleri kullanır.
// cfg: { api_key, api_secret, from_number, api_url, extra }

async function sendTwilioCore(cfg, phone, message, senderId) {
  const accountSid = cfg.api_key;
  const authToken = cfg.api_secret;
  const fromNumber = cfg.from_number;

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

async function sendVonageCore(cfg, phone, message, senderId) {
  const { api_key, api_secret, from_number } = cfg;
  if (!api_key || !api_secret || !from_number) return { success: false, message: 'Vonage konfigürasyonu eksik', permanent: true };
  try {
    const cleanedPhone = phone.replace(/[^0-9]/g, '');
    const response = await fetch('https://rest.nexmo.com/sms/json', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key, api_secret,
        to: cleanedPhone,
        from: from_number,
        text: `${senderId ? `[${senderId}] ` : ''}${message}`,
      }),
    });
    const data = await response.json();
    const ok = data.messages && data.messages[0] && data.messages[0].status === '0';
    return { success: ok, message: ok ? 'Vonage SMS gönderildi' : (data.messages?.[0]?.['error-text'] || 'Vonage hatası'), providerResponse: data, permanent: !ok };
  } catch (e) { return { success: false, message: 'Vonage bağlantı hatası: ' + e.message, permanent: false }; }
}

async function sendPlivoCore(cfg, phone, message, senderId) {
  const { api_key, api_secret, from_number } = cfg;
  if (!api_key || !api_secret || !from_number) return { success: false, message: 'Plivo konfigürasyonu eksik', permanent: true };
  try {
    const cleanedPhone = phone.replace(/[^0-9]/g, '');
    const auth = Buffer.from(`${api_key}:${api_secret}`).toString('base64');
    const response = await fetch('https://api.plivo.com/v1/Account/' + api_key + '/Message/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Basic ${auth}` },
      body: JSON.stringify({
        src: from_number,
        dst: cleanedPhone,
        text: `${senderId ? `[${senderId}] ` : ''}${message}`,
      }),
    });
    const data = await response.json();
    const ok = response.ok && data.message_uuid && data.message_uuid.length > 0;
    return { success: ok, message: ok ? 'Plivo SMS gönderildi' : (data.error || 'Plivo hatası'), providerResponse: data, permanent: !ok && response.status >= 400 && response.status < 500 };
  } catch (e) { return { success: false, message: 'Plivo bağlantı hatası: ' + e.message, permanent: false }; }
}

async function sendMSG91Core(cfg, phone, message, senderId) {
  const { api_key, from_number, extra } = cfg;
  if (!api_key) return { success: false, message: 'MSG91 API key eksik', permanent: true };
  try {
    const cleanedPhone = phone.replace(/[^0-9]/g, '');
    const response = await fetch('https://api.msg91.com/api/v5/flow', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'authkey': api_key },
      body: JSON.stringify({
        flow_id: extra?.flow_id || '',
        sender: from_number || senderId || 'SMS',
        mobiles: cleanedPhone,
        var1: message,
      }),
    });
    const data = await response.json();
    const ok = data.type === 'success';
    return { success: ok, message: ok ? 'MSG91 SMS gönderildi' : (data.message || 'MSG91 hatası'), providerResponse: data, permanent: !ok };
  } catch (e) { return { success: false, message: 'MSG91 bağlantı hatası: ' + e.message, permanent: false }; }
}

async function sendInfobipCore(cfg, phone, message, senderId) {
  const { api_key, api_url, from_number } = cfg;
  if (!api_key || !api_url) return { success: false, message: 'Infobip konfigürasyonu eksik', permanent: true };
  try {
    const cleanedPhone = phone.replace(/[^0-9+]/g, '');
    const baseUrl = api_url.replace(/\/$/, '');
    const response = await fetch(`${baseUrl}/sms/2/text/advanced`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `App ${api_key}` },
      body: JSON.stringify({
        from: from_number || senderId || 'InfoSMS',
        destinations: [{ to: cleanedPhone }],
        text: message,
      }),
    });
    const data = await response.json();
    const ok = response.ok;
    return { success: ok, message: ok ? 'Infobip SMS gönderildi' : (data.requestError?.text || 'Infobip hatası'), providerResponse: data, permanent: !ok && response.status >= 400 && response.status < 500 };
  } catch (e) { return { success: false, message: 'Infobip bağlantı hatası: ' + e.message, permanent: false }; }
}

async function sendHttpApiCore(cfg, phone, message, senderId) {
  const { api_url, extra } = cfg;
  if (!api_url) return { success: false, message: 'HTTP API URL eksik', permanent: true };
  try {
    const cleanedPhone = phone.replace(/[^0-9+]/g, '');
    const url = api_url.replace('{phone}', cleanedPhone).replace('{message}', encodeURIComponent(message)).replace('{sender}', encodeURIComponent(senderId || ''));
    const method = (extra?.method || 'GET').toUpperCase();
    const fetchOpts = { method };
    if (method === 'POST') {
      const body = extra?.body || {};
      const bodyStr = JSON.stringify(body).replaceAll('{phone}', cleanedPhone).replaceAll('{message}', message).replaceAll('{sender}', senderId || '');
      fetchOpts.headers = { 'Content-Type': 'application/json', ...(extra?.headers || {}) };
      fetchOpts.body = bodyStr;
    } else {
      fetchOpts.headers = extra?.headers || {};
    }
    const response = await fetch(url, fetchOpts);
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch (e) { data = { raw: text }; }
    const ok = response.ok;
    return { success: ok, message: ok ? 'HTTP API SMS gönderildi' : `HTTP ${response.status}`, providerResponse: data, permanent: !ok && response.status >= 400 && response.status < 500 };
  } catch (e) { return { success: false, message: 'HTTP API bağlantı hatası: ' + e.message, permanent: false }; }
}

// ─── SIM bank iletimi: belirli bir SIM/kart hesabıyla gönderim ───
// SIM bank rotasyonunda her SIM farklı bir hesap/sağlayıcı ile ilişkilendirilebilir.
async function sendWithProvider(phone, message, senderId, providerConfig) {
  const { provider } = providerConfig;
  switch (provider) {
    case 'twilio': return sendTwilioCore(providerConfig, phone, message, senderId);
    case 'vonage': return sendVonageCore(providerConfig, phone, message, senderId);
    case 'plivo': return sendPlivoCore(providerConfig, phone, message, senderId);
    case 'msg91': return sendMSG91Core(providerConfig, phone, message, senderId);
    case 'infobip': return sendInfobipCore(providerConfig, phone, message, senderId);
    case 'httpapi': return sendHttpApiCore(providerConfig, phone, message, senderId);
    default:
      return { success: false, message: `Bilinmeyen sağlayıcı: ${provider}`, permanent: true };
  }
}

// ─── Global env tabanlı sağlayıcılar ───

function parseJsonEnv(name) {
  const raw = process.env[name];
  if (!raw) return undefined;
  try { return JSON.parse(raw); } catch (e) { return undefined; }
}

async function sendWithTwilio(phone, message, senderId) {
  return sendTwilioCore({
    api_key: process.env.TWILIO_ACCOUNT_SID,
    api_secret: process.env.TWILIO_AUTH_TOKEN,
    from_number: process.env.TWILIO_FROM_NUMBER,
  }, phone, message, senderId);
}

async function sendWithVonage(phone, message, senderId) {
  return sendVonageCore({
    api_key: process.env.VONAGE_API_KEY,
    api_secret: process.env.VONAGE_API_SECRET,
    from_number: process.env.VONAGE_FROM_NUMBER,
  }, phone, message, senderId);
}

async function sendWithPlivo(phone, message, senderId) {
  return sendPlivoCore({
    api_key: process.env.PLIVO_AUTH_ID,
    api_secret: process.env.PLIVO_AUTH_TOKEN,
    from_number: process.env.PLIVO_FROM_NUMBER,
  }, phone, message, senderId);
}

async function sendWithMSG91(phone, message, senderId) {
  return sendMSG91Core({
    api_key: process.env.MSG91_AUTH_KEY,
    extra: { flow_id: process.env.MSG91_FLOW_ID },
  }, phone, message, senderId);
}

async function sendWithInfobip(phone, message, senderId) {
  return sendInfobipCore({
    api_key: process.env.INFOBIP_API_KEY,
    api_url: process.env.INFOBIP_API_URL,
    from_number: process.env.INFOBIP_FROM_NUMBER,
  }, phone, message, senderId);
}

async function sendWithHttpApi(phone, message, senderId) {
  const headers = parseJsonEnv('HTTP_API_HEADERS') || {};
  if (process.env.HTTP_API_KEY && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${process.env.HTTP_API_KEY}`;
  }
  return sendHttpApiCore({
    api_url: process.env.HTTP_API_URL,
    extra: {
      method: process.env.HTTP_API_METHOD || 'GET',
      headers,
      body: parseJsonEnv('HTTP_API_BODY'),
    },
  }, phone, message, senderId);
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
      permanent: false,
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

module.exports = {
  sendSMS,
  sendWithProvider,
  isInvalidNumberError,
  validateNumbers,
  sendWithTwilio,
  sendWithNetgsm,
  sendWithTextBelt,
  sendWithMock,
  sendWithVonage,
  sendWithPlivo,
  sendWithMSG91,
  sendWithInfobip,
  sendWithHttpApi,
};