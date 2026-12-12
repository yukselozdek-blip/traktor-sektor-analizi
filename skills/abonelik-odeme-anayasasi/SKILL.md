---
name: Abonelik ve Ödeme Anayasası
description: Traktör Sektör Analizi platformunun 3 katmanlı abonelik (Starter/Growth/Enterprise), kapsam (rakip sayısı + tarihsel ay limiti) gating, AI sorgu kotası, sesli sohbet (yalnızca Enterprise), 3 ödeme sağlayıcısı (Stripe/iyzico/Banka), makbuz modu (şirketsiz başlangıç) → e-fatura geçişi, kullanım sayaçları, anomali tespiti ve "İlk Ay ₺1" promosyon mimarisini tanımlar. Yeni feature, fiyat değişimi, plan ekleme veya provider entegrasyonu yapılırken bu doküman tek otoritedir. Hiçbir yerde "haftalık rapor" gibi TÜİK aylık ritmiyle çelişen vaatler kullanılmaz.
---

# ABONELİK VE ÖDEME ANAYASASI

> Bu doküman platformun ticari katmanını tanımlar: **kim ne görür, kim ne öder, ne zaman aktive olur, AI'ı ve sesli sohbeti nasıl kullanır, faturayı nasıl alır.**

İlgili eş anayasalar:
- `../traktor_anayasasi/SKILL.md`
- `../marka-sekme-deneyim-anayasasi/SKILL.md`
- `../turkce-karakter-anayasasi/SKILL.md`
- `../guvenlik-anayasasi/SKILL.md` (ödeme/webhook/üretim tespiti güvenliği)
- `../kimlik-dogrulama-anayasasi/SKILL.md` (kayıt `pending` abonelik açar)

---

## 1. ÜÇ KATMANLI PLAN MİMARİSİ (FİNAL)

| Plan | Slug | Tier | Aylık | Yıllık | Persona | Kapsam |
|------|------|------|-------|--------|---------|--------|
| **Starter** | `starter` | 1 | $29 | $290 | Bayi, danışman, pazarı izleyen | Yüzeysel: genel pano, harita, marka/HP özeti, model kataloğu, son 12 ay, export yok, 1 kullanıcı |
| **Growth** | `growth` | 2 | $149 | $1.490 | Marka pazarlama / strateji | + il, HP detay, satış analizi, 5 rakip, karşılaştırmalar, son 36 ay, sınırsız export, **yazılı AI 100 soru/ay**, 5 kullanıcı |
| **Enterprise** | `enterprise` | 3 | $499 | $4.990 | Marka GM, distribütör grup CFO | + **sesli sohbet (yalnızca bu pakette)**, sınırsız rakip, tüm geçmiş, sınırsız yazılı AI, API 10K/ay, 25 kullanıcı |

Fiyatlar **ABD doları (USD)** cinsindendir (2026-12 revizyonu; önceki TRY fiyatlar ₺990/₺2.990/₺9.990 idi).
**KDV gösterimi:** USD fiyatların KDV dahil mi hariç mi sergileneceği sahibin kararını bekliyor (TRY döneminde KDV dahil sergileniyordu).
Yıllık plan = aylık × 10 (2 ay hediye).
Mevcut Stripe abonelikleri kendi eski fiyatıyla yenilenir (checkout satır içi `price_data` kullanır); yeni fiyat yalnızca yeni ödemelerde geçerlidir.
Referans (2026-12): Similarweb Starter $149/ay, Professional $399/ay; Semrush Pro $139,95, Guru $249,95, Business $499,95/ay; Statista Starter $199, Personal $649, Professional $1.399.

### 1.1 Plan Limit Şeması (`plan_limits` JSONB)
```json
{ "max_rivals": 5, "history_months": 36, "ai_queries_monthly": 50,
  "export_rows_monthly": -1, "api_requests_monthly": 0 }
```
- `-1` = sınırsız
- `0` = pakette yok
- Pozitif sayı = aylık limit

