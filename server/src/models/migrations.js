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
const SCHEMA_VERSION = 4;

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

const MIGRATIONS = [
  migration_v1, // -> v1
  migration_v2, // -> v2
  migration_v3, // -> v3
  migration_v4, // -> v4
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
