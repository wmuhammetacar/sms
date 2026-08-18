// Gönderim güvenilirliği testleri: retry (backoff) ve throttle davranışı.
// Modül yüklenmeden önce ayarları belirle (env, yükleme anında okunuyor).
process.env.SMS_MAX_RETRIES = '2';
process.env.SMS_RETRY_BASE_MS = '1';   // testleri hızlı tut
process.env.SMS_RATE_PER_SEC = '0';    // throttle kapalı (ayrı test eder)

const test = require('node:test');
const assert = require('node:assert');
const { sendWithRetry, maskProviderResponse } = require('../src/utils/sender');

test('ilk denemede başarılı -> attempts=1, tek çağrı', async () => {
  let calls = 0;
  const sendFn = async () => { calls++; return { success: true, provider: 'mock' }; };
  const res = await sendWithRetry('905550000001', 'merhaba', 'X', sendFn);
  assert.equal(res.success, true);
  assert.equal(res.attempts, 1);
  assert.equal(calls, 1);
});

test('iki kez başarısız sonra başarılı -> attempts=3', async () => {
  let calls = 0;
  const sendFn = async () => {
    calls++;
    if (calls < 3) return { success: false, message: 'gecici hata', provider: 'mock' };
    return { success: true, provider: 'mock' };
  };
  const res = await sendWithRetry('905550000002', 'merhaba', 'X', sendFn);
  assert.equal(res.success, true);
  assert.equal(res.attempts, 3);
  assert.equal(calls, 3);
});

test('sürekli başarısız -> MAX_RETRIES+1 deneme, success=false', async () => {
  let calls = 0;
  const sendFn = async () => { calls++; return { success: false, message: 'kalici hata', provider: 'mock' }; };
  const res = await sendWithRetry('905550000003', 'merhaba', 'X', sendFn);
  assert.equal(res.success, false);
  assert.equal(res.attempts, 3);   // 1 ilk + 2 retry
  assert.equal(calls, 3);
  assert.equal(res.message, 'kalici hata');
});

test('sendFn exception fırlatırsa yakalanır ve retry edilir', async () => {
  let calls = 0;
  const sendFn = async () => {
    calls++;
    if (calls === 1) throw new Error('ağ hatası');
    return { success: true, provider: 'mock' };
  };
  const res = await sendWithRetry('905550000004', 'merhaba', 'X', sendFn);
  assert.equal(res.success, true);
  assert.equal(res.attempts, 2);
  assert.equal(calls, 2);
});

test('kalıcı hata (permanent): tek denemede durur, retry edilmez', async () => {
  let calls = 0;
  const sendFn = async () => {
    calls++;
    return { success: false, message: 'invalid number', provider: 'textbelt', permanent: true };
  };
  const res = await sendWithRetry('905550000005', 'merhaba', 'X', sendFn);
  assert.equal(res.success, false);
  assert.equal(res.attempts, 1);
  assert.equal(calls, 1);
});

test('maskProviderResponse hassas alanları maskeler, izleme alanlarını korur', () => {
  const masked = maskProviderResponse({
    sid: 'SM123',
    textId: 999,
    authToken: 'gizli',
    account_sid: 'AC456',
    apiKey: 'k',
    nested: { password: 'p', quotaRemaining: 5 },
  });
  assert.equal(masked.sid, 'SM123');            // korunur
  assert.equal(masked.textId, 999);             // korunur
  assert.equal(masked.authToken, '***');        // maskeli
  assert.equal(masked.account_sid, '***');      // maskeli
  assert.equal(masked.apiKey, '***');           // maskeli
  assert.equal(masked.nested.password, '***');  // iç içe maskeli
  assert.equal(masked.nested.quotaRemaining, 5); // iç içe korunur
});