---

## 2. FEATURE KEY VE KAPSAM GATING (İKİ KATMANLI)

### 2.1 Feature Keys (özellik var/yok)
- `dashboard_basic`, `map_basic`, `historical_basic`, `brand_summary`, `hp_segment_basic`, `model_catalog` (Starter)
- `province_basic`, `hp_segment_detail`, `sales_analysis`, `competitor_analysis`, `brand_compare`, `model_compare`, `province_top_brand`, `model_region_analysis`, `media_watch`, `export_basic`, `weather_data`, `tarmakbir_view`, `historical_extended`, `ai_insights_limited` (Growth)
- `voice_assistant`, `ai_insights`, `ai_forecast`, `ai_brief`, `automation_roadmap`, `priority_support`, `api_access`, `custom_reports`, `scheduled_exports`, `historical_full`, `unlimited_competitors`, `province_diff_alerts` (Enterprise)

Sesli sohbet uçları (`/api/voice/*`) `requireFeature('voice_assistant')` ile korunur; yazılı AI anahtarı (`ai_insights*`) sesli sohbet için yetmez. Yönetici her şeyi görür; paket önizlemesindeyse önizlenen paketin anahtarlarına göre davranılır.
Önyüz sayfa kapıları (`PAGE_FEATURE_GATES`): `province`→`province_basic`, `sales`→`sales_analysis`, `regional-index`→`province_top_brand`, `tarmakbir*`→`tarmakbir_view`, `voice`→`voice_assistant`.

Cumulative: Growth = Starter + Growth, Enterprise = Starter + Growth + Enterprise.

### 2.2 Backend Middleware Çifti
```js
// Özellik gate (var/yok)
app.get('/api/sales/brand-compare', authMiddleware, requireFeature('brand_compare'), handler);

// Kullanım gate (kota)
app.get('/api/insights', authMiddleware,
    requireFeature('ai_insights', 'ai_insights_limited'),  // Growth ya da Enterprise
    requireAiQuota(),                                       // aylık 50 / sınırsız (fair-use)
    handler
);
```

### 2.3 Yetki Kuralı: kim "abone" sayılır (KRİTİK)
- **Yalnızca `active` veya `trialing` durumunda ve dönemi dolmamış** (`current_period_end` NULL ya da gelecekte) abonelik özellik kapısı (`requireFeature`) ve plan limitleri (`getPlanLimits`) için yetki verir (`getUserActiveSubscription`, `isSubscriptionEntitled` — `server.js`).
- **`pending`** (ödemesi onaylanmamış) abonelik **kısıtlıdır**: tüm limitler 0, özellik kapısı kapalı (`402 NO_ACTIVE_SUBSCRIPTION`). Yalnızca görüntüleme/yönetim yolları (`/api/subscription`, `/api/me/features`, ödeme/iptal) pending'i görür (`getUserSubscriptionAnyStatus`); bu sonuç **yetki kararında kullanılmaz**.
- Süresi dolmuş `active`, `cancelled`, `past_due`: limitler 0, kapı kapalı. Admin rolü plan sınırından muaftır (superuser preview planı hariç).
- **Plan değişiminde mevcut erişim korunur:** entitled aboneliği olan kullanıcı plan değiştirmek için checkout başlatınca abonelik satırı DEĞİŞMEZ; erişim eski planla sürer, bekleyen değişiklik yalnızca `payments` kaydında tutulur (`/api/subscription` yanıtında `pending_change`). Ödeme onaylanınca (webhook / banka onayı) plan değişir. Entitled olmayanlar için `pending` abonelik oluşturulur/güncellenir. `POST /api/billing/change-plan` aynı checkout işleyicisini çağırır.
- Testler: `tests/subscription-limits.test.js`, `tests/billing-plan-change.test.js`, `tests/billing-change-plan.test.js`.

