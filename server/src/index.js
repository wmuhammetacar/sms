const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

// Dosya yükleme/import akışları için uploads dizinini başlatmada oluştur.
const fs = require('fs');
const uploadsDir = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

const { initDB, getDB } = require('./models/db');
const { startWorker, stopWorkerAndWait } = require('./utils/sender');
const { startAutomationTicker, stopAutomationTicker } = require('./utils/automation');
const { notFound, errorHandler } = require('./middleware/error');
const { metricsMiddleware, snapshot } = require('./utils/metrics');
const { startDLRPoller, stopDLRPoller } = require('./utils/dlr');
const log = require('./utils/logger');
const authRoutes = require('./routes/auth');
const smsRoutes = require('./routes/sms');
const userRoutes = require('./routes/users');
const deliveryRoutes = require('./routes/delivery');
const otpRoutes = require('./routes/otp');
const integrationsRoutes = require('./routes/integrations');
const consentRoutes = require('./routes/consent');
const reportsRoutes = require('./routes/reports');

const app = express();
const PORT = process.env.PORT || 5001;

if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    console.error('JWT_SECRET tanımlı değil. Production ortamında .env dosyasında JWT_SECRET zorunludur.');
    process.exit(1);
  }
  console.warn('UYARI: JWT_SECRET tanımlı değil, güvensiz varsayılan kullanılıyor. .env dosyasına JWT_SECRET ekleyin.');
}

// SMS sağlayıcı konfigürasyon doğrulaması: production'da yanlış yapılandırma sessizce
// "SMS gitmiyor" durumuna yol açmasın. mock => hiç gerçek gönderim yok; seçilen gerçek
// sağlayıcının kimlik bilgileri eksikse her gönderim başarısız olur. Bu durumları açıkça durdur.
(function validateSmsProviderConfig() {
  const order = (process.env.SMS_PROVIDER_ORDER || process.env.SMS_PROVIDER || 'textbelt')
    .split(',').map((s) => s.trim()).filter(Boolean);
  const isProd = process.env.NODE_ENV === 'production';
  const problems = [];

  if (order.length === 0) problems.push('SMS_PROVIDER tanımsız.');
  if (order.includes('mock')) {
    problems.push("SMS_PROVIDER='mock' — gerçek SMS GÖNDERİLMEZ (yalnız test). Gerçek gönderim için 'netgsm', 'twilio' veya 'textbelt' kullanın.");
  }
  if (order.includes('netgsm') && (!process.env.NETGSM_USERNAME || !process.env.NETGSM_PASSWORD)) {
    problems.push('SMS_PROVIDER netgsm seçili ama NETGSM_USERNAME/NETGSM_PASSWORD eksik — tüm gönderimler başarısız olur.');
  }
  if (order.includes('twilio') && (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN || !process.env.TWILIO_FROM_NUMBER)) {
    problems.push('SMS_PROVIDER twilio seçili ama TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN/TWILIO_FROM_NUMBER eksik — tüm gönderimler başarısız olur.');
  }
  if (order.includes('textbelt') && (!process.env.TEXTBELT_API_KEY || process.env.TEXTBELT_API_KEY === 'textbelt')) {
    problems.push("Textbelt varsayılan anahtar ('textbelt') günde yalnız 1 ücretsiz SMS gönderir — üretim için gerçek TEXTBELT_API_KEY gerekir.");
  }

  if (problems.length === 0) return;
  if (isProd) {
    console.error('SMS sağlayıcı yapılandırma hatası (production):\n - ' + problems.join('\n - '));
    process.exit(1);
  }
  console.warn('UYARI (SMS sağlayıcı yapılandırması):\n - ' + problems.join('\n - '));
})();

app.disable('x-powered-by');
app.set('trust proxy', 1); // ters proxy (nginx) arkasında doğru IP için rate-limit'e gerekir

// CORS: production'da CORS_ORIGIN ile beyaz listeye alınır; tanımsızsa tüm kaynaklara izin verilir.
const corsOrigins = (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors(corsOrigins.length ? { origin: corsOrigins } : {}));
app.use(helmet());

