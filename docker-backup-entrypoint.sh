#!/bin/sh
# F2-B: Yedekleme konteyneri giriş noktası. Belirli aralıklarla SQLite yedeği alır
# ve ayrı bir volume'a yazar; düzenli backup container'ı ana uygulama dışındadır
# (uygulama kazara kapansa bile yedekleme sürer).
#
# Aralık BACKUP_CRON ile ayarlanır (standart crontab biçimi, dk sa gün ay hafta).
# Varsayılan: her gece 03:17'de (günlük yedek).
BACKUP_CRON=${BACKUP_CRON:-"17 3 * * *"}
DB_PATH=${DB_PATH:-/app/data/sms_panel.db}
BACKUP_DIR=${BACKUP_DIR:-/backups}
BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}

# DB dizininin bağlanmasını bekle (volume hazır değilse ilk çalışmada yarış olabilir)
for i in $(seq 1 30); do
  [ -d "$(dirname "$DB_PATH")" ] && break
  sleep 1
done

echo "Backup cron: $BACKUP_CRON (DB=$DB_PATH hedef=$BACKUP_DIR)"

# Başlangıçta bir kez yedek al (her restart'ta taze kopya)
echo "Başlangıç yedeği alınıyor..."
CRON_BACKUP_WRAPPER=1 node /app/server/scripts/backup.js "$BACKUP_DIR" || echo "Başlangıç yedeği sırasında uyarı (DB henüz oluşmamış olabilir)"

# Besybox cron'u crontab ile başlat; günlük planlanan yedeği tetikler.
# PATH'i cron ortamına aktar (crond varsayılan PATH'i node'u bulamaz)
echo "PATH=/usr/local/bin:/usr/bin:/bin
$BACKUP_CRON cd /app && CRON_BACKUP_WRAPPER=1 node /app/server/scripts/backup.js \"$BACKUP_DIR\" >> /var/log/backup.log 2>&1" > /etc/crontabs/root
crond -f -l 4