### 2.4 AI Kotası (`requireAiQuota`) — FAIL-CLOSED, ATOMİK
- Admin muaftır. Diğerleri için `ai_queries_monthly`: `0`/tanımsız/NaN/`< -1` → **`402 AI_NOT_INCLUDED`**; pozitif → aylık kota; `-1` → sınırsız (fair-use).
- Pozitif limitte kota, handler çalışmadan **tek SQL ile atomik rezerve edilir** (`INSERT ... ON CONFLICT DO UPDATE ... WHERE ai_queries_count < limit`): eşzamanlı istekler limiti aşamaz. Limit dolunca **`429 AI_QUOTA_EXCEEDED`** (`used`, `limit`, `upgrade_url` ile). Dönem anahtarı ayın ilk günüdür (ay başında sıfırlanır).
- Handler başarılı biçimde `recordAiUsage(..., req)` çağırırsa rezervasyon kalıcılaşır (sayaç ikinci kez artmaz; yalnızca token + `ai_usage_log`). Çağrılmadan biterse (LLM hatası, doğrulama hatası, bağlantı kopması) rezervasyon **iade edilir**. Yeni AI ucu `requireAiQuota()` + `recordAiUsage(userId, feature, model, in, out, req)` kullanır; tüm AI uçları (`/api/ai/analyze`, `/api/insights`, `/api/forecast/executive`, medya brief/çeviri vb.) sayılır.
- Kota doğrulanamazsa (DB hatası) **fail-closed: `503 AI_QUOTA_UNAVAILABLE`**, LLM çağrılmaz.
- Test: `tests/ai-quota.test.js`.

### 2.5 Fair-Use Mantığı
- Enterprise'da AI sorgu sınırsız ama **24 saatte 200 sorgu üstü throttle** (`429 AI_FAIR_USE_THROTTLE`).
- Growth'ta aylık 50 sorgu, dolarsa `429 AI_QUOTA_EXCEEDED` → kullanıcı Enterprise'a yükseltir (eski dokümandaki `402 AI_QUOTA_EXHAUSTED` **kullanılmıyor**).
- Frontend'de %80'de uyarı (`buildUsageWarnings`), %100'de "Yükselt" CTA'sı.

---

### 2.6 Kurumsal sözleşme (organization) yetkilendirmesi
- Kaynak: `src/lib/org-entitlements.js` (tek doğru kaynak). `getUserActiveSubscription` (`server.js`) önce kullanıcının kurum üyeliğine bakar; üyelik geçerliyse kişisel aboneliğe bakılmaz. Kurum sözleşmesi kişisel kartlı aboneliğe önceliklidir.
- **Geçerli kurum**: `status IN ('trial','active')` VE (`contract_start` boş veya bugünden önce) VE (`contract_end` boş veya **bugün dahil** ileride). Sözleşme bitince erişim kendiliğinden kapanır (zamanlanmış iş yok); kişisel abonelik silinmez.
- **Türetilmiş abonelik**: `source: 'organization'`, `id: null`, `status: 'active'`, `cancel_at_period_end: false`; dönem = sözleşme tarihleri (bitiş günü 23:59:59).
- **Özellikler**: `plan.feature_keys ∪ feature_overrides.add − feature_overrides.remove`. **Limitler**: `{...plan_limits, ...limit_overrides}` (yalnızca sayısal değerler; `-1` = sınırsız). `getPlanLimits` kurum aboneliğinde bu nesneyi doğrudan kullanır.
- **Küresel kapatma**: `requireFeature`, admin olmayan kullanıcı için, istenen anahtarların **tamamı** kapalıysa `403 FEATURE_DISABLED`. `/api/subscription` yanıtındaki `feature_keys` kapalı anahtarları içermez. Kapalı liste 30 sn önbellekte tutulur; `invalidateFeatureFlagCache()` ile hemen temizlenir.
- **Kartla işlem yok**: kurum kaynaklı abonelikte `/api/billing/checkout`, `/api/billing/change-plan` ve `/api/billing/cancel` → `409 ORG_MANAGED`.
- Testler: `tests/organizations.test.js` (5, 6, 7 ve 8 numaralı testler).

