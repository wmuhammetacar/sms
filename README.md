# SMS Panel

Netgsm, Twilio ve Textbelt destekli, çok kullanıcılı toplu SMS yönetim paneli. Kredi bazlı bakiye, kampanya raporlama, KVKK opt-out yönetimi, kişi rehberi ve şablon sistemi içerir.

- **Backend:** Node.js + Express + better-sqlite3 (kurulum gerektirmeyen dosya tabanlı veritabanı)
- **Frontend:** React 18 (Create React App)

---

## Özellikler

- 🔐 JWT tabanlı kimlik doğrulama, admin/kullanıcı rolleri
- 💰 Kredi bazlı bakiye sistemi, işlem geçmişi, admin bakiye yükleme
- ✉️ Toplu SMS gönderimi — segment/kredi hesabı (Türkçe/Unicode duyarlı)
- 🎯 Mesaj kişiselleştirme: `{ad}`, `{adsoyad}`, `{telefon}`
- 📣 Kampanya kaydı ve raporlama
- 🚫 KVKK opt-out (SMS almak istemeyenler) — gönderimde otomatik filtreleme
- 📵 Geçersiz numara (numarası değişmiş/eski) tespiti ve otomatik filtreleme — 1M alıcılı gönderimde servis sağlayıcı hatasına dayalı otomatik kayıt, toplu doğrulama ve başarılı gönderimde otomatik temizleme
- 👥 Kişi rehberi + CSV / vCard (.vcf) içe aktarma, numara normalizasyonu ve tekilleştirme
- 📊 Dashboard: 14 günlük trend grafiği, sağlayıcı dağılımı
- 📋 SMS geçmişi filtreleme + CSV dışa aktarma (Excel-Türkçe uyumlu)
- 📝 SMS şablonları
- 👤 Admin: kullanıcı oluşturma/düzenleme, şifre sıfırlama, aktif/pasif, silme
- 🛡️ Rate limiting (brute-force koruması), merkezi hata yönetimi, input validasyonu
- 🔐 **API anahtarları** — dış sistemler (bahis sitesi backend) JWT yerine anahtarla SMS/OTP gönderir
- ✉️ **OTP** — tek kullanımlık, süreli, deneme sınırlı doğrulama kodu (kayıt/giriş/şifre akışları)
- 🕸️ **Webhook tetikleyicileri** — X-Hook-Secret ile korunan, segment/grup/numara hedefine anlık gönderim
- ⏰ **Periyodik otomasyonlar** — aralıklı otomatik kampanyalar (ör. haftalık bonus)
- 🎯 **Dinamik segmentler** — kural tabanlı hedefler (grup, arama, telefon ön eki, tarih aralığı)
- 🟢 **Rıza yönetimi (çift opt-in)** — İYS/KVKK denetimi için kanal+source ile onay/ret logları
- 📊 **Raporlama** — sağlayıcı karşılaştırma, maliyet analizi, günlük hacim, kaynak dağılımı
- 🔁 **Sağlayıcı failover** — birinci sağlayıcı düşerse öncelik sırasındaki sonrakine otomatik geçer
- ⏱️ **İYS saat kısıtı** — promosyon SMS'leri yalnız izinli saat aralığında; aksi halde otomatik zamanlama
- 💲 **Müşteri bazlı fiyatlandırma** — `sms_per_credit` ile kullanıcıya özel kredi marjı (global ayar üzerinden), OTP dahil tüm ücretlendirmede geçerli

Detaylı API dokümantasyonu ve Postman koleksiyonu: [`docs/API.md`](docs/API.md) ve [`docs/api-postman.json`](docs/api-postman.json).
İYS/KVKK uyum rehberi ve sözleşme şablonu: [`docs/iys-uyum.md`](docs/iys-uyum.md) ve [`docs/sozlesme-sablonu.md`](docs/sozlesme-sablonu.md).

---

## Kurulum

Gereksinim: Node.js 18+ (better-sqlite3 native derleme için build araçları gerekebilir).

```bash
# 1) Bağımlılıkları kur (kök + client)
npm run install-all

# 2) Ortam değişkenlerini ayarla
cp server/.env.example server/.env
# server/.env dosyasını düzenleyin — en azından JWT_SECRET üretin:
#   JWT_SECRET=$(openssl rand -hex 32)

# 3) Geliştirme modunda çalıştır (backend + frontend birlikte)
npm run dev
```

