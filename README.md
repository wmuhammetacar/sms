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
| `GENERAL_RATE_LIMIT_MAX` | Genel API limiti, 15 dk/IP (varsayılan 300) |
| `MAX_RECIPIENTS` | Tek istekte alıcı sınırı `/sms/send` (varsayılan 15000) |
| `MAX_GROUP_RECIPIENTS` | `/sms/send/group` tek kampanya üst sınırı (varsayılan 250000) |
| `BODY_LIMIT` | İstek gövdesi üst sınırı (varsayılan 2mb) |
| `RECIPIENT_INSERT_CHUNK` | Gruba gönderimde alıcı kayıt parça boyutu (varsayılan 5000) |

> `mock` sağlayıcı gerçek SMS göndermez; gönderimi konsola yazar. Test/demo için idealdir.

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
- Süreç yöneticisi kullanın (ör. `pm2 start server/src/index.js --name sms-panel`).
- Önüne HTTPS sonlandıran bir ters proxy (nginx) koyun; `trust proxy` etkin.
- `CORS_ORIGIN` değerini kendi alan adınızla sınırlayın.
- `server/sms_panel.db` dosyasını düzenli yedekleyin.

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
│   ├── sms.js            # gönderim, geçmiş, kampanya, rehber, opt-out, ayarlar, invalid-numbers
│   ├── delivery.js       # gönderim teslimat (delivery/webhook) raporları
│   └── users.js          # admin kullanıcı yönetimi
└── utils/
    ├── smsProvider.js    # sağlayıcı entegrasyonları + geçersiz numara tespiti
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