---

## 3. ÜÇ ÖDEME SAĞLAYICISI

| Sağlayıcı | Code | Aktivasyon | Webhook |
|-----------|------|------------|---------|
| **Stripe** | `stripe` | Anında | `/api/billing/webhook/stripe` (HMAC-SHA256) |
| **iyzico** | `iyzico` | Anında | `/api/billing/webhook/iyzico` (HMAC-SHA256 + base64) |
| **Banka Havalesi** | `bank_transfer` | Manuel onay | Yok — admin onaylar |

Her provider `billing/providers.js`'te ortak arabirimle soyutlandı: `createCheckout`, `verifyWebhook`, `parseWebhookEvent`. Anahtar yoksa otomatik **MOCK MODE**.

### 3.1 Aktivasyon ve mock ödeme kuralları (KRİTİK)
- Abonelik **YALNIZCA** (a) imzalı sağlayıcı webhook'u veya (b) admin onaylı banka havalesi (`POST /api/billing/bank-confirm`, `adminOnly`) ile `active` olur. Ödeme kaydı (`payments`) yalnızca onaylanan kayıt için `completed` olur; webhook/banka onayı bekleyen ödemeyi önce sağlayıcı referansıyla, yoksa aynı plan+dönemle bulur.
- **Mock (sahte) ödeme** yalnızca geliştirme ortamında veya açıkça `ALLOW_MOCK_BILLING=1` ile çalışır. Üretimde (bkz. `isProduction()`) mock sağlayıcı `503` verir; Stripe/iyzico anahtarları tanımlı değilse üretimde kart ödemesi `503`, **banka havalesi çalışır**. Üretimde mock webhook da reddedilir.
- `/billing/success` dönüş sayfası **asla** sorgu parametresiyle (plan/dönem) aktive etmez; yalnızca mock modda ve yalnızca oturumdaki kullanıcının kendi bekleyen ödemesi için çalışır (plan/dönem ödeme kaydından okunur). Üretimde yalnızca `/?page=subscription&billing=processing`'e yönlendirir.
- `POST /api/billing/webhook/stripe` (ham gövde, `Stripe-Signature` HMAC-SHA256 + zaman damgası, `STRIPE_WEBHOOK_SECRET`) ve `POST /api/billing/webhook/iyzico` (`IYZICO_SECRET_KEY` HMAC) imza doğrulamasından geçmeden hiçbir şey yapmaz.
- `GET /billing/bank-info` parametreleri kaçışlar (XSS regresyonu). Test: `tests/billing-security.test.js`.

---

## 4. ŞİRKETSİZ BAŞLANGIÇ → E-FATURA YOL HARİTASI

### 4.1 Aşama 1: Makbuz Modu (şu an)
- `invoices.invoice_type = 'receipt'`
- `invoices.is_legal_invoice = false`
- `invoices.legal_invoice_pending = true`
- Ödeme başarılı olduğunda Iyzico/Stripe panelinden gelir izlenir, vergi dairesi de oradan görür.
- Kullanıcıya **"makbuz/dekont"** PDF gönderilir; sözleşmede *"Geçici dönemde resmi fatura yerine ödeme belgesi düzenlenir"* maddesi.

### 4.2 Aşama 2: Şahıs/Limited Şirket Açılışı (1-3 ay)
- Şahıs şirketi (~₺3.000) veya LTD ŞTİ (~₺5.000-8.000) kurulumu.
- Mali Mühür (~₺400/yıl) + GİB Portal kayıt.
- E-Arşiv Fatura (yıllık brüt ≥ ₺1M zorunlu, altında gönüllü).