- Backend: http://localhost:5001
- Frontend (geliştirme): http://localhost:3000 (API'ye proxy ile bağlanır)

İlk çalıştırmada `server/.env` içindeki `ADMIN_USERNAME` / `ADMIN_PASSWORD` ile admin oluşturulur. Tanımlı değilse varsayılan **admin / admin123** kullanılır — ilk girişten sonra Profil'den değiştirin.

---

## Ortam Değişkenleri

| Değişken | Açıklama |
|---|---|
| `PORT` | Sunucu portu (varsayılan 5001) |
| `NODE_ENV` | `production` iken client/build servis edilir ve JWT_SECRET zorunlu olur |
| `JWT_SECRET` | Token imzalama anahtarı — **production'da zorunlu** |
| `CORS_ORIGIN` | İzin verilen origin'ler (virgülle ayrılmış); boşsa hepsine açık |
| `ALLOW_PUBLIC_REGISTER` | `true` ise Login ekranında kayıt açık olur |
| `ADMIN_USERNAME` / `ADMIN_PASSWORD` | İlk admin hesabı (sadece ilk kurulumda) |
| `SMS_PROVIDER` | `netgsm` \| `twilio` \| `textbelt` \| `mock` |
| `SMS_PROVIDER_ORDER` | Çoklu sağlayıcı failover önceliği (virgülle: `netgsm,textbelt`); boşsa tek sağlayıcı |
| `TEXTBELT_API_KEY` | Textbelt anahtarı |
| `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM_NUMBER` | Twilio bilgileri |
| `NETGSM_USERNAME` / `NETGSM_PASSWORD` / `NETGSM_HEADER` | Netgsm bilgileri |
| `SMS_CONCURRENCY` | Aynı anda işlenecek alıcı sayısı (varsayılan 20) |
| `SMS_BATCH` | Bir turda DB'den çekilen bekleyen alıcı sayısı (varsayılan 500) |
| `SMS_CAMPAIGN_CONCURRENCY` | Aynı anda işlenecek kampanya sayısı (varsayılan 2) |
| `SMS_IDLE_MS` | Worker boş kontrol aralığı (varsayılan 3000ms) |
| `SMS_MAX_RETRIES` / `SMS_RETRY_BASE_MS` | Geçici hata tekrar denemesi (backoff) |
| `SMS_RATE_PER_SEC` | Sağlayıcı saniye sınırı (0 = sınırsız) |
| `SEND_RATE_LIMIT_MAX` | `/sms/send` için dakikalık istek limiti (varsayılan 60) |
| `OTP_RATE_LIMIT_MAX` | `/sms/otp` için dakikalık istek limiti / IP (varsayılan 30) |
| `HOOK_RATE_LIMIT_MAX` | Webhook tetikleyici için dakikalık istek limiti / IP (varsayılan 30) |
| `GENERAL_RATE_LIMIT_MAX` | Genel API limiti, 15 dk/IP (varsayılan 300) |
| `MAX_RECIPIENTS` | Tek istekte alıcı sınırı `/sms/send` (varsayılan 15000) |
| `MAX_GROUP_RECIPIENTS` | `/sms/send/group` tek kampanya üst sınırı (varsayılan 250000) |
| `BODY_LIMIT` | İstek gövdesi üst sınırı (varsayılan 2mb) |
| `RECIPIENT_INSERT_CHUNK` | Gruba gönderimde alıcı kayıt parça boyutu (varsayılan 5000) |
| `APP_TZ_OFFSET_MIN` | Yerel saat dilimi düzeltmesi, dakika (varsayılan 180 = UTC+3) |
| `RESTRICT_BUSINESS_HOURS` | `true` iken kampanya SMS'leri yalnız `SEND_START_HOUR`–`SEND_END_HOUR` arasında; aksi halde otomatik zamanlanır (İYS) |
| `SEND_START_HOUR` / `SEND_END_HOUR` | İzinli promosyon gönderim aralığı (varsayılan 9–21) |
| `OTP_LENGTH` / `OTP_TTL_SEC` / `OTP_MAX_ATTEMPTS` / `OTP_RESEND_COOLDOWN_SEC` | Kod uzunluğu/süresi/deneme/cooldown (varsayılan 6, 600, 5, 60) |
| `OTP_PHONE_DAILY_MAX` | Aynı telefon için günlük OTP kod üretim sınırı (varsayılan 10, `0`=sınırsız) |
| `AUTOMATION_CHECK_MS` | Periyodik otomasyon tarama aralığı (varsayılan 30000ms) |

