// Şema migration'ları. Eski bir veritabanını mevcut şemaya güvenle taşır.
//
// Sürüm, SQLite'ın `PRAGMA user_version` değerinde tutulur. Her migration
// idempotent yazılır (önce mevcut durumu kontrol eder), böylece hem taze hem de
// eski veritabanlarında tekrar tekrar çalışsa da zarar vermez.
//
// CHECK kısıtı değişikliği gereken tablolar SQLite'ın önerdiği "tabloyu yeniden
// oluştur" yöntemiyle taşınır. `legacy_alter_table = ON` ve RENAME'i
// _new -> asıl_ad yönünde yaparak, çocuk tablolardaki foreign key
// referanslarının yanlışlıkla yeniden yazılmasını önleriz.

// Şemada bir değişiklik yaptığında bu sayıyı artır ve aşağıya yeni bir
// migration fonksiyonu ekle.
const SCHEMA_VERSION = 13;

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

function tableSql(db, table) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  return row ? row.sql : null;
}

// v1: campaigns tablosuna kredi alanlarını ve genişletilmiş status CHECK
// kısıtını getirir. Eski şemada credit_per_message / credits_reserved kolonları
// ve 'queued'/'failed' status değerleri yoktu.
function migration_v1(db) {
  const sql = tableSql(db, 'campaigns');
  if (!sql) return; // taze DB: tablo zaten güncel şemayla oluşturuldu

  const needsRebuild =
    !sql.includes("'queued'") ||
    !sql.includes('credit_per_message') ||
    !sql.includes('credits_reserved');
  if (!needsRebuild) return;

  const cols = columns(db, 'campaigns');
  const cpm = cols.includes('credit_per_message') ? 'COALESCE(credit_per_message, 1)' : '1';
  const cres = cols.includes('credits_reserved') ? 'COALESCE(credits_reserved, 0)' : '0';
  const sched = cols.includes('scheduled_at') ? 'scheduled_at' : 'NULL';

  db.exec(`
    CREATE TABLE campaigns_new (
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
  `);

  // Eski 'pending' status'ünü yeni 'queued' değerine eşle.
  db.exec(`
    INSERT INTO campaigns_new
      (id, user_id, title, message, sender_id, total_count, sent_count, failed_count,
       credit_per_message, credits_reserved, credits_used, status, scheduled_at, created_at)
    SELECT id, user_id, title, message, sender_id, total_count, sent_count, failed_count,
       ${cpm}, ${cres}, credits_used,
       CASE status WHEN 'pending' THEN 'queued' ELSE status END,
       ${sched}, created_at
    FROM campaigns;
  `);

  // _new -> campaigns yönünde RENAME: çocuk tablolar zaten "campaigns"e işaret
  // ettiğinden FK referansları bozulmaz.
  db.exec('DROP TABLE campaigns;');
  db.exec('ALTER TABLE campaigns_new RENAME TO campaigns;');
}

// v2: users tablosuna must_change_password bayrağı. Varsayılan şifreyle
// oluşturulan admin'in ilk girişte şifre değiştirmesini işaretlemek için.
// Yeni kolon eklemek CHECK değiştirmediğinden basit ALTER yeterli.
function migration_v2(db) {
  if (!columns(db, 'users').includes('must_change_password')) {
    db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0;');
  }
}

// v3: users tablosuna token_version. Her şifre değişimi / pasifleştirme / rol
// değişimi bu değeri artırır; eski JWT'ler anında geçersiz olur (server-side iptal).
function migration_v3(db) {
  if (!columns(db, 'users').includes('token_version')) {
    db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER DEFAULT 0;');
  }
}

// v4: invalid_numbers tablosu. Gönderimde sağlayıcının "geçersiz numara" hatası
// döndürdüğü numaralar otomatik buraya yazılır; sonraki gönderimlerde atlanır.
function migration_v4(db) {
  db.exec(`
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
  `);
}

