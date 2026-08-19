# SMS Panel — API Dokümantasyonu

Tüm istekler `/api` altındadır. Güvenlik modeli iki kimlik tipi kullanır:

| Kimlik | Amaç | Başlık |
|---|---|---|
| **JWT** | Panel kullanıcıları (admin + user) | `Authorization: Bearer <jwt>` |
| **API anahtarı** | Dış sistemler (bahis sitesi backend) | `Authorization: Bearer <sk_...>` |

İçerik tipi: `Content-Type: application/json`. Hata formatı: `{ "error": "<mesaj>" }`.
Kota aşımı → `429 { "error", "limit": true }`.

---

## Kimlik Doğrulama

### POST `/auth/login`
```json
{ "username": "admin", "password": "admin123" }
```
→ `{ token, user, mustChangePassword }`

### POST `/auth/logout` · GET `/auth/me` · POST `/auth/change-password`

---

## Kullanıcılar (yalnız admin)

Alanlar: `username, password, fullname, email, role, balance, sms_per_credit, is_active, created_at`.

- **GET `/users?page&limit&search`** → `{ users, total, page, limit }`
- **POST `/users`** — oluşturur. `sms_per_credit`: pozitif sayı veya `null` (boş = global ayar).
- **PUT `/users/:id`** — `fullname, email, role, sms_per_credit` günceller. `sms_per_credit: null` = global ayara dön.
- **PUT `/users/:id/password`** → `{ newPassword }`
- **PUT `/users/:id/status`** → `{ is_active }`
- **DELETE `/users/:id`** — kullanıcıyı ve ilişkili tüm verisini tek transaction'da siler.

---

## SMS Gönderimi

- **POST `/sms/send`** — `{ recipients, message, senderId?, scheduledAt?, title? }` (MAX_RECIPIENTS)
- **POST `/sms/send/group`** — `{ phones[], group_name?, message, ... }`
- **POST `/sms/send/segment`** — `{ segmentId, message, ... }`

Kampanya oluşturulurken kredi atomik rezerve edilir; iptal/hata/filter durumunda iade edilir.
Kredi tüketimi `creditPerSms(userId)` marjıyla, mesaj segment uzunluğu kadar.

---

## OTP

- **POST `/sms/otp/send`** — `{ phone, purpose }` → `{ ok, expiresIn }`; 429 kombinasyonu cooldown/daily.
- **POST `/sms/otp/verify`** — `{ phone, code, purpose }` → `{ ok, verified }` | 400 + `retryAfter`

Güvenlik: kod tek kullanımlık, süreli, deneme sınırlı, yalnız özet saklanır.
Günlük kod üretim sınırı `OTP_PHONE_DAILY_MAX` (varsayılan 10). OTP ücretlendirmesi başarılı gönderimde kesilir.

---

## Rıza (Consent)

- **POST `/sms/consent/opt-in` / `/sms/consent/opt-out`** — `{ phone }`
- **POST `/sms/consent/bulk-opt-out`** — `{ phones[] }`
- **GET `/sms/consent/status`** — `{ phone }` → `{ consented, source, reason }`
- **GET `/sms/consent/logs?page&limit&phone`**

İYS uyumu: gönderimden önce opt-out listesi filtrelenir; varsayılan opt-out.

---

## Raporlar

- **GET `/sms/reports/overview`** — `{ totals, providers, daily, sources, topCampaigns }`
- **GET `/sms/logs?page&limit&phone&campaignId&status`**

---

## Bakiye & Ayar

- **GET `/sms/balance`** — `{ balance, todaySent, transactions (son 50) }`
- **POST `/sms/balance/add`** (admin) — `{ userId, amount }` — ödeme entegrasyonu yok, elle yükleme → `balance_transactions` logu.
- **GET `/sms/settings`** / **PUT `/sms/settings`** — `{ key, value }` (`sms_per_credit` global)
- **GET `/sms/provider`** — `{ active, configured }`

---

## API Anahtarları / Webhook / Otomasyon (yalnız admin, `/integrations`)

### Anahtarlar
- **GET `/integrations/keys`**
- **POST `/integrations/keys`** — `{ name, scopes?, daily_credit_cap? }`
  > `scopes`: `send,otp,reports,consent`; `daily_credit_cap`: `0`=sınırsız. Tam `key` yalnız bu yanıtta döner.
- **POST `/integrations/keys/:id/revoke`**

### Webhook tetikleyicileri
- **GET / POST `/integrations/webhooks`** — `{ name, target_type, target_value, message, sender_id?, title? }`
- **DELETE `/integrations/webhooks/:id`**
- **POST `/integrations/hooks/:id/trigger`** — `X-Hook-Secret` ile; `Idempotency-Key` tekrarları önler.

### Periyodik otomasyon
- **GET / POST `/integrations/automations`** — `{ name, target_type, target_value, message, interval_minutes≥5, ... }`
- **PUT / DELETE `/integrations/automations/:id`**

### Çıkış (event) webhook uçları — F1-B
Panel'den dış sisteme imzalı etkinlik bildirimi (otp.verified, delivery.updated).
- **GET / POST `/integrations/endpoints`** — `{ name, url, events }` → yanıtta `secret` (tek seferlik).
- **PUT / DELETE `/integrations/endpoints/:id`**
- Tepki imzası: `X-SMS-Signature = HMAC-SHA256(secret, "event\\ntimestamp\\nbody")`; başlıklar `X-SMS-Event`, `X-SMS-Timestamp`.

### Müşteri raporu — F1-B
- **GET `/sms/reports/client`** — yalnız API anahtarı kimliğiyle; anahtar adı, günlük kota + kullanım, tüm zamanlar ve son 30 gün özeti döner.

---

## Özet — Yeni F0 Özellikleri

| Özellik | Dahil olduğu uçlar |
|---|---|
| Kullanıcıya özel fiyat (`sms_per_credit`) | `users.js`, kampanya rezervasyonu, OTP ücreti |
| Telefon başına günlük OTP limiti | `sms/otp/send` → 429 + `limit:true` |
| Bakiye geçmişi | `GET /sms/balance` → `transactions` |
| API anahtarı scope + kota | `integrations/keys` |
| Anahtar süresi / IP allowlist / HMAC | `integrations/keys` + `X-Timestamp`/`X-Signature` |
| İmzalı event webhook (otp.verified, delivery.updated) | `integrations/endpoints` + `X-SMS-Signature` |
| Müşteri raporu | `GET /sms/reports/client` |
| Twilio teslim imzası doğrulama | `POST /sms/delivery` (`X-Twilio-Signature`) |