> `mock` sağlayıcı gerçek SMS göndermez; gönderimi konsola yazar. Test/demo için idealdir.

---

## Bahis Sitesi Entegrasyonu

Dış sistemler (bahis sitesi backend) panele **API anahtarı** ile bağlanır; JWT gerekmez.

### 1. API anahtarı oluştur

```bash
# Admin JWT ile:
curl -X POST http://localhost:5001/api/integrations/keys \
  -H "Authorization: Bearer $ADMIN_JWT" -H "Content-Type: application/json" \
  -d '{"name":"bahis-backend"}'
# Yanıt: { id, name, prefix, key, message } — key yalnızca bir kez gösterilir.
```

Anahtar biçimi `<prefix>_<değer>`; `Authorization: Bearer <key>` olarak gönderilir. Tüm SMS/OTP uçları API anahtarını kabul eder.

Anahtar oluştururken isteğe bağlı `scopes` (virgülle: `send,otp,reports,consent`) ve `daily_credit_cap` (günlük kredi kotası, `0`=sınırsız) gönderebilirsin:

```bash
curl -X POST http://localhost:5001/api/integrations/keys \
  -H "Authorization: Bearer $ADMIN_JWT" -H "Content-Type: application/json" \
  -d '{"name":"bahis-backend","scopes":"otp","daily_credit_cap":5000}'
```

- `scopes`: anahtarın erişebildiği uçları daraltır. Örn. `otp` → yalnız OTP; `send` → kampanya; `reports` → raporlar; `consent` → rıza logları. Boş bırakılırsa tüm yetkiler verilir.
- `daily_credit_cap`: anahtarın bir günde harcayabileceği maksimum kredi. Güvenlik: anahtar sızdığında bile sınırsız SMS/bakiye tüketimini önler.
- API anahtarı **oluşturma/iptal etme ve webhook/otomasyon yönetimi yalnız admin yetkisiyle** yapılır; dış sistem anahtarınız yalnızca SMS/OTP/rapor/rıza uçlarını kullanır.

### 2. OTP (kayıt/giriş/şifre)

```bash
curl -X POST http://localhost:5001/api/sms/otp/send \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"phone":"905xxxxxxxxx","purpose":"register"}'
# → { ok:true, expiresIn:600 }

curl -X POST http://localhost:5001/api/sms/otp/verify \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"phone":"905xxxxxxxxx","code":"123456","purpose":"register"}'
# → { ok:true, verified:true }  |  400 + retryAfter (hatalı/süresi doldu)
```

Güvenlik: kod tek kullanımlık, süreli (OTP_TTL_SEC), deneme sınırlı (OTP_MAX_ATTEMPTS) ve yalnız özet (sha256) saklanır. OTP gönderimi başarılıysa `sms_per_credit` kadar kredi düşer; gönderilemezse ücret alınmaz. Aynı telefona günlük üretilebilecek kod sayısı `OTP_PHONE_DAILY_MAX` ile sınırlıdır; aşılırsa `429` + `{ error, limit: true }` döner.

### 2.1 Kredi (fiyatlandırma) modeli

Her SMS'in kestiği kredi; sağlayıcı mesaj uzunluğuna göre segmentlere bölünür. Kullanıcının sistemdeki geçerli marjı `creditPerSms(userId)` ile belirlenir: **kullanıcıya özel `sms_per_credit`** varsa o, yoksa **global `sms_per_credit`** (Sistem Ayarları) uygulanır.

