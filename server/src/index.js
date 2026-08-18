const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const { initDB, getDB } = require('./models/db');
const { startWorker, stopWorkerAndWait } = require('./utils/sender');
const { notFound, errorHandler } = require('./middleware/error');
const authRoutes = require('./routes/auth');
const smsRoutes = require('./routes/sms');
const userRoutes = require('./routes/users');
const deliveryRoutes = require('./routes/delivery');

const app = express();
const PORT = process.env.PORT || 5001;

if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    console.error('JWT_SECRET tanımlı değil. Production ortamında .env dosyasında JWT_SECRET zorunludur.');
    process.exit(1);
  }
  console.warn('UYARI: JWT_SECRET tanımlı değil, güvensiz varsayılan kullanılıyor. .env dosyasına JWT_SECRET ekleyin.');
}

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

// Gövde limiti env ile açılabilir (toplu kişi/numara yüklemesi gibi büyük JSON akışları için)
app.use(express.json({ limit: process.env.BODY_LIMIT || '2mb' }));
app.use(express.urlencoded({ extended: true })); // Twilio gibi form-encoded callback'ler için

app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth', authRoutes);
// Sağlayıcı teslim (delivery) raporları (Twilio status callback'i) — auth'suz, best-effort.
// /api/sms'in auth middleware'inden ÖNCE bağlanır, yoksa 401'e takılır.
app.use('/api/sms/delivery', deliveryRoutes);
app.use('/api/sms/send', sendLimiter);
app.use('/api/sms', smsRoutes);
app.use('/api/users', userRoutes);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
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
  // Periyodik bakımı başlat
  startMaintenance();
}).catch((err) => {
  console.error('Veritabanı başlatılamadı:', err);
  process.exit(1);
});

// Graceful shutdown: devam eden gönderimleri bitir, sunucuyu ve DB'yi düzgünce kapat
function shutdown(signal) {
  console.log(`\n${signal} alındı, kapatılıyor...`);
  stopMaintenance();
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

module.exports = app;
