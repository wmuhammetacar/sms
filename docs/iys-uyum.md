# İYS / KVKK Uyum Dokümanı

Bu doküman; SMS panelinin Türkiye'deki ticari elektronik ileti (TEİ) mevzuatına
(6563 sayılı **Ticari İletişim ve Ticari Elektronik İletiler Hakkında Kanun**,
KVKK ve **İYS — İleti Yönetim Sistemi**) uyumunu nasıl desteklediğini, hangi
kısımların panel dahilinde, hangisinin **işleten sorumluluğunda** olduğunu açıklar.

Amaç: Pilot öncesi hatasız bir marka/ileti güvenliği tabanı kurmak. Netgsm/Twilio
altyapısıyla TEİ gönderiminde sağlayıcı tarafında da İYS sorgulama gerekebilir;
aşağıdakiler panelin taraflarını ve operasyonel eşikleri tanımlar.

---

## 1. Yasal çerçeve (özet)

| Düzenleme | Konu |
|---|---|
| **6563 sayılı Kanun** | Ticari elektronik ileti gönderimi **önceki onay** (opt-in) şartına bağlıdır. Hukuka aykırı ileti içeriği (kumar, iddia, bahis, şiddet vb.) **yasaktır**. |
| **KVKK / 6698** | Kişisel veri (telefon numarası dahil) işlemede aydınlatma + açık rıza + veri güvenliği yükümlülüğü. |
| **TEBLİĞ (Sektörel Ticari Elektronik İletiler)** | İletide alıcının **bilgisi dışında içerik** ve alıcının İYS üzerinden **ret hakkı**; ileti başına İYS kayıt zorunluluğu. |
| **İYS** | Türkiye'de TEİ göndermek isteyen **marka sahibi (işleten)** için zorunlu; onay ve retler İYS'e kaydedilir. |

> **Önemli:** Bu panel bir **altyapı**dır. İYS'e kayıt/bildirim ve marka/sayı
> ilişkilendirmesinin **sorumlusu işleten**dir. Panel, işletenin bu yükümlülüğü
> yerine getirmesini **kolaylaştıracak** araçları sağlar.

---

## 2. Panelin sağladığı uyum araçları

### 2.1 Rıza (opt-in / opt-out) yönetimi — `consent_logs`
Panelde her alıcının onay/ret kaydı **kanal + source + ip** ile tutulur:
- `POST /api/sms/consent` — `{ phone, consent: 1|0, channel, source }`
  - consent **1 (opt-in)**: alıcı `opt_outs` listesinden çıkarılır.
  - consent **0 (opt-out / ret)**: alıcı `opt_outs` listesine eklenir (varsayılan davranış).
- `POST /api/sms/consent/opt-out` ve `bulk-opt-out` — toplu ret işlemi.
- Tüm değişiklikler zaman damgalı, **silinemez** şekilde `consent_logs`'ta kalır (denetim izi).

Uyum: ret listesi gönderimde **otomatik filtrelenir** (bkz. 2.2), böylece hukuka
aykırı ileti gönderimi işleten tarafı yanlışlıkla tetiklenmez.

### 2.2 Gönderim öncesi otomatik filtreleme — `opt_outs`
Kampanya veya toplu gönderim öncesi alıcı listesi, aynı kullanıcının `opt_outs`
listesine karşı elenir; ret vermiş alıcıya ileti **gönderilmez** ve kredi iade
edilir. Bu, **ret hakkının** fiilen saygı görmesini garanti eder.

### 2.3 İzinli gönderim saatleri — İYS saat kısıtı
Promosyonel/tanıtım SMS'leri yalnız izinli aralıkta gönderilir:
- `RESTRICT_BUSINESS_HOURS=true` + `SEND_START_HOUR`/`SEND_END_HOUR` (varsayılan 9–21).
- Aralık dışı istek reddedilmez; bir **sonraki izinli başlangıca otomatik zamanlanır**.
- **Transactional SMS (OTP)** bu sınıra tabi değildir (kullanıcının talebi sonucu ileti).

Bu, ticari ileti gönderiminin genel kabul gören saat aralıklarında kalmasını sağlar.