- Kullanıcıya özel fiyat Admin tarafından `POST/PUT /api/users` ile `sms_per_credit` alanı gönderilerek set edilir (`null` veya boş = global ayarı kullanır).
- Örnek: müşteri `sms_per_credit = 0.5` → 2 SMS 1 kredi; kampanya rezervasyonu ve OTP ücretlendirmesi bu orana göre yapılır.
- Ödeme entegrasyonu yoktur: bakiye `POST /api/sms/balance/add` (admin) veya UI'dan elle yüklenir; hareketler `GET /api/sms/balance` ile `balance_transactions` olarak loglanır.

### 3. Webhook tetikleyici

```bash
curl -X POST http://localhost:5001/api/integrations/webhooks \
  -H "Authorization: Bearer $ADMIN_JWT" -H "Content-Type: application/json" \
  -d '{"name":"bonus-blast","target_type":"segment","target_value":"{\"group\":\"VIP\"}","message":"Yeni bonus: {ad}","title":"Bonus"}'
# Yanıt secret döner — trigger'da X-Hook-Secret başlığında kullanılır.

curl -X POST http://localhost:5001/api/integrations/hooks/$ID/trigger \
  -H "X-Hook-Secret: $SECRET" -H "Content-Type: application/json" \
  -d '{}'
```

`target_type`: `segment` (target_value = kural JSON) | `group` | `numbers`. `Idempotency-Key` başlığı tekrarları engeller.

### 4. Dinamik segment

```bash
# Kaydet / önizle
curl -X POST http://localhost:5001/api/sms/segments \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"name":"Son-7-gun","created_from":"2026-08-12"}'
# → { id, count }

# Segmente gönder (segmentId ile)
curl -X POST http://localhost:5001/api/sms/send/segment \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"segmentId":1,"message":"Hoş geldin bonusu 200 TL","title":"Bonus"}'
```

Kurallar: `group`, `search`, `phone_prefix`, `created_from`, `created_to`, `has_name`, `limit`.

### 5. Raporlama

```bash
curl http://localhost:5001/api/sms/reports/overview -H "Authorization: Bearer $KEY"
# → totals (gönderim/kredi), providers (sağlayıcı karşılaştırma), daily (30 gün), sources, topCampaigns
```

### 6. Sağlayıcı failover & İYS saat kısıtı

- `.env` içinde `SMS_PROVIDER_ORDER=netgsm,textbelt` → Netgsm düşerse Textbelt devreye girer; kalıcı hatalar (geçersiz numara) failover'a girmez.
- `RESTRICT_BUSINESS_HOURS=true` + `SEND_START_HOUR`/`SEND_END_HOUR` (9–21) → izinli aralık dışındaki kampanya istekleri reddedilmez, bir sonraki izinli başlangıca otomatik zamanlanır. OTP gibi transactional SMS'ler bu sınıra tabi değildir.

---

## Üretime Alma (Production)

```bash
# 1) Frontend'i derle
npm run build

# 2) Ortamı ayarla
export NODE_ENV=production
# server/.env içinde JWT_SECRET ve gerçek SMS sağlayıcı bilgilerini doldurun

# 3) Sunucuyu başlat (client/build otomatik servis edilir)
npm run server
```

Tavsiyeler:
- Süreç yöneticisi kullanın (ör. `pm2 start ecosystem.config.js`).
- Önüne HTTPS sonlandıran bir ters proxy (nginx) koyun; `trust proxy` etkin.
- `CORS_ORIGIN` değerini kendi alan adınızla sınırlayın.
- Veritabanını `npm run backup` ile düzenli yedekleyin.

### Docker ile üretime alma

```bash
# 1) JWT_SECRET ve sağlayıcı bilgilerini .env'de tanımlayın (docker-compose bunları okur)
cp server/.env.example .env
#   .env içinde JWT_SECRET'i üretin: openssl rand -hex 32
#   SMS sağlayıcı bilgilerini gerçek değerlerle doldurun (SMS_PROVIDER vb.)

# 2) Derle + başlat
docker compose up -d --build

# 3) Durum / loglar
docker compose ps
docker compose logs -f
```

- Uygulama http://localhost:5001 adresinde yayında; Nginx veya benzeri ters proxy ile HTTPS bağlayın.
- Veri `sms_data` volume'ünde (`sms_panel.db`), yedekler `sms_backups` volume'ünde kalıcıdır.
- `JWT_SECRET` tanımlı değilse container, üretim güvenlik şartı gereği başlamaz.