// Genel istek limiti (env ile artırılabilir: milyonluk gönderim için parçalı yükleme akışları)
app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.GENERAL_RATE_LIMIT_MAX || '300', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Çok fazla istek, lütfen daha sonra tekrar deneyin.' },
  // Health check / Docker healthcheck probları genel limitten muaftır (aşırı istek
  // koruması darboğazında monitoring isabet etmesin diye).
  skip: (req) => req.path === '/health',
}));

// Giriş ve kayıt için sıkı limit (brute-force koruması)
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  message: { error: 'Çok fazla giriş denemesi, lütfen 15 dakika sonra tekrar deneyin.' },
});

// Gönderim için ayrı limit: toplu/SMS yüklü istemciler genel limiti aşmasın,
// ayrıca tek hattın kısa sürede aşırı gönderimini engelle (spam kötüye kullanım).
const sendLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.SEND_RATE_LIMIT_MAX || '60', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Çok fazla gönderim isteği, lütfen 1 dakika sonra tekrar deneyin.' },
});

// OTP uçları için ayrı limit: bozuk/buggy istemcinin IP başına OTP fırtınasıyla hem
// sağlayıcıya hem bakiyeye yüklenmesini engeller (kota ayrıca anahtar düzeyinde işler).
const otpLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.OTP_RATE_LIMIT_MAX || '30', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Çok fazla OTP isteği, lütfen 1 dakika sonra tekrar deneyin.' },
});

// Webhook tetikleyicisi için limit: X-Hook-Secret doğru olsa bile kötü amaçlı/buggy çağrı
// kampanya + kredi rezervasyonu açabileceğinden IP per-context sınır uygulanır.
const hookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.HOOK_RATE_LIMIT_MAX || '30', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Çok fazla webhook tetiklemesi, lütfen 1 dakika sonra tekrar deneyin.' },
});

// Gövde limiti env ile açılabilir (toplu kişi/numara yüklemesi gibi büyük JSON akışları için)
// HMAC imzalı isteklerde deterministik imza için ham gövdeyi express.json'un verify
// callback'iyle yakalarız (gövdeyi ikinci kez okumaz; body-parser'ı bozmaz).
app.use(express.json({
  limit: process.env.BODY_LIMIT || '2mb',
  verify: (req, res, buf) => { req.rawBody = buf.toString('utf8'); },
}));
app.use(express.urlencoded({ extended: true })); // Twilio gibi form-encoded callback'ler için

app.use(metricsMiddleware); // F2-A: /api istek ölçümü (yanıt sonrası kaydeder)

app.use('/uploads', express.static(uploadsDir));

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth', authRoutes);
// Sağlayıcı teslim (delivery) raporları (Twilio status callback'i) — auth'suz, best-effort.
// /api/sms'in auth middleware'inden ÖNCE bağlanır, yoksa 401'e takılır.
app.use('/api/sms/delivery', deliveryRoutes);
// Bahis sitesi entegrasyon katmanı: OTP, rıza ve raporlama uçları /api/sms ALTINDA ama
// /api/sms'ten ÖNCE mount edilir. Aksi halde sms router'ının requireScope('send')'i bu
// alt yolları (yalnız otp/reports/consent yetkili anahtarlar için) yanlış engeller.
app.use('/api/sms/otp', otpLimiter);
app.use('/api/sms/otp', otpRoutes);
app.use('/api/sms/consent', consentRoutes);
app.use('/api/sms/reports', reportsRoutes);
app.use('/api/sms/send', sendLimiter);
app.use('/api/sms', smsRoutes);
app.use('/api/users', userRoutes);
app.use('/api/integrations/hooks', hookLimiter);
app.use('/api/integrations', integrationsRoutes);