// v5: bahis sitesi entegrasyon katmanı tabloları — OTP kodları, API anahtarları,
// rıza (çift opt-in) kayıtları, dinamik segmentler, webhook'lar ve periyodik otomasyonlar.
// Eski DB'ler (CREATE TABLE IF NOT EXISTS) ile taze DB'lerde no-op'dur.
function migration_v5(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS otp_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      purpose TEXT DEFAULT 'otp',
      expires_at DATETIME NOT NULL,
      attempts INTEGER DEFAULT 0,
      used INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_otp_codes_phone ON otp_codes(user_id, phone, used);

    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      key_hash TEXT NOT NULL,
      prefix TEXT NOT NULL,
      key_tail TEXT NOT NULL,
      is_active INTEGER DEFAULT 1,
      last_used_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_api_keys_hash ON api_keys(key_hash);
    CREATE INDEX IF NOT EXISTS idx_api_keys_user ON api_keys(user_id);

    CREATE TABLE IF NOT EXISTS consent_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      channel TEXT,
      consent INTEGER NOT NULL CHECK(consent IN (0, 1)),
      source TEXT,
      ip TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_consent_logs_user_phone ON consent_logs(user_id, phone);
    CREATE INDEX IF NOT EXISTS idx_consent_logs_created ON consent_logs(created_at);

    CREATE TABLE IF NOT EXISTS segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      rules TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS webhooks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      secret_hash TEXT NOT NULL,
      is_active INTEGER DEFAULT 1,
      target_type TEXT NOT NULL DEFAULT 'segment' CHECK(target_type IN ('segment', 'group', 'numbers')),
      target_value TEXT,
      message TEXT NOT NULL,
      sender_id TEXT,
      title TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS automations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      target_type TEXT NOT NULL DEFAULT 'segment' CHECK(target_type IN ('segment', 'group', 'numbers')),
      target_value TEXT,
      message TEXT NOT NULL,
      sender_id TEXT,
      title TEXT,
      interval_minutes INTEGER NOT NULL,
      next_run_at DATETIME NOT NULL,
      last_run_at DATETIME,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
  `);
}

// v6: API anahtarı yetki/kota modeli. Mevcut api_keys tablosuna scopes
// (virgülle ayrılmış yetki listesi) ve daily_credit_cap (günlük kredi kotası)
// sütunları eklenir; anahtar başına günlük kullanımı tutan api_key_usage eklenir.
// Mevcut anahtarlar her yetkiye sahip sayılır (varsayılan tüm scopes) — davranış geriye dönüktür.
function migration_v6(db) {
  if (!columns(db, 'api_keys').includes('scopes')) {
    db.exec("ALTER TABLE api_keys ADD COLUMN scopes TEXT NOT NULL DEFAULT 'send,otp,reports,consent';");
  }
  if (!columns(db, 'api_keys').includes('daily_credit_cap')) {
    db.exec('ALTER TABLE api_keys ADD COLUMN daily_credit_cap REAL DEFAULT 0;');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_key_usage (
      api_key_id INTEGER NOT NULL,
      day TEXT NOT NULL,
      credits_used REAL DEFAULT 0,
      PRIMARY KEY (api_key_id, day),
      FOREIGN KEY (api_key_id) REFERENCES api_keys(id)
    );
  `);
}