---

## Proje Yapısı

```
server/src
├── index.js              # Express uygulaması, middleware, graceful shutdown
├── models/db.js          # better-sqlite3 şema + sorgu yardımcıları + transaction
├── middleware/
│   ├── auth.js           # JWT doğrulama + admin kontrolü
│   └── error.js          # asyncHandler, ApiError, 404 & merkezi hata yönetimi
├── routes/
│   ├── auth.js           # login, register (opsiyonel), şifre değiştirme
│   ├── sms.js            # gönderim (/send, /send/group, /send/segment), segmentler, geçmiş, kampanya, rehber, opt-out, ayarlar, invalid-numbers
│   ├── delivery.js       # gönderim teslimat (delivery/webhook) raporları
│   ├── otp.js            # OTP gönder/doğrula (API anahtarı veya JWT)
│   ├── integrations.js   # API anahtarları, webhook tetikleyicileri, periyodik otomasyonlar
│   ├── consent.js        # rıza logları (çift opt-in / İYS)
│   ├── reports.js        # sağlayıcı/maliyet/günlük raporları
│   └── users.js          # admin kullanıcı yönetimi
└── utils/
    ├── campaign.js       # ortak kampanya oluşturma (atomik rezervasyon, saat kısıtı)
    ├── segments.js       # kural tabanlı segment çözümleme
    ├── automation.js     # periyodik otomasyon zamanlayıcısı
    ├── otp.js            # OTP üretim/doğrulama (sha256, süre, deneme limiti)
    ├── smsProvider.js    # sağlayıcı entegrasyonları + failover + geçersiz numara tespiti
    ├── sender.js         # gönderim worker'ı (otomatik invalid_numbers kaydı/temizliği)
    ├── smsMeta.js        # segment / kodlama (GSM7 vs UCS-2) hesabı
    ├── phone.js          # numara normalizasyonu + mesaj kişiselleştirme
    ├── jwtSecret.js      # JWT_SECRET üretimi / doğrulaması
    ├── validate.js       # input validasyonu + güvenli sayfalama
    └── error.js          # asyncHandler, ApiError, merkezi hata yönetimi

client/src
├── pages/                # Dashboard, SendSMS, History, Campaigns, Contacts,
│                         #   OptOuts, InvalidNumbers, Templates, Users, Settings, Profile, Login
├── components/Layout.js  # kenar menü + üst bar
├── components/Pagination.js
├── components/ErrorBoundary.js
├── context/AuthContext.js
└── utils/                # api (axios), smsMeta (istemci tarafı sayaç)
```

---

## Notlar

- Veritabanı ilk çalıştırmada otomatik oluşturulur; ayrı bir migration adımı yoktur.
- **Yüksek hacimli gönderim:** `POST /sms/send/group` rehber grubundan (ya da tüm rehberden) alıcıyı sunucuda toplar; opt-out ve geçersiz numaralar otomatik elenir, kredi atomik rezerve edilir ve alıcılar parçalı yazılır (kara cuma tarzı milyonluk blast için). Tek tek numara listesiyle gönderim `/sms/send` (varsayılan en fazla `MAX_RECIPIENTS`) üzerinden yapılır.
- Numaralar `905XXXXXXXXX` biçimine normalize edilir; rehber, opt-out ve invalid-numbers eşleştirmesi bu biçim üzerinden yapılır.
- Geçersiz numara sistemi: Gönderimde sağlayıcı "geçersiz numara" hatası dönerse numara `invalid_numbers` tablosuna otomatik yazılır ve sonraki gönderimlerde atlanır (`invalidSkipped`); numara başarıyla gönderildiğinde listeden otomatik temizlenir. Toplu doğrulama `POST /sms/invalid-numbers/validate` (tek istekte 1000 numara sınırı) ile yapılır. Kredi iadesi: başarısız gönderimlerde segment karşılığı kredi hesaba geri döner.
- KVKK/İYS: Ticari SMS gönderiminde alıcı rızası ve opt-out yönetimi yasal sorumluluğunuzdadır. Opt-out listesi bu yükümlülüğü kolaylaştırır ancak İYS entegrasyonu ayrıca gereklidir.