app.get('/api/health', (req, res) => {
  // Gelişmiş sağlık kontrolü: DB bağlantısı, worker durumu, kuyruk derinliği
  let dbOk = false;
  let queueDepth = 0;
  try {
    const db = getDB();
    db.prepare('SELECT 1').get();
    dbOk = true;
    const q = db.prepare("SELECT COUNT(*) AS c FROM campaigns WHERE status IN ('queued', 'processing', 'scheduled')").get();
    queueDepth = q?.c || 0;
  } catch (e) { /* DB erişilemez */ }

  const status = dbOk ? 'ok' : 'degraded';
  res.status(dbOk ? 200 : 503).json({
    status,
    time: new Date().toISOString(),
    uptime: Math.round(process.uptime()),
    db: dbOk ? 'connected' : 'unreachable',
    queueDepth,
    memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
  });
});

// F2-A: operasyonel metrikler — yönetici kimliğiyle (JWT). Snapshot, metrik middleware'i
// /api istekleri için kaydettiği verileri döndürür.
const { authMiddleware, adminMiddleware } = require('./middleware/auth');
app.get('/api/metrics', authMiddleware, adminMiddleware, (req, res) => {
  res.json(snapshot());
});

if (process.env.NODE_ENV === 'production') {
  const buildDir = path.join(__dirname, '..', '..', 'client', 'build');
  app.use(express.static(buildDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(buildDir, 'index.html'));
  });
}

// 404 ve merkezi hata yönetimi (tüm route'lardan sonra)
app.use(notFound);
app.use(errorHandler);

let server;
let maintenanceTimer = null;

// Bakım görevleri: eski idempotency anahtarlarını temizle, WAL dosyasını küçült.
// 6 saatte bir koşar; uzun süreli çalışan sunucularda -wal dosyasının sınırsız büyümesini önler.
function startMaintenance() {
  const run = () => {
    try {
      const db = getDB();
      db.prepare("DELETE FROM idempotency_keys WHERE created_at < datetime('now', '-7 days')").run();
      db.pragma('wal_checkpoint(TRUNCATE)');
    } catch (e) {
      console.error('[bakım] hata:', e.message);
    }
  };
  run();
  maintenanceTimer = setInterval(run, 6 * 60 * 60 * 1000);
  maintenanceTimer.unref();
}

function stopMaintenance() {
  if (maintenanceTimer) {
    clearInterval(maintenanceTimer);
    maintenanceTimer = null;
  }
}

initDB().then(() => {
  server = app.listen(PORT, () => {
    console.log(`SMS Panel sunucusu http://localhost:${PORT} adresinde çalışıyor`);
  });
  // Arka plan gönderim işçisini başlat (yeniden başlatmada yarım kalan kampanyaları devam ettirir)
  startWorker();
  // Periyodik otomasyon zamanlayıcısını başlat
  startAutomationTicker();
  // Netgsm DLR (teslimat raporu) poller'ını başlat (NETGSM_DLR_ENABLED=true ise)
  startDLRPoller();
  // Periyodik bakımı başlat
  startMaintenance();
}).catch((err) => {
  console.error('Veritabanı başlatılamadı:', err);
  process.exit(1);
});

// Graceful shutdown: devam eden gönderimleri bitir, sunucuyu ve DB'yi düzgünce kapat
function shutdown(signal) {
  log.info(`${signal} alındı, kapatılıyor...`);
  stopMaintenance();
  stopAutomationTicker();
  stopDLRPoller();
  Promise.race([stopWorkerAndWait(), new Promise((r) => setTimeout(r, 10000))])
    .then(() => {
      if (server) {
        server.close(() => {
          try { getDB()?.close(); } catch (e) { /* yoksay */ }
          process.exit(0);
        });
        setTimeout(() => process.exit(1), 5000).unref();
      } else {
        process.exit(0);
      }
    });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Yakalanmayan promise reddi: süreci öldürmek yerine logla (worker'daki bir hata tüm
// sunucuyu düşürmemeli). Kritik hatalar zaten ilgili try/catch'lerde ele alınıyor.
process.on('unhandledRejection', (reason) => {
  log.error('Yakalanmayan promise reddi', { reason: reason instanceof Error ? reason.stack : String(reason) });
});
// Yakalanmayan istisna: durum tutarsız olabilir; logla ve graceful shutdown dene.
process.on('uncaughtException', (err) => {
  log.error('Yakalanmayan istisna', { error: err.stack || err.message });
  shutdown('uncaughtException');
});

module.exports = app;
