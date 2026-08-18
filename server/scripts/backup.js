#!/usr/bin/env node
// SQLite veritabanı yedeği: sms_panel.db'yi (WAL dosyalarıyla birlikte) sağlıklı
// bir SQLite backup API'si üzerinden kopyalar. Eski yedekleri otomatik temizler.
//
// Kullanım:
//   node server/scripts/backup.js [hedef-dizin]
//   BACKUP_DIR=./backups node server/scripts/backup.js
//   BACKUP_KEEP_DAYS=14 node server/scripts/backup.js

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'sms_panel.db');
const BACKUP_DIR = process.env.BACKUP_DIR || process.argv[2] || path.join(__dirname, '..', '..', 'backups');
const KEEP_DAYS = parseInt(process.env.BACKUP_KEEP_DAYS || '14', 10);

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const target = path.join(BACKUP_DIR, `sms_panel-${stamp}.db`);

fs.mkdirSync(BACKUP_DIR, { recursive: true });

console.log(`Yedekleniyor: ${DB_PATH}`);
console.log(`Hedef: ${target}`);

// better-sqlite3 v13: db.backup() asenkron (Promise döner). WAL modunda dahi
// tutarlı bir anlık görüntü üretir; bağlantı kapatılmadan önce beklenir.
async function main() {
  const db = new Database(DB_PATH);
  try {
    const result = db.backup(target);
    if (result && typeof result.then === 'function') {
      await result;
    }
    console.log('Yedek tamamlandı.');
  } finally {
    db.close();
  }

  // Eski yedekleri temizle
  const cutoff = Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000;
  const removed = [];
  for (const f of fs.readdirSync(BACKUP_DIR)) {
    if (!f.startsWith('sms_panel-') || !f.endsWith('.db')) continue;
    const p = path.join(BACKUP_DIR, f);
    try {
      if (fs.statSync(p).mtimeMs < cutoff) {
        fs.unlinkSync(p);
        removed.push(f);
      }
    } catch (e) { /* yoksay */ }
  }
  if (removed.length) console.log(`Temizlenen eski yedekler (${KEEP_DAYS} günden eski): ${removed.join(', ')}`);
  else console.log(`Silinen eski yedek yok (${KEEP_DAYS} gün tutuluyor).`);

  console.log(`Yedek dizini: ${BACKUP_DIR}`);
}

main().catch((err) => {
  console.error('Yedekleme hatası:', err.message);
  process.exit(1);
});