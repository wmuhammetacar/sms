const initSqlJs = require('sql.js');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, '..', '..', 'sms_panel.db');

let db;

function initDB() {
  const fileBuffer = fs.existsSync(DB_PATH) ? fs.readFileSync(DB_PATH) : null;
  return initSqlJs().then((SQL) => {
    db = new SQL.Database(fileBuffer);

    db.run('PRAGMA journal_mode = WAL');
    db.run('PRAGMA foreign_keys = ON');

    db.run(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        fullname TEXT NOT NULL,
        email TEXT,
        role TEXT DEFAULT 'user' CHECK(role IN ('admin', 'user')),
        balance REAL DEFAULT 0,
        is_active INTEGER DEFAULT 1,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
`);
  
    db.run(`
      CREATE TABLE IF NOT EXISTS sms_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        recipient TEXT NOT NULL,
        message TEXT NOT NULL,
        sender_id TEXT,
        status TEXT DEFAULT 'pending' CHECK(status IN ('pending', 'sent', 'failed', 'delivered')),
        provider TEXT DEFAULT 'textbelt',
        provider_response TEXT,
        credits_used REAL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      );
    `);
    // Indexes for performant queries
    db.run('CREATE INDEX IF NOT EXISTS idx_sms_logs_user_id ON sms_logs(user_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_sms_logs_created_at ON sms_logs(created_at)');
    db.run('CREATE INDEX IF NOT EXISTS idx_sms_logs_status ON sms_logs(status)');

    db.run(`
      CREATE TABLE IF NOT EXISTS balance_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        amount REAL NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('add', 'subtract')),
        description TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      );
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS sms_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      );
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS contacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        phone TEXT NOT NULL,
        fullname TEXT,
        group_name TEXT DEFAULT 'Genel',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      );
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);

    const adminResult = db.exec('SELECT COUNT(*) as count FROM users WHERE role = \'admin\'');
    const adminCount = adminResult[0]?.values?.[0]?.[0] || 0;

    if (adminCount === 0) {
      const adminUsername = process.env.ADMIN_USERNAME || 'admin';
      const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
      const hashedPassword = bcrypt.hashSync(adminPassword, 10);

      db.run(
        'INSERT INTO users (username, password, fullname, email, role, balance) VALUES (?, ?, ?, ?, ?, ?)',
        [adminUsername, hashedPassword, 'Admin', 'admin@sms-panel.com', 'admin', 100]
      );

      db.run(
        'INSERT INTO settings (key, value) VALUES (?, ?)',
        ['sms_per_credit', '1']
      );

      console.log('Admin kullanıcısı ve varsayılan ayarlar oluşturuldu.');
    }

    saveDB();
    return db;
  });
}

function saveDB() {
  if (!db) return;
  const data = db.export();
  const buffer = Buffer.from(data);
  fs.writeFileSync(DB_PATH, buffer);
}

function getDB() {
  return db;
}

function prepareExecute(sql, params = []) {
  if (!db) throw new Error('Database not initialized');
  db.run(sql, params);
  saveDB();
}

function prepareGet(sql, params = []) {
  if (!db) throw new Error('Database not initialized');
  const result = db.exec(sql, params);
  if (result.length > 0 && result[0].values.length > 0) {
    const row = result[0].values[0];
    const cols = result[0].columns;
    const obj = {};
    cols.forEach((col, i) => { obj[col] = row[i]; });
    return obj;
  }
  return null;
}

function prepareAll(sql, params = []) {
  if (!db) throw new Error('Database not initialized');
  const result = db.exec(sql, params);
  if (result.length > 0) {
    const cols = result[0].columns;
    return result[0].values.map(row => {
      const obj = {};
      cols.forEach((col, i) => { obj[col] = row[i]; });
      return obj;
    });
  }
  return [];
}

module.exports = { initDB, getDB, saveDB, prepareExecute, prepareGet, prepareAll };