### 4.3 Aşama 3: Toplu Geçmiş Faturalama
Şirket kurulduğunda admin endpoint `POST /api/admin/billing/legalize-pending` ile bekleyen `receipt`'ler resmi e-arşiv faturasına çevrilir.

### 4.4 Kod Hazırlığı
- `legal/einvoice-stub.js` interface'i bekliyor (boş impl).
- Mali müşavir/entegratör seçimi yapıldığında sadece bu dosya doldurulur (Logo, Mikro, eFatura.com.tr, vb.).

### 4.5 Fatura Adresi Snapshot
Her ödeme anında müşterinin VKN/Vergi Dairesi/Adres bilgileri `invoices` satırına **snapshot** olarak yazılır. Sonradan adres değişse bile geçmiş fatura kayıtları doğru kalır.

---

## 5. WHATSAPP KANALI — KALDIRILDI (2026-12)

WhatsApp sorgu kanalı uygulamadan kaldırıldı: webhook, n8n sorgu ucu, telefon yönetimi uçları, admin onay kuyruğu ve `whatsapp_query` özellik bayrağı silindi. `whatsapp_phones` tablosu ve kayıtları veri kaybı olmasın diye veritabanında bırakıldı; uygulama artık okumaz. Verinizle konuşma ihtiyacı Enterprise paketindeki sesli sohbetle karşılanır.

---

## 6. RAKİP SEÇİMİ (Growth: 5 / Enterprise: sınırsız)

Subscription'a `rivals_selection JSONB` eklendi. `[brand_id, brand_id, ...]`.

### 6.1 Endpoint
- `GET /api/billing/rivals` — seçili rakipler + max_rivals + tüm marka listesi
- `PUT /api/billing/rivals` — yeni seçim (max_rivals aşılırsa 400)

### 6.2 UI
Subscription sayfasında **"Rakip Seçimi"** sekmesinde marka çoklu seçim. Growth'ta 5/5 dolduktan sonra yeni seçim grileşir.

### 6.3 Backend Kullanım
Marka karşılaştırma, medya radarı gibi sayfalarda yalnızca `rivals_selection` içindeki markalar listelenir. Enterprise (-1) tüm markaları görür.

---

## 7. KULLANIM SAYAÇLARI (`usage_meters`)

| Sayaç | Birim | Reset | Limit Yeri |
|-------|-------|-------|------------|
| `ai_queries_count` | sorgu | aylık (1. günü) | `plan_limits.ai_queries_monthly` |
| `ai_tokens_used` | token | aylık | analitik (limit yok) |
| `export_rows_count` | satır | aylık | `plan_limits.export_rows_monthly` |
| `api_request_count` | istek | aylık | `plan_limits.api_requests_monthly` |
| `anomaly_flags` | sayı | aylık | sadece izleme |

Sayaçlar `getCurrentMonthMeter(userId)` upsert pattern'i ile her API çağrısında güvenle güncellenir.

---

## 8. ANOMALİ TESPİTİ (KOPYALAMA RİSKİ) — PLANLANAN, KODDA DOĞRULANMADI

> Bu bölümdeki `usage_anomalies` kayıtları ve sinyaller için sunucu kodunda (`server.js`, `src/`) uygulama bulunamadı; tasarım hedefi olarak okunmalıdır.

### 8.1 İzlenen Sinyaller
- 1 saatte 100+ farklı sayfa açma → `anomaly_type = 'page_burst'`
- 5 dakikada 50+ API çağrısı → `anomaly_type = 'api_spike'`
- Aynı IP'den birden fazla hesap → `anomaly_type = 'duplicate_ip'`
- Headless browser user-agent → `anomaly_type = 'bot_signature'`

`usage_anomalies` tablosuna kayıt + admin'e e-posta. Admin paneli flag'leri inceler, gerekirse aboneliği askıya alır.