// v7: (1) users tablosuna müşteri başına fiyat (sms_per_credit override) ekler;
// (2) Faz-1'deki imzalı event bildirimleri için webhook_endpoints tablosu kurar
// (Faz 2'de doldurulacak şema; ilk olarak admin/panel kullanıcısı adına kayıt yapılır).
function migration_v7(db) {
  if (!columns(db, 'users').includes('sms_per_credit')) {
    db.exec('ALTER TABLE users ADD COLUMN sms_per_credit REAL DEFAULT NULL;');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_endpoints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      secret TEXT NOT NULL,
      events TEXT NOT NULL DEFAULT 'otp.verified,delivery.updated',
      is_active INTEGER DEFAULT 1,
      last_success_at DATETIME,
      last_error TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_we_user ON webhook_endpoints(user_id);
  `);
}

// v8: API anahtarı güvenlik derinleştirmesi (Faz 1).
// (1) expires_at — anahtar için isteğe bağlı süre; dolunca otomatik pasif (NULL = hiç dolmaz).
// (2) allowed_ips — virgülle ayrılmış IP/CIDR beyaz listesi; boş = herhangi bir IP'den izin.
// (3) hmac_secret — set edilirse istekler X-Timestamp + X-Signature (HMAC-SHA256) zorunlu olur.
function migration_v8(db) {
  if (!columns(db, 'api_keys').includes('expires_at')) {
    db.exec('ALTER TABLE api_keys ADD COLUMN expires_at DATETIME;');
  }
  if (!columns(db, 'api_keys').includes('allowed_ips')) {
    db.exec("ALTER TABLE api_keys ADD COLUMN allowed_ips TEXT NOT NULL DEFAULT '';");
  }
  if (!columns(db, 'api_keys').includes('hmac_secret')) {
    db.exec('ALTER TABLE api_keys ADD COLUMN hmac_secret TEXT;');
  }
}

// v9: Bahis operasyonu iyileştirmeleri.
// (1) campaigns tablosuna 'cancelled' ve 'paused' status değerleri: yanlış başlatılan
//     kampanyalar durdurulabilir/iptal edilebilir olur.
// (2) users.balance_alert_threshold: kullanıcıya özel bakiye alarm eşiği (NULL = global ayar).
// (3) sms_logs.provider_msg_id: sağlayıcının döndürdüğü mesaj/bulk kimliği; DLR
//     (teslimat raporu) sorgusunda eşleştirme için kullanılır.
function migration_v9(db) {
  // (1) campaigns tablosu CHECK genişletmesi — table rebuild gerektirir
  const sql = tableSql(db, 'campaigns');
  if (sql && !sql.includes("'cancelled'")) {
    const cols = columns(db, 'campaigns');
    const cpm = cols.includes('credit_per_message') ? 'credit_per_message' : '1';
    const cres = cols.includes('credits_reserved') ? 'credits_reserved' : '0';
    const cused = cols.includes('credits_used') ? 'credits_used' : '0';
    const sched = cols.includes('scheduled_at') ? 'scheduled_at' : 'NULL';

    db.exec(`
      CREATE TABLE campaigns_new (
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
        status TEXT DEFAULT 'queued' CHECK(status IN ('queued', 'processing', 'completed', 'scheduled', 'failed', 'cancelled', 'paused')),
        scheduled_at DATETIME,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      );
    `);

    db.exec(`
      INSERT INTO campaigns_new
        (id, user_id, title, message, sender_id, total_count, sent_count, failed_count,
         credit_per_message, credits_reserved, credits_used, status, scheduled_at, created_at)
      SELECT id, user_id, title, message, sender_id, total_count, sent_count, failed_count,
         ${cpm}, ${cres}, ${cused}, status, ${sched}, created_at
      FROM campaigns;
    `);

    db.exec('DROP TABLE campaigns;');
    db.exec('ALTER TABLE campaigns_new RENAME TO campaigns;');
  }

  // (2) Kullanıcıya özel bakiye alarm eşiği
  if (!columns(db, 'users').includes('balance_alert_threshold')) {
    db.exec('ALTER TABLE users ADD COLUMN balance_alert_threshold REAL DEFAULT NULL;');
  }

  // (3) Sağlayıcı mesaj/bulk ID — DLR eşleştirme için
  if (!columns(db, 'sms_logs').includes('provider_msg_id')) {
    db.exec('ALTER TABLE sms_logs ADD COLUMN provider_msg_id TEXT DEFAULT NULL;');
    db.exec('CREATE INDEX IF NOT EXISTS idx_sms_logs_provider_msg_id ON sms_logs(provider_msg_id);');
  }

  // (4) Kampanyaya ek değişkenler (JSON): webhook/otomasyon payload'ından gelen
  // dinamik yer tutucular ({bonus_kod}, {bakiye} vb.) gönderim anında çözümlenir.
  if (!columns(db, 'campaigns').includes('vars')) {
    db.exec("ALTER TABLE campaigns ADD COLUMN vars TEXT DEFAULT NULL;");
  }
}

// v10: Otomatik gönderici başlığı rotasyonu.
// (1) users tablosuna sender_ids (JSON dizi) ve sender_rotation ('none'/'random')
function migration_v10(db) {
  if (!columns(db, 'users').includes('sender_ids')) {
    db.exec("ALTER TABLE users ADD COLUMN sender_ids TEXT DEFAULT NULL;");
  }
  if (!columns(db, 'users').includes('sender_rotation')) {
    db.exec("ALTER TABLE users ADD COLUMN sender_rotation TEXT DEFAULT 'none';");
  }
}

// v11: SIM bank — çoklu SIM kartı havuzu ve rotasyonu + yurt dışı sağlayıcı desteği.
function migration_v11(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sim_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      phone TEXT NOT NULL,
      operator TEXT,
      label TEXT,
      provider TEXT DEFAULT 'twilio',
      api_key TEXT,
      api_secret TEXT,
      from_number TEXT,
      api_url TEXT,
      extra TEXT,
      is_active INTEGER DEFAULT 1,
      sms_sent INTEGER DEFAULT 0,
      last_used_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_sim_cards_user_phone ON sim_cards(user_id, phone);
    CREATE INDEX IF NOT EXISTS idx_sim_cards_user ON sim_cards(user_id);
  `);
  if (!columns(db, 'users').includes('sim_rotation')) {
    db.exec("ALTER TABLE users ADD COLUMN sim_rotation TEXT DEFAULT 'none';");
  }
}

