# Değişiklik Günlüğü

## Aralık 2026 — telefondan kullanım

### 13 Aralık 2026 — Sesli sohbetteki görseli e-posta ve WhatsApp ile gönderme
- Ekrandaki tablo, grafik, harita ya da büyük rakamın sağ üstünde "Gönder" düğmesi: kendi e-postama, başka bir adrese (adres ekrana yazılır) ya da WhatsApp ile. Asistana sesle de söylenebilir ("bunu bana mail at", "WhatsApp'tan gönder"): yeni `send_visual` aracı tarayıcıda çalışır, gönderme panelini açar. Adres ve telefon numarası sesle alınmaz.
- Tarayıcı görselin resmini (PNG, gerekirse JPEG) kendisi çizer; sunucu yalnızca kendi ürettiği ve kullanıcıya imzaladığı görsel tarifini kabul eder (`JWT_SECRET`'tan türeyen HMAC), sahte rakamlı görsel gönderilemez.
- Paylaşım 30 gün açık kalan, tahmin edilemez bir bağlantıyla saklanır (migration 021: `visual_shares`, `visual_share_sends`): `/paylasim/:token` sayfası arama motorlarına kapalı, oturum istemez; resim `/paylasim/:token/gorsel`.
- E-posta mevcut posta altyapısıyla (Brevo API ya da SMTP) gider: resim ek olarak, altında tablo ve "Çevrimiçi görüntüle" bağlantısı. Başka adrese giden postada yanıt adresi gönderenin adresidir. Mailer'a ek dosya ve `replyTo` desteği eklendi. Posta ayarlı değilse kullanıcıya "e-posta gönderimi henüz ayarlı değil" denir (503 `MAIL_NOT_CONFIGURED`).
- WhatsApp: kaldırılan WhatsApp Business entegrasyonu geri getirilmedi; WhatsApp numarasız bir paylaşım bağlantısıyla (`wa.me/?text=`) açılır, kişi alıcıyı WhatsApp'ta kendisi seçer. Telefonda tarayıcı destekliyorsa resim dosyası doğrudan paylaşılır.
- Sınırlar: dakikada 10 paylaşım ve 5 e-posta, günde 100 paylaşım ve 20 e-posta (kullanıcı başına). Yalnızca `voice_assistant` (Enterprise) özelliği olanlar kullanabilir.

### 12 Aralık 2026 — WhatsApp kaldırıldı, paketler ABD dolarıyla yeniden kuruldu, tanıtım sayfası yenilendi
- WhatsApp kanalı uygulamadan kaldırıldı: `/api/public/whatsapp/webhook`, n8n sorgu ucu `/api/public/assistant/sales-query`, `/api/billing/whatsapp*`, `/api/admin/whatsapp-phones*`, ayarlardaki numara onay kartı, yönetim panosundaki WhatsApp sayacı, n8n servisindeki WhatsApp iş akışlarının otomatik içe aktarılması ve `whatsapp_query` özellik bayrağı (migration 020). `whatsapp_phones` tablosu veri kaybı olmasın diye silinmedi; uygulama artık okumaz.
- Paketler (fiyatlar USD, yıllık = 10 ay): Starter $29 / $290 (yüzeysel: genel pano, harita, marka ve HP özeti, model kataloğu, son 12 ay, 1 kullanıcı); Growth $149 / $1.490 (il, HP detay, satış, rakip, karşılaştırmalar, medya, iklim, sınırsız dışa aktarma, son 36 ay, yazılı yapay zekâ ayda 100 soru, 5 kullanıcı); Enterprise $499 / $4.990 (sesli sohbet, sınırsız yazılı yapay zekâ, sınırsız rakip, tüm geçmiş, API, 25 kullanıcı). Plan satırları açılışta `seed-data.js`'ten güncellenir.
- Sesli sohbet yalnızca Enterprise: `/api/voice/*` artık `voice_assistant` özelliğini ister (yazılı yapay zekâ anahtarı yetmez). Önyüzde sesli giriş noktaları görünür kalır ama Enterprise olmayanlara "Sesli sohbet Enterprise paketinde" kilidi gösterilir; açılış küresi yerine ana sayfa açılır. Yönetici her şeyi görür; paket önizlemesindeyse önizlenen pakete göre davranılır.
- Starter'da kilitlenen sayfalar: İl analizi, Satış analizi, Bölgesel mekanizasyon, TARMAKBİR. Kilit ekranı gereken paketi (Growth / Enterprise) söyler.
- Tutarlar para birimine göre gösterilir (`formatMoney`): yeni ödemeler USD, eski TRY faturalar kendi para birimiyle.
- Tanıtım sayfası (`/`) yenilendi: bölünmüş kahraman alanı ve sesli sohbet örneği, "Sesli sohbet" vitrini, aylık/yıllık fiyat seçici, paket karşılaştırma tablosu; WhatsApp kartı kaldırıldı. Giriş sayfasındaki paket önizlemesi de yeni paketlere göre güncellendi.

### 12 Aralık 2026 — Sesli görüşmede görsel çıkmama düzeltmesi, sekmeli görünüm
- Sorun: satış sıralaması sorulunca model çoğu zaman genel veri aracını (`query_app_data`) çağırıyordu; bu araç görsel üretmediği için sesli cevap geliyor, ekranda tablo, grafik ya da harita açılmıyordu. Eski (yazılı) sesli yol da hiç görsel göndermiyordu.
- Genel veri aracının tarifi daraltıldı: yalnız fiyat, ciro, teknik özellik, bayi gibi konular; satış adedi, sıralama, pazar payı ve iller için `query_sales` kullanılır. Canlı görüşme talimatına da yazıldı.
- Model yine genel aracı seçse bile sunucu soruyu okur, satış sorusuysa (ör. "Konya ili marka sıralaması") aynı süzgeçle satış sorgusunu çalıştırıp görseli kendisi ekler. `/api/voice/ask` cevabı da artık `visual` taşır.
- Bir istekte birden çok görsel: `views` (grafik, tablo, harita) sorudaki sırayla gelir; ekranda üstte sekmeler, sağa-sola kaydırınca sıradaki görünüm. Tek il için harita Türkiye haritasında o ili vurgular, altında ilk 5 marka; ilçe verisi olmadığı için ilçe dağılımı gösterilmez.
- `hide_visual` aracına isteğe bağlı `reason` parametresi eklendi (boş şema reddedilebiliyordu).
- Tarayıcı konsoluna `[görsel]` satırları yazılır: her araç çağrısı, cevapta görsel olup olmadığı, ekranın açılıp açılmadığı ve hata varsa nedeni.

### 12 Aralık 2026 — Sesli görüşmede tam ekran tablo, grafik ve il haritası
- Asistan satış verisine baktığında, istenen bilgi görüşmenin üstünde tam ekran açılır: sıralama çubuk grafik, aylar/yıllar çizgi grafik, iller Türkiye il haritası (koyuluk satışa göre, ilk 5 il listesiyle), istenince tablo, tek rakam büyük sayı. Başlıkta konu, dönem, toplam, pazar payı ve geçen yıla göre değişim. Görüşme altta sürer; üst çubukta küçük küre ve "Dinliyorum / Konuşuyorum" yazısı görünür.
- Rapor şablonları (uygulamanın rapor sayfalarına göre): pazar payı, en çok satan modeller, il haritası, aylık gidişat (son 12 ay), yıllık gidişat, beygir grupları, marka karşılaştırma, bölgeler, çekiş, geçen yılla karşılaştırma, tablo. Model soruya uyan şablonu seçer; şablon kırılımı ve varsayılan satır sayısını belirler, ekranda yalnız sorulan kadar satır çıkar.
- Kapatma: "Kapat" düğmesi, üst çubuktan aşağı kaydırma ya da Esc; asistan da istenince ya da konu değişince kapatır (`hide_visual` aracı, tarayıcıda çalışır, bekleme sözü çalmaz). Görüşme bitince ekran kapanır.
- Görsel tarifi `/api/voice/live/tool` cevabında `visual` olarak gelir; model görmez, söylenen metin değişmez. Grafikler uygulamadaki Chart.js ile, harita `tr-cities.json` ile çizilir; yeni bağımlılık yok.

### 12 Aralık 2026 — Diğer marka adları da yazıldığı gibi okunur
- İngilizce söylenişi ya da İngilizce harf adlarını taklit eden başlangıç okunuşları yazıldığı gibi Türkçe oldu (migration 019): NEW HOLLAND "Nyu Holland" → "Nev Holland", JOHN DEERE "Con Dir" → "Jon Dere", CASE IH "Keys Ay Eyç" → "Kase ı he", McCORMICK "Mek Kormik" → "Mak Kormik", LS TRAKTÖR "El Es Traktör" → "Le Se Traktör", IH "Ay Eyç" → "ı he". Yalnızca panelden değiştirilmemiş başlangıç kayıtları güncellenir.
- Almanca ve İtalyanca adların yerleşik okunuşları (Doyç Far, Fent, Ştayr, Lamborgini …) ve Türkçe harf adları (MF = Me Fe) aynı kaldı. Hepsi yönetim panelindeki Yapay Zekâ Araçları sayfasından düzenlenebilir.

### 12 Aralık 2026 — Marka adları yazıldığı gibi, Türkçe okunur
- MASSEY FERGUSON'un başlangıç okunuşu İngilizce söylenişi taklit ediyordu ("Mesi Fırgısın"). Türkiye'de söylendiği gibi "Masey Ferguson" oldu (migration 018). Yalnızca panelden değiştirilmemiş başlangıç kaydı güncellenir; panelde girilmiş okunuş korunur.
- Canlı görüşme talimatı: marka adları yazıldığı gibi, harf harf Türkçe seslerle okunur, İngilizce söyleniş taklit edilmez. Model kodlarının Türkçe harf adlarıyla yazımı ("te de 5 110") değişmedi.
- Model araca markayı asıl yazımıyla ("Massey Ferguson") ya da sözlükteki okunuşla gönderse de sunucu tanır.
- Diğer başlangıç okunuşları (New Holland, John Deere …) şimdilik aynı; yönetim panelindeki Yapay Zekâ Araçları sayfasından düzenlenebilir.

### 12 Aralık 2026 — Canlı görüşmede bekleme sözleri, daha hızlı cevap, Türkçe yazımla marka adları
- Sessizlik kalmaz: model veri aracını çağırınca ya da söz bittikten ~1,4 sn sonra hâlâ ses yoksa uygulama, modelle aynı sesle (yönetimdeki Gemini sesi, varsayılan Sulafat) önceden seslendirilmiş kısa bir söz çalar: "Hemen bakıyorum.", "Bir saniye, rakamlara bakıyorum.", "Tamam, hemen kontrol ediyorum." Sorgu 3,5 sn'yi geçerse "Rakamları topluyorum, az kaldı." Modelin cevabı sözün arkasına sıralanır, üst üste binmez; model kendisi bir şey söylediyse söz çalınmaz. Sözler sunucuda bir kez seslendirilip bellekte tutulur (`GET /api/voice/live/fillers`); üretilemezse görüşme sözsüz sürer.
- Daha hızlı: model sözün bittiğini 0,8 yerine 0,5 sn sessizlikte anlar; veri aracının kullanım kaydı cevabı bekletmez; verideki en son dönem bir dakika önbellekte; satış sorgusunun toplam, sıralama ve geçen yıl karşılaştırması aynı anda çalışır; aynı süzgeçle sorulan soru 10 dakika veritabanına gitmez. Model kendi talimatında aracı hemen çağırır ve sonuçtan sonra ilk cümlede rakamı söyler.
- Ölçüm: her cevabın ilk sesinde tarayıcı konsoluna süreler yazılır (`[canlı görüşme] süre (ms)`: sözün bitişinden ilk sese, veri sorgusu süresi, sorgudan ilk sese, bekleme sözü çalındı mı); veri aracı cevabında `elapsed_ms` var.
- Türkçe okunuş: talimat yeterli olmadığı için model İngilizce yazımı artık hiç görmüyor. Sistem talimatında, araç açıklamalarında ve araç sonuçlarında okunuş sözlüğündeki adlar Türkçe yazımla ("MASSEY FERGUSON" → "Mesi Fırgısın", "NEW HOLLAND" → "Nyu Holland"), model kodlarının harfleri Türkçe harf adlarıyla geçer ("TD5.110" → "te de 5 110", "5050E" → "5050 e"). Model araca bu yazımla döndüğünde sunucu asıl adlara çevirir (marka sözlükten; model kodu bu görüşmede gönderilen yazılıştan ya da harf adlarından). "Sesli okunuş" ipucu satırı kaldırıldı. Sözlükte olmayan bir marka yine İngilizce okunursa yönetim panelinden okunuşu eklenir.

### 12 Aralık 2026 — Canlı görüşmede büyük yazılar ve Türkçe okunuş
- Görüşme ekranındaki durum yazıları kısaldı ve büyüdü (telefonda 26–38 piksel, beyaz, koyu gölgeli): "Dokunun ve konuşun", "Dinliyorum", "Düşünüyorum", "Bakıyorum", "Konuşuyorum", "Bağlanıyor…". Yeşil işaret "Mikrofon açık" oldu; uyarılar sarı ve daha büyük.
- Canlı görüşmede marka adları ve model kodları Türkçe aksanla söylenir. Sistem talimatına Türkçe harf adları (A = a, B = be, C = ce, H = he…) ve örnekler (TD5 = "te de beş") eklendi; yönetim panelindeki okunuş sözlüğü (ör. NEW HOLLAND = "Nyu Holland") de talimata girer, sözlükteki değişiklik bir sonraki görüşmede geçerli olur.
- Veri aracının sonucunda geçen sözlük terimleri ve model kodları için sona bir "Sesli okunuş" satırı eklenir (ör. `TD5.110 = "te de beş yüz on"`). Sonucun kendisi değişmez; adlarla yeniden sorgu yapılabilir.

### 12 Aralık 2026 — Asistan için sağlam satış sorgusu (beygir aralığı ve süzgeçler)
- "90–110 beygir arası satışlar" gibi sorular artık serbest metinden SQL üretmeye bırakılmıyor. Yeni `query_sales` aracı TÜİK tescil verisini teknik veriyle (motor gücü, çekiş, kullanım alanı, koruma) ve il tablosuyla birleştirip sayısal beygir aralığı, marka, model, il, bölge, dönem (ay, yıl, yılbaşından bugüne, son 12 ay, tüm yıllar), çekiş, kategori ve kabin süzgeçlerini birlikte uygular. Sonuç: toplam adet, pazar payı, geçen yılın aynı dönemi ve sıralama (marka, model, il, bölge, beygir grubu, çekiş, kategori, ay, yıl).
- Söylenen sayılar ("doksan ile yüz on beygir") anlaşılır; bariz yazım hataları düzeltilip cevapta söylenir ("1110 beygir" → 110 beygir; ters sınırlar yer değiştirir). Anlamlı yorum yoksa sorgu çalışmaz, asistan geri sorar. Veri yoksa cevap "VERİ YOK" ile başlar, bulunamayan marka/il/model ve verideki en son ay söylenir; beygir bilgisi eşleşmeyen satışlar ayrıca belirtilir.
- Araç canlı sesli görüşmede, yazılı/sesli sohbette (`/api/voice/ask`) ve beygir aralığı geçen sorularda web sohbeti, WhatsApp ve telefon asistanında (eski motordan önce) kullanılır. Fiyat, ciro ve teknik özellik soruları eski motorda kalır. Sorgular yalnız sabit SQL ve parametre kullanır; model yılı penceresi panodaki satış görünümüyle aynıdır.

### 12 Aralık 2026 — Canlı sesli görüşme (Gemini Live)
- Küreye bir kez dokununca görüşme açılır ve kapatılana kadar açık kalır: mikrofon sürekli dinler, konuşma bitince cevap hemen sesli başlar (her soruda kayıt, yazıya çevirme, cevap ve seslendirme zincirini beklemek yok). Kullanıcı konuşmaya başlayınca asistan susar.
- Kürenin altında açık durum yazısı (ör. "Sizi dinliyorum, konuşabilirsiniz", "Düşünüyorum…", "Verilere bakıyorum…", "Konuşuyorum, sözümü kesebilirsiniz"), yeşil "Mikrofon açık, görüşme sürüyor" işareti ve büyük kırmızı "Görüşmeyi bitir" düğmesi. Küreye yeniden dokunmak da görüşmeyi bitirir; bitince bağlantı, mikrofon ve ses tamamen kapanır. Ekran kilitlenince görüşme biter.
- Asistan açılışta kısaca selamlar ve nasıl konuşulacağını söyler; uzun sessizlikte (en çok iki kez) nazikçe yol gösterir, örnek soru önerir. Satış verileri sorularında uygulama verisi aracı sunucuda, kullanıcının kendi yetkisiyle çalışır (`POST /api/voice/live/tool`).
- Google anahtarı tarayıcıya gitmez: sunucu tek kullanımlık, kısa ömürlü bir jeton üretir (`POST /api/voice/live/session`), model jetona kilitlidir. CSP `connect-src` yalnızca `wss://generativelanguage.googleapis.com` ile genişletildi.
- Model sırası: `gemini-3.8-live`, bağlanamazsa `gemini-3.1-flash-live-preview`; `VOICE_LIVE_MODEL` ile öne alınabilir, `VOICE_LIVE=off` canlı görüşmeyi kapatır. Ses yönetimdeki Gemini sesidir (varsayılan Sulafat, kadın). Bağlantı koparsa oturum en çok üç kez kaldığı yerden sürdürülür.
- Canlı görüşme açılamazsa (Gemini anahtarı yok, kapalı, bağlantı kurulamadı) aynı ziyarette eski yönteme kendiliğinden dönülür. Görüşme başlangıcı ve her veri sorgusu günlük sınırda bir soru sayılır.

### 12 Aralık 2026 — Küre masaüstünde de açılış sayfası
- Uygulama her cihazda konuşma küresiyle açılır: masaüstünde de kenar çubuğu ve üst çubuk olmadan tam ekran, ortada yalnız küre. Sol üstteki küçük düğme uygulamanın geri kalanına götürür (masaüstünde Marka Merkezi ya da yöneticide genel pano, telefonda Özet).
- Eski sekmede ya da yer iminde kalan `#/brand-hub`, `#/dashboard` veya `#/mobile` adresi küreyi atlatmaz; başka bir sayfanın adresiyle (ör. ödeme dönüşü, yenileme) gelinirse o sayfa açılır. Sesli asistan paketi olmayan kullanıcı açılışta ana sayfaya gider.
- Firefox gibi tarayıcısında konuşma tanıma olmayanlar için: OpenAI ses anahtarı yoksa ve Gemini anahtarı varsa kayıt sunucuda Gemini ile yazıya çevrilir (`transcribeGemini`, düşünmesi kapalı `gemini-2.5-flash`). Kayıt konuşma bitince kendiliğinden durur (ses düştükten ~1,3 sn sonra); kürenin kıpırdaması mikrofon düzeyinden gelir.
- Testler: `tests/gemini-chat.test.js` (Gemini ile yazıya çevirme), `tests/voice-assistant.test.js` (Gemini'ye düşen sunucu tanıması).

### 12 Aralık 2026 — Açılışta canlı konuşma küresi, akıcı ses
- Telefonda ve ana ekrana eklenmiş uygulamada açılış sayfası sesli asistan: ekranın ortasında yalnız bir konuşma küresi ve altında kısa durum yazısı. Sol üstte uygulamanın geri kalanına (Özet ve menü) götüren küçük bir düğme var. Sesli asistan paketi olmayan kullanıcı açılışta Özet'e gider. Masaüstünün açılış sayfası değişmedi.
- Küre bulut gibi dönen ışıklardan oluşur ve sese tepki verir: konuşurken sesin düzeyine göre büyüyüp parlar (Android ve masaüstünde gerçek ses düzeyi, iPhone'da ve tarayıcı sesinde konuşma ritmi ve kelime sınırları), dinlerken sözleriniz tanındıkça kıpırdar, düşünürken mora döner ve hızlanır. Azaltılmış hareket tercihinde animasyon yok.
- Akıcı okuma: cevap cümle cümle parçalara bölünür (`splitSpeechChunks`), ilk cümlenin sesi sunucuda cevapla birlikte hazırlanmaya başlar (`/api/voice/ask` gövdesinde `speak: true`), her parça çalarken sıradaki indirilir (`/api/voice/speak` gövdesinde `part`). Böylece uzun cevabın tamamının seslendirilmesi beklenmez. Ortada bir parça alınamazsa kalan kısım tarayıcı sesiyle okunur. Ses isteği sınırı dakikada 40.
- Kadın sesi: Gemini'nin varsayılan sesi Sulafat (kadın, sıcak). Yönetim panelinde Gemini sesleri "kadın"/"erkek" diye işaretlenir, kadın sesleri önce listelenir. Tarayıcı sesine düşülürse dildeki kadın sesi (iPhone'da Yelda gibi) seçilir.
- Testler: `tests/speech-chunks.test.js`; `tests/voice-assistant.test.js` içinde parça parça seslendirme ve ilk parçanın önceden hazırlanması.

### 12 Aralık 2026 — Telefonda sesli görüşme ekranı ve Gemini cevap hatası
- "Asistan şu an yanıt veremiyor" düzeltmesi (Google Gemini): Gemini 2.5 ve sonrası düşünen modeller; düşünce jetonları `maxOutputTokens` sınırına dahil. 2048 sınırında model düşünürken sınırı doldurup konuşulacak metin döndürmüyor, ya da uzun düşünme tek çağrının 30 sn'sini aşıyordu. Artık düşünme kısılıyor (2.5 Pro: 512 jeton, 2.5 Flash/Flash-Lite: kapalı, Gemini 3 ve sonrası: `thinkingLevel: low`), sınır 8192, Gemini çağrısı 45 sn bekliyor. Model düşünme ayarını tanımazsa istek bir kez ayarsız tekrarlanır.
- Gemini araç turları bitince son turda araç çağrısı kapatılır (`functionCallingConfig: NONE`), model elindeki bilgiyle mutlaka cevap yazar. Boş yanıtta sebep (`finishReason`) yönetici bilgisinde görünür; güvenlik filtresi "yardımcı olamıyorum" cevabına döner. Düşünce jetonları kullanım sayacına eklenir.
- Telefonda sesli sohbet "görüşme" görünümünde açılır: ortada tek konuşma küresi, yazı alanı ve mesaj listesi yok. Küre dinlerken yeşil halkalar ve ses dalgası, düşünürken mor dönen ışık, konuşurken mavi nabız gösterir. Altında durum ve son söylenen ya da duyulan cümle, en altta kırmızı "Bitir" düğmesi.
- Görüşmede cevap her zaman sesli okunur ve okuma bitince kendiliğinden yeniden dinlenir; konuşurken küreye dokunmak sözünü kesip dinlemeye geçer. Kendiliğinden başlayan dinlemede sessizlik uyarı değil "Konuşmak için dokunun" olur. Ekran görüşme boyunca kararmaz (Wake Lock), dinleme başlarken telefon kısa titrer (Android).
- Mikrofon kullanılamayan tarayıcıda ya da paket kilidinde eski düzen (yazı alanı, "Paketleri gör") gösterilir. Masaüstü paneli ve sayfası değişmedi. Sesli soru isteği 100 sn bekler.
- Testler: `tests/gemini-chat.test.js` (düşünme ayarı, çıktı sınırı, son tur, boş yanıt, güvenlik filtresi, ayarsız tekrar, anahtarın sızmaması).

### 12 Aralık 2026 — Telefonda sesli sohbet, özet ekranı ve ana ekrana ekleme
- Telefon genişliğinde (767px ve altı) alttaki sekme çubuğu: Özet, Konuş (tek dokunuşta dinlemeye başlar), Menü (kenar çubuğunu açar). Üst çubuk her sayfada gizli olduğu için telefonda menüye ve mikrofona ulaşılamıyordu.
- Sesli sohbet telefonda tam ekran açılır: büyük mikrofon, sohbet geçmişi, "Okumayı durdur" düğmesi, yazarak sorma alanı. Geçmiş sekme kapanana kadar `sessionStorage`da kalır, çıkışta silinir.
- iPhone Safari ve Android Chrome: ses ve mikrofon dokunuş anında başlatılır (sessiz WAV ve boş cümleyle ses kilidi açılır, tek ses öğesi yeniden kullanılır). Ses çalınamazsa "hoparlöre dokunun" uyarısı. Mikrofon izni (iPhone ve Android için ayrı yol), https, internet yok, zaman aşımı ve sunucuya ulaşılamama için sade Türkçe uyarılar (`public/mobile.js`).
- Sesli soru isteği 15 sn yerine 75 sn, ses yazıya çevirme 45 sn bekler (`API.request` için `timeoutMs` seçeneği); yapay zekâ cevabı uzun sürünce boşuna "zaman aşımı" görülmüyordu.
- Yeni "Özet" sayfası (`#/mobile`, telefonda açılış sayfası) ve `GET /api/dashboard/mobile-summary`: son veri ayının toplam pazarı, önceki ay ve geçen yılın aynı ayına göre değişim, yılbaşından bugüne, ilk 5 marka (pay ve değişim), kullanıcının markası (sıra, pay, yılbaşından bugüne) ve 12 aylık eğilim. Kaynak `sales_view` (Toplam Pazar ile aynı model yılı kuralı).
- Masaüstünde banner'a mikrofon düğmesi eklendi (önceki üst çubuk mikrofonu görünmüyordu).
- PWA: `manifest.webmanifest`, 192/512 ve maskable ikonlar, Apple ana ekran ikonu ve meta etiketleri; "Sesli sohbet" ve "Özet" kısayolları. Service worker yok.
- Testler: `tests/mobile-summary.test.js` (hesap ve uç nokta), `tests/mobile-kit.test.js` (yardımcılar, manifest, sayfa iskeleti).

## Aralık 2026 — aylık TÜİK verisi aktarımı

### 12 Aralık 2026 — Yüklenmiş ayın korunması, kayıt kayıt düzeltme ve geri alma
- Daha önce yüklenmiş bir ay (panelden ya da eski toplu içe aktarmadan gelmiş olsun) normal yükleme yolundan ikinci kez yazılamaz: önizleme kırmızı uyarıyla "zaten yüklü" der, normal "Onayla ve yaz" düğmesi gizlenir, sunucu da `409 month_exists` ile reddeder. Aynı dosyanın daha önce yüklendiği de gösterilir.
- Ayı tamamen yeniden yükleme ayrı ve ileri düzey bir yol: en az 10 karakterlik gerekçe, "anladım" onayı ve ay adının elle yazılması (ör. KASIM 2021) gerekir (`commit?mode=replace&reason=…&confirm=…`). Gerekçe ve tür yükleme geçmişinde ve denetim kaydında (`tuik.import.replace`) görünür.
- Yeni "Yüklenmiş ayı düzelt" sekmesi (`#/tuik/duzelt`): ay seçilir, il/marka/tip ile kayıt aranır, tek kayıt düzeltilir (il, marka, tip, model yılı, motor hacmi, renk, adet) ya da kaldırılır. Her işlemde gerekçe zorunlu; marka ve tip katalogla doğrulanır, bilinmeyen tipte benzerleri önerilir. Kayıt bu arada değiştiyse işlem reddedilir ve liste yenilenir.
- Her düzeltme `tuik_corrections` tablosunda eski satırın tamamı, yeni değerler, değişen alanlar, ay toplamının önceki ve sonraki hali, yapan ve zamanla saklanır; denetim kaydına `tuik.correction.update/delete/undo` olarak yazılır. Düzeltmeler "Geri al" ile sondan başa geri alınır; kaldırılan kayıt aynı kimlikle geri gelir.
- Her düzeltmede ayın TÜİK kaynaklı satış kayıtları `tuik_veri`den tek işlemde yeniden kurulur ve iki tablonun toplamı karşılaştırılır; tutmazsa hiçbir değişiklik kalmaz. TÜİK dışı kaynaklara dokunulmaz, yanıt önbelleği temizlenir. Ayın son kaydı kaldırılamaz.
- Ay yeniden yüklendiğinde ya da `import-tuik.js` ile toplu içe aktarma yapıldığında o aydaki açık düzeltmeler "ay yeniden yüklendi" olarak kapanır ve artık geri alınamaz.
- Migration `017_tuik_corrections.sql` (`tuik_corrections`; `tuik_imports`a `mode` ve `reason`). Uçlar: `GET /api/admin/console/tuik/months`, `/rows`, `/corrections`; `POST /rows/:id/correct`, `/rows/:id/delete`, `/corrections/:id/undo` (hepsi `requireSuperuser`).
- Testler: `tests/tuik-corrections.test.js` (DB'siz doğrulama) ve `tests/tuik-import-api.test.js` içinde engelleme, gerekçeli yeniden yükleme, düzeltme, kaldırma, sıra kontrollü geri alma, yetki ve yeniden yüklemenin düzeltmeleri kapatması.

### 12 Aralık 2026 — Yönetim panelinden aylık TÜİK traktör tescil dosyası yükleme
- Yönetim panelinde yalnızca süper yöneticinin gördüğü "TÜİK Verisi" sayfası: TÜİK'in aylık tescil dosyası (xlsx, xls, csv/tsv veya metin) seçilir, önce hiçbir şey yazmadan önizlenir, onaylanınca tek işlemde yazılır. Uçlar `/api/admin/console/tuik/*` (status, preview, commit, catalog, rules); hepsi `requireSuperuser`.
- Dosya okuma (`src/lib/tuik-monthly.js`): sütunlar sırasına göre değil başlık adına göre bulunur (YIL, AY, İL KODU, İL ADI, TAŞIT CİNSİ, MARKA, TİP, YAKIT TÜRÜ, KULLANIM AMACI, MODEL YILI, MOTOR SİLİNDİR HACMİ, RENK, SAYI ve eş anlamlıları), Türkçe harf ve büyük/küçük harf farkları giderilir, UTF-8 ve Windows-1254 metin dosyaları okunur, başlık satırı ilk 40 satırda aranır. Satır bazında hata (satır numarasıyla), il kodu ve il adı tutarlılığı, gelecekteki ay, başlıktaki dönemle uyuşmazlık, TOPLAM satırıyla kontrol, birden fazla ay, tekrarlanan satır ve bilinmeyen sütun uyarıları.
- Hariç tutulanlar açıkça listelenir: taşıt cinsi traktör olmayanlar, BENZİNLİ satırlar (ATV/UTV) ve SAYI 0 olanlar. "2018-" gibi model yılları 2018 olarak, ham hali `model_yili_ham` sütununda saklanır.
- Eşleştirme mevcut `teknik_veri` (marka + TÜİK tip adı) kataloğuyla yapılır. Tanınmayan marka ve tipler hiçbir zaman sessizce düşürülmez: benzer adlarla birlikte listelenir; panelden marka kuralı (var olana eşle / yeni marka / hariç tut) ve tip kuralı (katalogdaki tipe eşle / teknik bilgileriyle yeni tip) tanımlanır ve sonraki aylarda otomatik uygulanır. Tanınmayanlar varken yazmak için ayrıca onay kutusu işaretlenmelidir.
- Yazma (`src/lib/tuik-monthly-db.js`): tek işlem, `import-tuik.js` ile aynı kilit (724001). Önizlemedeki dosya özeti (sha256, adet, tanınmayan sayısı) yeniden doğrulanır; o ayın TÜİK satırları (`tuik_veri` ve `sales_data` içinde TÜİK kaynaklı olanlar) silinip yerine dosya yazılır, sonra toplamlar geri okunarak kontrol edilir; herhangi bir hatada hiçbir değişiklik kalmaz. TÜİK dışı kaynaklı satış kayıtlarına dokunulmaz. Önizleme önceki ay, geçen yılın aynı ayı ve veritabanındaki mevcut değerle marka bazında karşılaştırma ve %60 üzeri değişim uyarısı verir. Her yükleme ve kural değişikliği denetim kaydına yazılır; yazma sonrası yanıt önbelleği temizlenir.
- Migration `016_tuik_monthly_import.sql`: `tuik_imports`, `tuik_brand_rules`, `tuik_model_rules` tabloları; `tuik_veri`ye yakıt türü, kullanım amacı, ham marka/tip/model yılı ve yükleme kimliği; `teknik_veri`ye `kaynak`.
- `import-tuik.js` (tam yeniden yükleme) artık panelden yüklenmiş ayları ve panelde eklenmiş tipleri korur; satış segmenti hesabı ortak `src/lib/tuik-derive.js` dosyasına taşındı.
- Testler: `tests/tuik-monthly.test.js` (DB'siz; Kasım 2021 örnek dosyası ve uç durumlar) ve `tests/tuik-import-api.test.js` (DB ile yetki, önizleme, yazma, ayı yeniden yükleme, geri alma, kurallar, tam içe aktarmayla birlikte çalışma).

## Aralık 2026 — sesli yapay zekâ asistanı

### 12 Aralık 2026 — Türkçe okunuş düzeltici, okunuş sözlüğü ve Google Gemini sesi
- Türkçe cevaplar seslendirilmeden önce düzeltilir (`src/lib/tr-speech.js`): aralıklar "960-1000 HP" → "dokuz yüz altmış ile bin beygir gücü" (artık "960 bin" okunmaz), binlik/ondalık ayırıcılar (1.250.000, 18,6), yüzde (%18,6, %10-15), birimler (hp/HP, BG, kW, km/h, kg, lt, cc, rpm, Nm, mm, da, ha, TL, $, €), tarih ve saat, sıra sayısı ("1. sırada"), sayıya gelen ekler ("2025'te"), model kodları harf harf + sayı (TD5.110 → "te de beş yüz on", 5050E). Ekranda cevap aynen kalır; `/api/voice/ask` artık ayrıca `speech` (okunacak metin) döndürür. Düzeltici hangi ses seçilirse seçilsin (tarayıcı, OpenAI, MiniMax, Gemini) uygulanır; İngilizce ve Çince cevaplara dokunulmaz.
- Okunuş sözlüğü (`ai_pronunciations`): marka, model ve kısaltmaların okunuşu yönetim panelindeki Yapay Zekâ Araçları sayfasından eklenir, düzenlenir, kapatılır, silinir (`/api/admin/console/ai-pronunciations*`, izin `ai.manage`, denetim kaydı). Büyük/küçük harf duyarsız, yalnızca tam kelime, en uzun terim önce. Başlangıç listesi uygulamadaki markalardan ve sık kısaltmalardan tahmini okunuşlarla gelir (Con Dir, Nyu Holland, Doyç Far, Me Fe, 4WD → dört çeker, PTO …); hepsi düzenlenebilir. "Okunuşu dene" sağlayıcı çağırmadan sonucu gösterir; "Model adlarını göster" en çok satan modellerin adlarını otomatik okunuşlarıyla listeler.
- Yeni ses sağlayıcısı: Google Gemini doğal ses (`generateContent`, `responseModalities: ["AUDIO"]`, WAV). Model (`gemini-3.8-flash-tts` varsayılan, `gemini-3.8-flash-lite-tts`, `gemini-2.5-pro-preview-tts`), 30 hazır ses (varsayılan Sulafat), konuşma hızı ve isteğe bağlı ses tarzı panelden seçilir. Türkçe desteklenir; dil metinden algılanır. Ham PCM gelirse WAV başlığı eklenir.
- Anahtar: ana sağlayıcı Google Gemini ise aynı Google anahtarı sohbet, Google web araması ve Gemini sesi için kullanılır (panelde bilgi kutusu); değilse isteğe bağlı ayrı Google anahtarı girilir (şifreli, maskeli). "Örnek cümleyi dinle" artık MiniMax veya Gemini için çalışır.
- Migration `015_ai_voice_pronunciation_gemini.sql`. Testler: `tests/voice-tr-speech.test.js` (DB'siz, sahte fetch; gerçek Google çağrısı yapılmadı) ve `tests/voice-assistant.test.js` (DB ile sözlük uçları ve Gemini ayarları).

### 12 Aralık 2026 — MiniMax sohbetinde "Asistan şu an yanıt veremiyor" düzeltmesi
- OpenAI uyumlu uç nokta MiniMax ise (`*.minimax.io` / `*.minimaxi.com`) istek MiniMax'ın beklediği biçimde gönderilir: `reasoning_effort: "low"` (M3.1-Flash/M4'te varsayılan "max" olduğu için model uzun düşünüp sınıra takılıyordu), `max_completion_tokens: 8000` (düşünce jetonları sınırdan düşer), `reasoning_split: true`; çağrı süresi 60 sn. Diğer uyumlu sağlayıcılarda sınır 4000 jetona çıkarıldı.
- Araç turunda asistan mesajı düşünce alanlarıyla (`reasoning_content`, `reasoning_details`) birlikte geri gönderilir; düşünce etiketleri (`<think>`, yarım kalanlar dahil) yalnızca konuşulacak metinden çıkarılır.
- HTTP 200 ile gelen MiniMax hata kodları (`base_resp.status_code`, ör. 1004 yetki, 1008 bakiye) ve "yalnızca düşündü, metin yok" (`finish_reason=length`) durumu artık "boş yanıt" yerine nedenleriyle bildirilir.
- Hata görünürlüğü: sunucu kaydı `voice ask provider error: status=… detail=…` sağlayıcının asıl hatasını yazar; yönetici hesabıyla sorulduğunda sohbet balonunda "(Yönetici bilgisi: …)" eki görünür, müşteriler yalnızca genel mesajı görür. "Bağlantıyı test et" artık asistanın veri aracını da gönderir ve boş yanıtı hata sayar. Anahtarlar her yerde gizlenir.
- Testler: sahte MiniMax yanıtlarıyla istek parametreleri, araç turu, `base_resp` hataları, `finish_reason=length`, düşünce etiketi temizliği ve yönetici/müşteri hata mesajları.

### 12 Aralık 2026 — Her sayfada mikrofon
- Uygulamanın üst çubuğuna (bildirim zilinin yanına) mikrofon düğmesi eklendi. Müşteri hangi sayfada olursa olsun dokununca sağ üstte küçük bir sesli sohbet paneli açılır ve dinleme hemen başlar; cevap panelde görünür ve ayarlı sesle (tarayıcı, OpenAI ya da MiniMax) okunur. Yazarak sorma, "Cevapları sesli oku", "Cevaptan sonra beni yine dinle", sohbeti temizleme ve Esc ile kapatma var. Mobilde panel alttan açılır.
- Panel Sesli Asistan sayfasıyla aynı uçları (`/api/voice/*`), paket kapısını, kotayı ve hız sınırlarını kullanır; sohbet sayfayla ortaktır. Paket dışındaki kullanıcıya panelde paketler bağlantısı gösterilir. Sesli Asistan sayfasındayken üstteki mikrofon o sayfanın mikrofonunu kullanır. Tarayıcı konuşma tanımayı desteklemiyorsa (ör. Firefox) ve sunucu ses tanıma kapalıysa panel yazı alanına odaklanır.
- Yönetim paneli: OpenAI ses tanıma veya seslendirme seçiliyken kayıtlı OpenAI ses anahtarı ana sağlayıcının anahtarıyla aynıysa (ve sağlayıcı OpenAI değilse) ya da hiç OpenAI ses anahtarı yoksa uyarı gösterilir (`voice_key_same_as_main`).

### 12 Aralık 2026 — MiniMax doğal sesi
- "Cevabı sesli okuma" için yeni seçenek: MiniMax doğal ses (T2A v2, `POST /v1/t2a_v2`, mp3). Ses modeli (`speech-2.8-turbo` varsayılan, `speech-2.8-hd`, önceki `speech-2.6-*`) ve her dil için ayrı ses (Türkçe `Turkish_CalmWoman` / `Turkish_Trustworthyman`, İngilizce ve Çince sistem sesleri; klonlanmış ses kimliği de yazılabilir) panelden seçilir. Cevap hangi dildeyse o dilin sesi ve `language_boost` kullanılır.
- Anahtar: ana sağlayıcı MiniMax ise (OpenAI uyumlu, uç nokta `*.minimax.io` / `*.minimaxi.com`) kayıtlı ana anahtar ve o adresin bölgesi kullanılır; değilse isteğe bağlı ayrı MiniMax anahtarı (şifreli, maskeli) ve bölge (uluslararası / Çin) girilir.
- Yönetim panelinde "Örnek cümleyi dinle" (`POST /api/admin/console/ai-settings/test-voice`, izin `ai.manage`, dakikada 10 istek) kayıtlı ayarlarla kısa bir cümle seslendirir. Sağlayıcı hatasında istemci tarayıcı sesine geçer; hata metinlerinde anahtar gizlenir.
- Migration `014_ai_minimax_tts.sql`. Testler `tests/voice-assistant.test.js` (sahte sağlayıcıyla; gerçek MiniMax çağrısı yapılmadı).

### 12 Aralık 2026 — Sesli Asistan ve Yapay Zekâ Araçları paneli
- Müşteri tarafı: yeni "Sesli Asistan" sayfası (menüde AI Asistan'ın altında). Müşteri mikrofona dokunup konuşur ya da yazar; cevap ekranda görünür ve sesli okunur. "Cevaptan sonra beni yine dinle" ile eller serbest sohbet. Cevaplar seçili dilde (Türkçe / English / 中文) üretilir ve okunur. Paket kapısı AI Asistan ile aynı (`ai_insights`, `ai_insights_limited`); aylık AI kotası geçerli.
- Konuşma tanıma varsayılanı tarayıcının Web Speech API'si (Chrome, Edge, Safari). Yönetici açarsa OpenAI ses tanıma (`gpt-4o-mini-transcribe`) ile tüm tarayıcılarda kayıt gönderilir. Seslendirme: tarayıcı sesi ya da OpenAI doğal ses (`gpt-4o-mini-tts`). Sunucu seslendirmesi yalnızca sunucunun o kullanıcıya ürettiği cevaplar için çalışır.
- Yönetim paneli: `/admin` içinde "Yapay Zekâ Araçları" (yeni izin `ai.manage`). Sağlayıcı (OpenAI, Anthropic Claude, Google Gemini, OpenAI uyumlu uç nokta), model, API anahtarı, web araması, ses seçenekleri, kişi başı günlük soru sınırı ve asistana ek talimat. Anahtarlar AES-256-GCM ile şifreli saklanır (`AI_SETTINGS_ENC_KEY`, yoksa `JWT_SECRET`), tarayıcıya hiç gönderilmez, panelde yalnızca son 4 karakter görünür; denetim kaydına yalnızca değişen alan adları yazılır. "Bağlantıyı test et" kayıtlı ayarlarla tek kısa istek gönderir.
- Model, uygulama verisine mevcut asistan motorunu (`resolveAssistantQuestion`) araç olarak çağırarak, güncel dünya bilgisine sağlayıcının web aramasıyla ulaşır. Model/anahtar girilmemişse ya da kapalıysa Sesli Asistan mevcut motorla (yalnızca uygulama verisi) çalışmaya devam eder; AI Asistan sayfası değişmedi.
- Güvenlik: oturum, paket özelliği, AI kotası, dakikalık hız sınırı, günlük sınır; `Permissions-Policy` mikrofonu yalnızca kendi alan adına açar, CSP'ye `media-src 'self' blob:` eklendi.
- Migration `013_ai_settings.sql`. Testler: `tests/voice-assistant.test.js` (yardımcılar DB'siz; uçlar DB ile). Gerçek bir sağlayıcı anahtarıyla deneme bu kayıtta yapılmadı.

## Aralık 2026 — çok dilli arayüz

### 12 Aralık 2026 — Türkçe / English / 中文 dil seçimi
- Dil seçici: uygulama üst çubuğunda, tanıtım sayfası menüsünde (masaüstü ve mobil) ve `/kurum` üst çubuğunda; giriş, kayıt ve şifre sıfırlama sayfalarında sağ altta. Varsayılan Türkçe; seçim `localStorage` (`app_lang`) içinde saklanır. `?lang=en`, `?lang=zh`, `?lang=tr` bağlantı parametresi dili seçer (pazarlama bağlantıları için).
- `public/i18n.js`: Türkçe dışındaki dilde `public/i18n/<dil>.js` sözlüğünü yükler; metin düğümlerini, `title`/`placeholder`/`aria-label`/`alt` niteliklerini, `document.title`'ı, Chart.js etiket/başlık/ipuçlarını ve `alert`/`confirm` iletilerini çevirir. Dinamik içerik `MutationObserver` ile çevrilir. `{0}` yer tutuculu kalıplar, "Etiket: değer", sayı + birim ve `%12,5 → 12,5%` biçimleri desteklenir. `tr-TR` ile çağrılan sayı/tarih biçimleri seçilen dilin yerel ayarına yönlenir. Türkçe seçiliyken hiçbir şeye dokunulmaz.
- Sözlük kaynağı `i18n/en.json`, `i18n/zh.json` (yaklaşık 3.450 metin, sunucu hata iletileri dahil). Üretim: `node scripts/i18n-build.js`. Eksik metin listesi: `node scripts/i18n-extract.js`.
- Kapsam dışı: `/admin` yönetim paneli; AI asistan ve AI öngörü yanıtları (sunucuda Türkçe üretilir); veritabanından gelen serbest metinler (marka tanıtım içerikleri, medya haberleri). İl, marka ve model adları bilerek çevrilmez.
- Testler: `tests/i18n.test.js` (sözlük bütünlüğü, sayfa bağlantıları, çeviri çekirdeği). Tarayıcı denetimleri (`e2e:*`) bu kayıtta çalıştırılmadı.

## Ekim 2026 — yönetim paneli ve kurumsal sözleşme

### 17 Ekim 2026 — yönetim paneli (Faz 1) ve kurumsal sözleşme
- Yönetim konsolu `/admin` (Genel Bakış, Kurumlar, Kullanıcılar, Ekip & Roller, Özellikler, Denetim Kaydı) ve kurum yöneticisi sayfası `/kurum`. Kılavuz: `ADMIN_PANEL_PLAN.md` §11.
- Ekip rolleri: 5 sistem rolü (`super_admin`, `account_manager`, `support`, `finance`, `viewer`), 9 izinlik katalog, `requirePermission` ara katmanı. Rol oluşturma ve düzenleme yalnızca süper kullanıcıya açık. `adminOnly` rotaları yalnızca süper kullanıcı, `super_admin` ve eski (`staff_role` NULL) yöneticiler için açık.
- Kurumsal sözleşme: marka, plan, koltuk sayısı, sözleşme tarihleri (bitiş günü dahil), ödeme türü, alan adları. Alan adı eşleşen kişiler davet kodu olmadan kayıt olur; koltuk dolunca `403 ORG_SEATS_FULL`. Kurum sözleşmesi kişisel aboneliğe önceliklidir; kurum aboneliğinde kartla ödeme/iptal/plan değişimi `409 ORG_MANAGED` ile kapalıdır.
- Küresel özellik bayrakları (kapalı özellik için `403 FEATURE_DISABLED`) ve yönetim denetim kaydı (`admin_audit_log`).
- Migration `010_admin_console.sql`. Yeni npm betiği: `npm run e2e:admin` (`e2e/admin-console.js`).
- Testler: `tests/organizations.test.js` (11), `tests/admin-console.test.js` (9). `npm test`: 257/257 yeşil, 0 başarısız.
- Henüz yapılmadı: tarayıcı denetimi (`e2e/admin-console.js`) bu kayıtta çalıştırılmadı. Kod `claude/lucid-hawking-31ypnl` dalında commit'li; `master`'a birleşme bekliyor.

### 17 Ekim 2026 (ikinci bölüm) — tanıtım sayfası, önizleme, grafik ve Türkçe düzeltmeleri
- Herkese açık tanıtım sayfası: oturumsuz ziyaretçi `/` adresinde tanıtım sayfasını görür; `/tanitim` her zaman tanıtım sayfasını açar (`public/landing.html`, `landing.css`, `landing.js`; sunucuda `serveLandingForAnonymous`). Gerçek veriden alınmış ekran görüntüleri `public/img/landing/` altında; `public/favicon.svg` ve `public/robots.txt` eklendi. Testler: `tests/landing-route.test.js` (5).
- Süper kullanıcı plan önizlemesi kayan kutudan Ayarlar kartına taşındı; önizleme aktifken üst başlıkta rozet (`superuser-preview-pill`) görünür.
- Grafik, sayı, kontrast ve Türkçe kopya düzeltmeleri: Chart.js `locale: 'tr-TR'`; cari yılın aylık çizgileri son veri ayında biter (`maskMonthsAfter`); yüzdeler Türkçe biçimde (`%33,58`, `formatSignedPct`); görünür ASCII Türkçe kalıntıları düzeltildi (geo verisi, marka portalı seed metinleri, uyarı özetleri).
- Yön farkındalıklı marka merkezi hikâye kartları: başlıklar verinin yönüne göre seçilir (`src/lib/brand-storyline.js`, `buildStorylineCards`, `fmtPctTR`); testler: `tests/brand-storyline.test.js` (14).
- Marka portalı seed'inde (`database/brand-portal-seed.js`) görünen metinler düzeltildi. Seed her açılışta `initDB` içinde çalışır ve profil alanlarını `ON CONFLICT DO UPDATE` ile günceller; ancak öğe başlıkları ve kişi etiketleri/şehirleri benzersiz anahtar olduğu için ASCII bırakıldı (aksi halde mükerrer satır oluşur).
- Doğrulama: `npm run lint:syntax` ve `npm run lint:undef` temiz; `TEST_DATABASE_URL` ile `npm test`: 274 test, 54 suite, 274 başarılı, 0 başarısız, 0 atlanan.

## Ekim 2026 sertleştirme dönemi

Kaynak: `git log` (3-4 Ekim 2026) ve PR #24 açıklaması. Sıra: en yeni dönem üstte; dönem içinde eskiden yeniye. Commit kimlikleri yazılmamıştır; ilgili ayrıntı için skill belgelerine bakın (`skills/guvenlik-anayasasi`, `skills/kalite-ve-ajan-koordinasyon-anayasasi`, `skills/erisilebilirlik-tasarim-anayasasi`).

### 3 Ekim 2026 — temel altyapı
- Faz 0 güvenlik sertleştirmesi (backend, ön yüz, depo).
- Faz 1: migration sistemi, indeksler, TÜİK içe aktarma düzeltmesi, testler, yedekleme kılavuzu.
- Hetzner Storage Box'a şifreli gece yedeği (GitHub Actions); yedek adlandırması ve ayrı Hetzner projesi; çalışmayan Railway deploy iş akışı kaldırıldı.
- Düzeltmeler: şema sırası ("Sunucu hatası" girişi), Dockerfile `npm ci`, harita altlığı filigranı, marka giriş yolunda `API is not defined`, süper kullanıcı önizleme kutusu çakışması.

### 4 Ekim 2026 — hız, bölme ve yeni özellikler
- Faz 2a: sıkıştırma, küçültme (`public/dist`), önbellek ve `#/sayfa` URL yönlendirmesi; Railway build hatası (markdown-pdf/phantomjs) giderildi.
- `server.js` bölme adım 1-13: rota envanteri anlık görüntüsü, config/db, auth/limiter ara katmanları, public/webhook, signup+Google, media-watch, billing, satış analitiği, modeller, dashboard/admin, satış analiz, seed/admin/TARMAKBİR, forecast, AI analiz, `initDB` modülü (15.5 bin satırdan ~6.7 bin satıra; davranış değişmedi). Kayan `require` yolları ve kopan yardımcılar düzeltildi; CI'a `no-undef` taraması eklendi (`/api/provinces` 500 hatası).
- Şifre sıfırlama (e-posta), SMTP modülü, Brevo HTTPS API desteği (Railway SMTP portları engelli), tanı logları; Google kaydı düzeltmesi.
- `change-plan` kendine geri dönüp 429 veriyordu: checkout işleyicisini doğrudan çağıracak şekilde düzeltildi.
- `TRUST_PROXY_HOPS` (Cloudflare hazırlığı) ve ana alan adı 301 yönlendirmesi (`REDIRECT_HOSTS`).
- Yedek geri yükleme tatbikatı (betik + aylık iş akışı) ve `/health` çalışma süresi izleme (`uptime.yml`).
- n8n güvenlik/sağlık denetimi notları; v4 işlemci akışına `x-query-token` doğrulaması, boş anahtar koruması.
- Tüm kimlik doğrulamalı GET rotaları için duman testi.
- Bağımlılık güvenlik güncellemeleri (axios, qs override, form-data, path-to-regexp); kullanılmayan `node-cron` kaldırıldı.
- Performans: bağlantı havuzu/sorgu zaman aşımı ayarları, kullanıcıya özel yanıt önbelleği, makul API hız sınırı (600/dk), yük testi betiği (`PERFORMANS.md`).

### 4 Ekim 2026 — güvenlik sertleştirmesi (PR #24)
- Zorunlu CSP; üçüncü taraf kütüphaneler ve yazı tipleri `public/vendor/`'dan; `Permissions-Policy`; rota envanteri anlık görüntüsü güncellendi.
- Oturum anahtarı `localStorage`'dan `httpOnly` çereze (`tk_session`) taşındı; CSRF koruması; çıkış rotası.
- Saklanan XSS (ayarlar sayfası `company_name`) kapatıldı; kayıt alanlarında işaretleme/uzunluk doğrulaması ve sıkı e-posta deseni.
- Kritik: `/billing/success` ile ödemesiz abonelik aktivasyonu kapatıldı; mock ödeme üretimde kapalı; banka bilgisi sayfasında XSS.
- Bağımsız denetim bulguları: WhatsApp webhook açıkları, medya takip IDOR, rol/marka/aktiflik her istekte DB'den (pasif kullanıcının eski token'ı), text-to-SQL fonksiyon allow-list'i, SSRF (`isPrivateHost`), Google hesap bağlama (ön-ele-geçirme), üretim tespiti (`isProduction`).
- Ön yüzde kaçışsız basılan veri alanları (marka/etiket/başlık/URL) kaçışlandı; zehirli veriyle tüm sayfa XSS taraması: 0.

### 4 Ekim 2026 — erişilebilirlik ve mobil
- Klavye erişimi, etiketler, `public/a11y.js`, skip link, odak göstergesi, `pageTitleSr`; marka renkli zeminlerde okunur yazı (`--on-brand`); `--text-muted` kontrastı; mobil yatay taşma ve giriş sayfası dokunma sorunu düzeltildi.
- Tarayıcı denetimleri (`e2e/`): `auth-flow`, `xss-crawl`, `a11y`, `brand-contrast`, `mobile-overflow`. Sonuç: axe 0 ihlal (masaüstü + mobil), 24 markada WCAG AA kontrast.

### 4 Ekim 2026 — dayanıklılık ve ürün kararları
- Boş veritabanında 500 veren 17 rota düzeltildi (boş-DB testi); JSON gövde sınırı 1mb; AI/sorgu girdi sınırları; giriş numaralandırma ve zamanlama koruması.
- Davet kodu ile kayıt (hash'li, atomik tüketim, admin API ve arayüz); e-posta doğrulaması zorunlu (mevcut kullanıcılar muaf, kayıt oturum vermez).
- AI kotası uygulaması (atomik, fail-closed, tüm AI uçları); ödeme onaylanana kadar abonelik kısıtlı, plan değiştiren aktif müşterinin erişimi korunur.
- WhatsApp asistanı yalnızca admin onaylı numaralara cevap verir (numara maskeli log).
- Migration'lar: `006` (davet kodları, mevcut kullanıcılar doğrulanmış), `007` (WhatsApp onayı; mevcut numaralar onaysız), `008` (AI kota sayacı).
- PR #24 doğrulama notu: `npm test` 145/145, `lint:undef` ve `lint:syntax` temiz; Chromium (minify modu) giriş akışı 12/12, XSS taraması 0, axe 0 ihlal.

### Birleştirme sonrası yapılacaklar (Railway)
- `NODE_ENV=production`; WhatsApp için `WHATSAPP_APP_SECRET` ve `WHATSAPP_VERIFY_TOKEN`; Stripe/iyzico anahtarları yoksa üretimde kart ödemesi 503 (banka havalesi çalışır).
- Mevcut WhatsApp numaralarını admin ekranından yeniden onaylayın; ilk davet kodlarını Ayarlar → Davet Kodları'ndan oluşturun; `restore-drill` iş akışını bir kez elle çalıştırın.

### Belgeler
- Yeni anayasalar: `skills/guvenlik-anayasasi`, `skills/erisilebilirlik-tasarim-anayasasi`, `skills/kalite-ve-ajan-koordinasyon-anayasasi`; kimlik, abonelik, medya takip, WhatsApp ve ana anayasa güncellendi (ortam değişkenleri tablosu).

## CSP sıkılaştırma (satır içi olay yöneticileri kaldırıldı)
- 160 satır içi olay yöneticisi `data-on-*` modeline taşındı; `public/inline-actions.js` (eval'siz güvenli yorumlayıcı, birim testli) ve `scripts/codemod-inline-handlers.js` eklendi.
- Satır içi `<script>` blokları `login.js`, `signup.js`, `reset-password.js` dosyalarına taşındı.
- CSP: `script-src 'self'` + Google GSI, `script-src-attr 'none'`; `'unsafe-inline'` yalnızca stil için.
- Tarayıcı doğrulaması: `e2e/click-through.js` (32 menü sayfası, filtreler, admin kartları, bildirimler, çıkış) iki modda 92 OK, CSP ihlali 0.
- authMiddleware: kullanıcı durumu DB'den okunamazsa 503 (fail-closed).

## Canlı olay düzeltmeleri
- `master`'da kopmuş geo yardımcıları (`enrichProvinceWithReference` vb.) Model-Bölge ve `/api/provinces`'i düşürüyordu; Marka Merkezi bu yüzden "marka seçimi bulunamadı" diyordu. Düzeltildi, `lint:undef` CI'da.
- Panel açılışında marka/il yüklemesi bağımsız; `/api/brands`, `/api/provinces` kısa önbellek + son iyi liste; il tohumlaması tek uçuşta.
- TÜİK içe aktarma okumaları bloklamaz (DELETE, koşullu ALTER, ANALYZE).
- 125 hata yakalayıcının tamamı artık günlüğe yazar (`logRouteError`), `[5xx]` izleme ve global hata ara katmanı.

### 5 Ekim 2026 — küçük sertleştirmeler
- E-posta doğrulama token'ı veritabanında SHA-256 hash olarak saklanır; e-postadaki ham bağlantı değişmedi.
- Süresi dolan abonelikler saatlik tarama ile `expired` olur (`BILLING_SWEEP_INTERVAL_MS`); yeniden aktivasyonda `cancel_at_period_end` sıfırlanır; abonelik sayfasında onay bekleyen plan değişikliği gösterilir.
- Harita sayfalarından ayrılırken oluşan Leaflet `invalidateSize` yarışı giderildi (zamanlayıcılar haritanın hâlâ sayfada olduğunu kontrol eder).
- İki adımlı doğrulama (TOTP): isteğe bağlı, yönetici/süper kullanıcı için zorunlu (üretimde); kurtarma kodları, tekrar kullanım engeli, süper kullanıcı sıfırlaması; ayrıntı `skills/kimlik-dogrulama-anayasasi` §12a. Yeni ortam değişkenleri: `REQUIRE_ADMIN_2FA`, `TOTP_ENC_KEY`.
- Davet kodu marka uyuşmazlığı artık genel hata verir (kod geçerliliği sızdırılmaz); Google ile kayıt akışı için otomatik test (`GOOGLE_TOKENINFO_URL`, yalnızca üretim dışı).
- Kayıt için IP'den bağımsız genel sınır (`SIGNUP_GLOBAL_MAX`, varsayılan 200/saat): X-Forwarded-For sahtelenirse bile toplu hesap açma/e-posta taraması sınırlanır. Sızma testi (yetki, enjeksiyon, kimlik/2FA) bulguları: bkz. bu günkü rapor.
- Sızma testi bulguları giderildi: `sql-guard` virgüllü (örtük) birleşimleri sayar (en fazla 2, JOIN'lerle birlikte MAX_JOINS); `isPrivateHost` host'u kendisi normalize eder (127.1, 0177.0.0.1, 0x7f.1 ...).
- Medya Takip tarayıcısı (`media-watch-bridge.js`) depoya eklendi (canlıda hiç yoktu, sayfa boştu): kaynak başına tek indirme, dönüşümlü marka penceresi, 3 MB yanıt sınırı, ilk açılışta tarama, saatlik varsayılan zamanlama; birim + uçtan uca testler. Railway'de `MEDIA_WATCH_WEBHOOK_KEY` ve `MEDIA_WATCH_BRIDGE_AUTOSTART=true` gerekir.
- Sağlık uçları: `GET /health/ready` (herkese açık, yalnızca durum, 2 sn önbellek) ve `GET /health/deep` (yalnızca yönetici: veritabanı gecikmesi, havuz, bellek, olay döngüsü).
- AI Asistan (sohbet) sayfası ve `/api/chatbot/ask|history`: oturum + paket özelliği (`ai_insights`) + AI kotası (yardım/tanıtım ücretsiz), kullanıcı başına dakikada 20 istek, soru en çok 500 karakter, konuşma kimliği sunucuda kullanıcıdan türetilir (istemci `session_id`'si kabul edilmez), üretilen SQL yalnızca yöneticiye döner, yanıtlar kaçışlı gösterilir. Eski bilgisayar sürümünden esinlenildi, güvenlik kurallarına göre yeniden yazıldı. Testler: `tests/chatbot.test.js`, `npm run e2e:chatbot`.
- Yönetişim paneli (yalnızca yönetici): özet göstergeler (kullanıcı, yönetici 2FA oranı, kilitli hesap, abonelik durumları ve 7 günde bitecekler, AI kullanımı ve maliyeti, WhatsApp onay bekleyenler, kullanılabilir davet kodu, şüpheli IP'ler), giriş denetim kaydı (olay filtresi, imleç tabanlı sayfalama) ve sistem sağlığı (`/health/deep`). Yeni veri toplama ve herkese açık uç yok. Testler: `tests/governance.test.js`, `npm run e2e:governance`.
- Medya Takip: "Şimdi Tara" artık taramayı arka planda başlatır (202; sürerken 409) — dakikalar süren tarama istek zaman aşımına uğruyordu. Köprü durumu `/api/admin/media-watch/bridge-status` ve Yönetişim → Sistem Sağlığı'nda "Medya tarama" kartı (son çalıştırma, kaynak hataları).
- Medya Takip: webhook anahtarı uygulama tarafında da baş/son boşluktan arındırılır (görünmez boşluk 401 uyuşmazlığına yol açıyordu); köprü kayıt reddini (ör. 401) çalıştırma özetinde sayar ve ipucu verir; Yönetişim kartı "Veritabanına kaydedilen" satırını gösterir.
- Medya Takip dayanıklılık: marka bazlı artımlı kayıt (tarama yarım kalsa da veri birikir), RSS kaynakları paralel, Google Haberler devre kesici, sürerken ilerleme, Yönetişim kartında "Bağlantı testini çalıştır" (dış erişim, webhook anahtarı, marka sayısı).
- Medya Takip KÖK NEDEN: webhook anahtarındaki Türkçe karakter (Ş) HTTP başlığına yazılamıyor, köprü kayıt isteğini göndermeden düşüyordu. Köprü artık anahtarın SHA-256 özetini gönderir (`x-media-watch-key-sha256`), uygulama özeti doğrular; bağlantı testi RSS kaynaklarının tek tek sağlığını ve anahtardaki özel karakteri bildirir.

### 5 Ekim 2026 — Medya Takip veri akışı
- Google Haberler sunucuyu 503 ile kısıtlayınca Bing Haberler RSS yedeği, Google istekleri arasında bekleme, koşu başına marka sınırı; sahte "bridge-error" kayıtları kaldırıldı; bağlantı testine Bing satırı eklendi.