### 8.2 Frontend Önlemleri
- Premium grafik kartlarında `user-select: none`, sağ tık devre dışı.
- Export çıktılarına otomatik watermark (kullanıcı email + zaman damgası, en alt satıra).
- Telif Beyanı: kayıt sırasında "Tüm raporlar telif kapsamında, ihlal halinde ₺50.000 cezai şart" onayı zorunlu.

---

## 9. "İLK AY ₺1" PROMOSYONU (TRIAL YERİNE) — PLANLANAN, KODDA DOĞRULANMADI

> `first_month_promo_price` için `server.js`/`src/`/`billing/` içinde kullanım bulunamadı; tasarım hedefidir.

Trial kopyalama riski getirdiği için kullanılmıyor. Yerine:

### 9.1 Akış
1. Kullanıcı kart bilgisini girer (Iyzico/Stripe).
2. İlk ay sadece ₺1 çekilir (`subscriptions.first_month_promo_price = 1.00`).
3. 7 gün içinde iptal hakkı (para iade).
4. 31. günde tam ücret çekilir.

### 9.2 Avantaj
- Kart kaydı zorunluluğu botları kovar.
- Anlık kazıma riski düşer.
- Dönüşüm oranı klasik trial'a yakın (~3-4x baseline).

### 9.3 Backend
```js
const first_month = req.body.use_promo ? 1.00 : null;
INSERT INTO subscriptions (..., first_month_promo_price) VALUES (..., $X)
```
İlk fatura kesilirken `first_month_promo_price` kontrolü yapılır.

---

## 10. STATUS MAKİNESİ

```
[none]
   ↓ signup
[pending] ──payment_success──→ [active]
                                    ↓ cancel
                              [active+cancel_at_period_end]
                                    ↓ period_end
                              [cancelled]

(Yetki yalnızca active/trialing + süresi dolmamış durumda geçerlidir; bkz. §2.3. `pending` kısıtlıdır.)

[active] ──payment_failed──→ [past_due] ──retry_success──→ [active]
                                          ──retry_fail (60d)──→ [cancelled]
```

- ~~Enterprise için `invoice_pending` ara durumu~~ **kodda doğrulanmadı / uygulanmıyor**: havale onaylanana kadar abonelik `pending` (kısıtlı) kalır; plan değişiminde mevcut aktif erişim korunur (§2.3).

---

## 11. UI / UX STANDARTLARI

### 11.1 Subscription Sayfası
- **Kullanım Kartı** (üstte): AI/export/API sayaçları, kritik durumda kırmızı.
- **3 Plan Kartı**: Growth ortada **EN POPÜLER** rozetiyle, Starter solda, Enterprise sağda.
- **Period Switch**: aylık ↔ yıllık (yaklaşık 2,4 ay hediye notu).
- **Provider Seçimi**: Stripe / iyzico / Banka — `is-mock` flag'iyle sandbox göstergesi.
- **Fatura Geçmişi**: makbuz/e-arşiv tipi etiketi, "Yasal fatura bekliyor" rozeti.

### 11.2 Paywall Overlay
- Premium sayfaya yetkisiz girişte tam ekran (`paywall-overlay`).
- "Paketi yükselt" → subscription tab'ına gönderir.

### 11.3 AI Kota Uyarıları
- %80'de pasif uyarı (sarı bant)
- %100'de aktif paywall + "Enterprise'a yükselt" CTA'sı

---

## 12. ENDPOINT ENVANTERİ

