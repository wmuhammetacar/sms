const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const path = require('path');
const { runMigrations } = require('./migrations');

// Testlerde geçici bir DB kullanabilmek için DB_PATH env ile geçersiz kılınabilir
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'sms_panel.db');

let db;

function initDB() {
  db = new Database(DB_PATH);
  // Yüksek hacimli (milyon alıcılı) gönderimde çakışan yazmalar için:
  // WAL okur-yazarı ayırır, NORMAL fsync'i azaltır, busy_timeout bekleyen yazmaları
  // 'database is locked' yerine sıraya sokar, WAL dosyası boyutu sınırlanır.
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 10000');
  db.pragma('journal_size_limit = 67108864'); // 64MB — WAL dosyası bu sınırda checkpoint edilir
  db.pragma('cache_size = -20000');           // ~20MB in-memory sayfa önbelleği
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      fullname TEXT NOT NULL,
      email TEXT,
      role TEXT DEFAULT 'user' CHECK(role IN ('admin', 'user')),
      balance REAL DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      must_change_password INTEGER DEFAULT 0,
      token_version INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT,
      message TEXT NOT NULL,
      sender_id TEXT,
      total_count INTEGER DEFAULT 0,
      sent_count INTEGER DEFAULT 0,
      failed_count INTEGER DEFAULT 0,
      credit_per_message REAL DEFAULT 1,
      credits_reserved REAL DEFAULT 0,
      credits_used REAL DEFAULT 0,
      status TEXT DEFAULT 'queued' CHECK(status IN ('queued', 'processing', 'completed', 'scheduled', 'failed')),
      scheduled_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS campaign_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      fullname TEXT,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'failed')),
      FOREIGN KEY (campaign_id) REFERENCES campaigns(id)
    );
    CREATE INDEX IF NOT EXISTS idx_campaign_recipients_pending
      ON campaign_recipients(campaign_id, status);

    CREATE TABLE IF NOT EXISTS sms_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      campaign_id INTEGER,
      recipient TEXT NOT NULL,
      message TEXT NOT NULL,
      sender_id TEXT,
      status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'failed', 'delivered')),
      provider TEXT DEFAULT 'textbelt',
      provider_response TEXT,
      credits_used REAL DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (campaign_id) REFERENCES campaigns(id)
    );
    CREATE INDEX IF NOT EXISTS idx_sms_logs_user_id ON sms_logs(user_id);
    CREATE INDEX IF NOT EXISTS idx_sms_logs_created_at ON sms_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_sms_logs_status ON sms_logs(status);
    CREATE INDEX IF NOT EXISTS idx_sms_logs_campaign_id ON sms_logs(campaign_id);

    CREATE TABLE IF NOT EXISTS balance_transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('add', 'subtract')),
      description TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_balance_tx_user_id ON balance_transactions(user_id);

    CREATE TABLE IF NOT EXISTS sms_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      fullname TEXT,
      group_name TEXT DEFAULT 'Genel',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_contacts_user_id ON contacts(user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_user_phone ON contacts(user_id, phone);

    CREATE TABLE IF NOT EXISTS opt_outs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      reason TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_opt_outs_user_phone ON opt_outs(user_id, phone);

    -- Gönderimde sağlayıcının "geçersiz numara" (eski/pasif/hatalı) döndürdüğü
    -- numaralar otomatik buraya eklenir; sonraki gönderimlerde atlanır.
    CREATE TABLE IF NOT EXISTS invalid_numbers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      reason TEXT,
      provider TEXT,
      provider_response TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_invalid_numbers_user_phone ON invalid_numbers(user_id, phone);
    CREATE INDEX IF NOT EXISTS idx_invalid_numbers_user_id ON invalid_numbers(user_id);

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Yönetim işlemlerinin izlenmesi (denetim/güvenlik). Kim, ne, ne zaman.
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      target_id INTEGER,
      details TEXT,
      ip TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_user_id ON audit_logs(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at);

    -- Idempotency: aynı isteğin (ör. çift tıklama) tekrar kampanya oluşturup
    -- tekrar ücretlendirilmesini önler. İstemci Idempotency-Key başlığı gönderir.
    CREATE TABLE IF NOT EXISTS idempotency_keys (
      key TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      campaign_id INTEGER NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, key)
    );
  `);

  // Eski veritabanlarını mevcut şemaya taşı (taze DB'lerde no-op)
  runMigrations(db);

  const adminCount = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'").get().count;

  if (adminCount === 0) {
    const adminUsername = process.env.ADMIN_USERNAME || 'admin';
    const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
    const hashedPassword = bcrypt.hashSync(adminPassword, 10);
    // Varsayılan (env ile verilmemiş) şifre kullanıldıysa ilk girişte değişim zorunlu
    const mustChange = process.env.ADMIN_PASSWORD ? 0 : 1;

    db.prepare(
      'INSERT INTO users (username, password, fullname, email, role, balance, must_change_password) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(adminUsername, hashedPassword, 'Admin', 'admin@sms-panel.com', 'admin', 100, mustChange);

    db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('sms_per_credit', '1');

    console.log('Admin kullanıcısı ve varsayılan ayarlar oluşturuldu.');
    if (!process.env.ADMIN_PASSWORD) {
      console.warn(`UYARI: Admin varsayılan şifreyle (${adminPassword}) oluşturuldu. İlk girişten sonra mutlaka değiştirin.`);
    }
  }

  return Promise.resolve(db);
}

// better-sqlite3 diske otomatik yazdığı için saveDB() no-op'tur; eski çağrılarla uyum için korunur
function saveDB() {}

function getDB() {
  return db;
}

// prepareExecute'in üçüncü parametresi (eski save bayrağı) yok sayılır; imza uyumu için korunur
function prepareExecute(sql, params = []) {
  if (!db) throw new Error('Database not initialized');
  return db.prepare(sql).run(...params);
}

function prepareGet(sql, params = []) {
  if (!db) throw new Error('Database not initialized');
  return db.prepare(sql).get(...params) || null;
}

function prepareAll(sql, params = []) {
  if (!db) throw new Error('Database not initialized');
  return db.prepare(sql).all(...params);
}

// fn içindeki tüm yazmalar tek transaction'da atomik çalışır; hata olursa geri alınır
function transaction(fn) {
  if (!db) throw new Error('Database not initialized');
  return db.transaction(fn)();
}

// Denetim kaydı yazar; hatası ana akışı bozmasın (yalnızca best-effort loglama)
function audit(userId, action, targetId = null, details = '', ip = '') {
  try {
    db.prepare('INSERT INTO audit_logs (user_id, action, target_id, details, ip) VALUES (?, ?, ?, ?, ?)')
      .run(userId, action, targetId, details, ip);
  } catch (e) {
    console.error('[audit] kayıt hatası:', e.message);
  }
}

// Kullanıcıyı tüm ilişkili kayıtlarıyla birlikte (FK korumasıyla) siler.
// Sıralama önemli: çocuk tablolar yabancı anahtar ihlaline düşmeden önce temizlenir.
function deleteUserCascade(userId) {
  return transaction(() => {
    prepareExecute('DELETE FROM sms_logs WHERE user_id = ?', [userId]);
    prepareExecute('DELETE FROM balance_transactions WHERE user_id = ?', [userId]);
    prepareExecute('DELETE FROM sms_templates WHERE user_id = ?', [userId]);
    prepareExecute('DELETE FROM contacts WHERE user_id = ?', [userId]);
    prepareExecute('DELETE FROM opt_outs WHERE user_id = ?', [userId]);
    prepareExecute('DELETE FROM invalid_numbers WHERE user_id = ?', [userId]);
    prepareExecute(
      'DELETE FROM campaign_recipients WHERE campaign_id IN (SELECT id FROM campaigns WHERE user_id = ?)',
      [userId]
    );
    prepareExecute('DELETE FROM idempotency_keys WHERE user_id = ?', [userId]);
    prepareExecute('DELETE FROM campaigns WHERE user_id = ?', [userId]);
    prepareExecute('DELETE FROM users WHERE id = ?', [userId]);
  });
}

module.exports = { initDB, getDB, saveDB, prepareExecute, prepareGet, prepareAll, transaction, deleteUserCascade, audit };
