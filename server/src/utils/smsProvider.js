const fetch = require('node-fetch');
const twilio = require('twilio');

async function sendSMS(phone, message, senderId) {
  const provider = process.env.SMS_PROVIDER || 'textbelt';

  switch (provider) {
    case 'textbelt':
      return sendWithTextBelt(phone, message, senderId);
    case 'twilio':
      return sendWithTwilio(phone, message, senderId);
    case 'netgsm':
      return sendWithNetgsm(phone, message, senderId);
    case 'mock':
      return sendWithMock(phone, message, senderId);
    default:
      return sendWithTextBelt(phone, message, senderId);
  }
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
      return {
        success: false,
        message: data.error || 'Bilinmeyen hata',
        providerResponse: data
      };
    }
  } catch (error) {
    return {
      success: false,
      message: `Bağlantı hatası: ${error.message}`
    };
  }
}

async function sendWithTwilio(phone, message, senderId) {
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_FROM_NUMBER;

  if (!accountSid || !authToken || !fromNumber) {
    return {
      success: false,
      message: 'Twilio konfigürasyonu eksik',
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

async function sendWithNetgsm(phone, message, senderId) {
  const username = process.env.NETGSM_USERNAME;
  const password = process.env.NETGSM_PASSWORD;
  const header = process.env.NETGSM_HEADER || senderId || 'SMS Panel';

  if (!username || !password) {
    return {
      success: false,
      message: 'Netgsm konfigürasyonu eksik',
    };
  }

  const cleanedPhone = phone.replace(/[^0-9]/g, '');
  const gsm = cleanedPhone.length === 10 ? cleanedPhone : cleanedPhone.replace(/^0/, '').replace(/^90/, '').replace(/^9/, '');

  const url = 'https://api.netgsm.com.tr/sms/send/get' +
    '?usercode=' + encodeURIComponent(username) +
    '&password=' + encodeURIComponent(password) +
    '&gsmno=' + encodeURIComponent(gsm) +
    '&message=' + encodeURIComponent(message) +
    '&msgheader=' + encodeURIComponent(header) +
    '&dil=TR';

  try {
    const response = await fetch(url);
    const text = await response.text();

    if (text.startsWith('00') || text.startsWith('01') || text.startsWith('02')) {
      return {
        success: true,
        message: 'SMS Netgsm üzerinden gönderildi',
        providerResponse: { code: text.trim() },
      };
    } else {
      return {
        success: false,
        message: 'Netgsm hata kodu: ' + text.trim(),
        providerResponse: { code: text.trim() },
      };
    }
  } catch (error) {
    return {
      success: false,
      message: 'Netgsm bağlantı hatası: ' + error.message,
    };
  }
}

module.exports = { sendSMS };