### 2.4 Gönderim ve kimlik doğrulama
- Kredi rezervasyonu, SMS logu ve bakiye işlemleri **tek transaction** içinde kaydedilir.
- Tüm gönderimler `sms_logs` + `balance_transactions` ile immutable şekilde loglanır.
- İleti gönderen kimlik (API anahtarı / JWT) ve kaynak (kampanya/webhook/otp/tekil) kayıt altındadır — denetim ve itirazlar için zincir korunur.

### 2.5 İleti içeriği yasakları (operasyonel kontrol)
Panel içerik filtrelemesi yapmaz (yasal içerik değerlendirmesi işletenin
hukuk/uyum ekibinin işidir). Ancak yapılandırma arayüzüyle marka adı, başlık ve
havale içeren ileti şablonlarının denetimden geçmesi özendirilir. Bahis/kumar
içeriği başta olmak üzere yasaklı içerik gönderimi **işletenin** ihmal ve
yükümlülüğündedir.

---

## 3. Sorumluluk dağılımı

| Madde | Panel tarafı | İşleten sorumluluğu |
|---|---|---|
| İYS'e kayıt (sayı/marka) | — | ✅ İYS hesabı, marka ve gönderim numarasının kaydı |
| Onay (rıza) toplama | Opt-in kaydı + kanal/source log | ✅ İYS'te rıza kaydının yapılması |
| Ret hakkının gösterimi | Opt-out + gönderim filtresi | ✅ İYS'ten toplu retlerin içe çekilmesi / eşitlenmesi |
| İleti içeriği yasağı | — | ✅ Yasal içeriğin (bahis kumar dahil) denetimi |
| İzinli saat aralığı | Otomatik zamanlama | ✅ Aralık eşiklerinin belirlenmesi |
| Veri güvenliği / KVKK | Kredi log, kısıtlı erişim, audit | ✅ Aydınlatma metni + açık rıza + saklama politikası |
| Veri sahibi hakları (KVKK 11) | Silme/erişim uçları | ✅ Veri sahibi taleplerinin karşılanması |

---

## 4. Operasyonel doğrulama kontrol listesi (pilot öncesi)

- [ ] İşleten İYS'e kayıtlı ve artık gönderim numarası/marka tanımlı mı?
- [ ] Toplu retler (İYS) `<->` panel `opt_outs` eşitleniyor mu? (geriye dönük sorgu CLI/görevi tanımlı mı)
- [ ] `RESTRICT_BUSINESS_HOURS` ve saat aralıkları gerçek ticari ileti için doğru mu?
- [ ] OTP için ayrı (transactional) gönderim yolu izole mi — saat kısıtına takılmıyor mu?
- [ ] `consent_logs` denetim izi kısıtlanmış erişimle (admin) erişilebilir mi?
- [ ] Kullanıcı silme akışında `opt_outs`/`consent_logs`/`sms_logs` da temizleniyor mu (KVKK silme)?
- [ ] SMS içeriği yasal denetiminden (bahis/kumar yasağı) geçiyor mu?
- [ ] İleti başına kayıt (raporlama + kayıt) İYS bildirim iş akışına dar da olsa uyuyor mu?

---

## 5. Pilot kapsamı dışı / ileride

- **Gerçek İYS entegrasyonu**: panel ↔ İYS API (rıza sorgula/kaydet/toplu ret içe çek)
  bağlantısı **bu aşamada kodlanmaz**; yukarıdaki manuel/yarı-otomatik süreç
  pilot için yeterlidir. (Olası modül: `iys` opsiyonel sağlayıcı; A2 sözleşme onayı gerekir.)
- **Sağlayıcı tarafı İYS sorgusu**: Netgsm/Twilio tarafında TEİ gönderiminde
  sağlayıcının İYS kontrolü devrede olabilir — işletenin sağlayıcıyla teyit etmesi gerekir.

---

## 6. Sözleşme şablonu

Panel'i bahis sitesi adına kullanan **işleten/satıcı** ile panel operatörü arasında,
uyum yükümlülüklerini (özellikle içerik yasağı ve İYS/kVKK sorumluluğunun işleten
üzerinde olduğunu) açıkça taşıyan bir sözleşme şablonu için bkz.
`sözleşme-şablonu.md` (F1-C kapsamında eklenmiştir — hazırlanacak).

*Not: Bu doküman hukuki tavsiye değildir; uyum kararları için işletenin hukuk ekibiyle çalışın.*