// v12: Kampanyaya SIM kartı referansı ekle
function migration_v12(db) {
  if (!columns(db, 'campaigns').includes('sim_card_id')) {
    db.exec('ALTER TABLE campaigns ADD COLUMN sim_card_id INTEGER DEFAULT NULL;');
  }
}

// v13: Otomatik mesaj başlığı sistemi — rastgele samimi başlık + boşluk + mesaj
function migration_v13(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS message_headers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      is_active INTEGER DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_message_headers_user ON message_headers(user_id);
  `);
  if (!columns(db, 'users').includes('auto_header')) {
    db.exec("ALTER TABLE users ADD COLUMN auto_header INTEGER DEFAULT 0;");
  }
  if (!columns(db, 'users').includes('auto_header_lines')) {
    db.exec("ALTER TABLE users ADD COLUMN auto_header_lines INTEGER DEFAULT 3;");
  }
}

const MIGRATIONS = [
  migration_v1, // -> v1
  migration_v2, // -> v2
  migration_v3, // -> v3
  migration_v4, // -> v4
  migration_v5, // -> v5
  migration_v6, // -> v6
  migration_v7, // -> v7
  migration_v8, // -> v8
  migration_v9, // -> v9
  migration_v10, // -> v10
  migration_v11, // -> v11
  migration_v12, // -> v12
  migration_v13, // -> v13
];

function runMigrations(db) {
  const current = db.pragma('user_version', { simple: true });
  if (current >= SCHEMA_VERSION) return;

  // CHECK kısıtı değiştiren yeniden-oluşturmalar için FK zorlamasını gevşet ve
  // RENAME'in çocuk tablolardaki FK referanslarını yeniden yazmasını engelle.
  db.pragma('foreign_keys = OFF');
  db.pragma('legacy_alter_table = ON');
  try {
    const apply = db.transaction(() => {
      for (let v = current; v < SCHEMA_VERSION; v++) {
        MIGRATIONS[v](db);
      }
    });
    apply();

    const problems = db.pragma('foreign_key_check');
    if (problems.length) {
      console.warn('[migration] foreign_key_check uyarıları:', JSON.stringify(problems));
    }
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
    console.log(`[migration] Şema v${current} -> v${SCHEMA_VERSION} güncellendi.`);
  } finally {
    db.pragma('legacy_alter_table = OFF');
    db.pragma('foreign_keys = ON');
  }
}

module.exports = { runMigrations, SCHEMA_VERSION };