| Endpoint | Metod | Yetki | Amaç |
|----------|-------|-------|------|
| `/api/plans` | GET | public | Aktif planlar |
| `/api/subscription` | GET | auth | Mevcut abonelik |
| `/api/me/features` | GET | auth | Frontend gating cache |
| `/api/billing/usage` | GET | auth | Aylık sayaçlar + uyarılar |
| `/api/billing/payment-providers` | GET | public | 3 sağlayıcı |
| `/api/billing/checkout` | POST | auth | Ödeme başlat (entitled aboneliği değiştirmez) |
| `/api/billing/change-plan` | POST | auth | Plan değişimi (checkout'a delege) |
| `/api/billing/cancel` | POST | auth | Dönem sonunda iptal |
| `/api/billing/invoices` | GET | auth | Fatura geçmişi |
| `/api/billing/rivals` | GET / PUT | auth | Rakip seçimi yönetimi |
| `/api/billing/webhook/stripe` | POST | imza | Stripe |
| `/api/billing/webhook/iyzico` | POST | imza | iyzico |
| `/api/billing/bank-confirm` | POST | adminOnly | Havale onay |
| `/api/billing/bank-pending` | GET | adminOnly | Bekleyen havaleler |
| `/api/auth/signup` | POST | public | Hesap (davet kodu zorunlu) + (plan varsa) pending abonelik |

---

## 13. TÜİK VERİ RİTMİYLE UYUM (DEĞİŞMEZ KURAL)

❌ **YASAK**: "Haftalık rapor", "Daily insights", "Anlık güncelleme"
✅ **DOĞRU**: "Aylık tescil verisi (T+15 gün)", "Yeni dönem yayımlandığında push bildirim", "Aylık AI yönetici brifi"

İstisna: **Medya Radarı** günlük güncellenir (bu TÜİK değil, n8n medya tarama).

---

## 14. CHECKLIST: YENİ PREMIUM ÖZELLİK EKLEME

- [ ] `seed-data.js` → uygun katmanın `PLAN_FEATURE_CATALOG`'una eklendi
- [ ] Limit gerekli mi? `PLAN_LIMITS`'a sayısal limit eklendi
- [ ] Backend endpoint `requireFeature(...)` + (gerekiyorsa) `requireAiQuota()` ile sarmalandı
- [ ] Frontend `PAGE_FEATURE_GATES` haritası güncellendi
- [ ] Plan kartı features listesinde Türkçe açıklama
- [ ] Kullanım sayacı için `usage_meters`'da kolon var mı / artırılıyor mu?
- [ ] Anomali sinyali oluşturuyor mu? (örn. yeni endpoint'te abuse riski varsa `anomaly_flags`)
- [ ] `npm run lint:syntax`, `npm run lint:undef`, `npm test` (DB'li) geçti
- [ ] Yetki kararı `getUserActiveSubscription`/`requireFeature` ile mi (pending'e yetki verilmiyor)?
- [ ] AI ucu `requireAiQuota()` + `recordAiUsage(..., req)` kullanıyor mu?
- [ ] Lokal test: Starter / Growth / Enterprise kullanıcılarla manuel deneme
- [ ] Paywall overlay yetkisiz kullanıcıya gösteriliyor

---

## 15. SAYISAL TARGET (FİNANSÇI BAKIŞI)

İlk 6 ay hedef portföy:
- 100 Starter → $2.900 MRR
- 50 Growth → $7.450 MRR
- 10 Enterprise → $4.990 MRR
- **Toplam: ~$15.340 MRR** = ~$184K ARR

Maliyet kalemleri:
- Iyzico/Stripe komisyonu: %2,5-3,5
- AI token (Groq): aylık ~₺3K-8K (Enterprise sayısına bağlı)
- Railway/sunucu: aylık ~₺2K-5K
- Mali müşavir + KDV: aylık ~₺3K

**Net marj hedefi: %75-82** (SaaS sektör ortalaması).

---

## 16. SON SÖZ

Bir kullanıcı abone olduğunda:
1. **Hangi plana abone olduğunu** banner üst sağ ve subscription sayfasında görür.
2. **Bu ay ne kadar kullandığını** kullanım kartında görür.
3. **Bir sonraki adımın** ne olduğunu (Yükselt / Token al / WA hat ekle) önerilerde görür.

Bu üçü net cevaplanamıyorsa abonelik akışı eksiktir.
