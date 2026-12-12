-- 020: Paketler yeniden düzenlendi (ABD doları, sesli sohbet yalnızca Enterprise, WhatsApp kaldırıldı).
-- Plan satırları (fiyat, para birimi, özellik anahtarları, limitler) her açılışta src/init-db.js tarafından
-- database/seed-data.js'ten güncellenir; burada yalnızca özellik bayrakları kataloğu güncellenir.
-- Yeni anahtarlar açık başlar; ON CONFLICT DO NOTHING ile yönetim panelindeki bir kapatma kararı ezilmez.
INSERT INTO feature_flags (key, name, is_enabled) VALUES
    ('voice_assistant', 'Sesli Sohbet (Sesli Asistan)', true),
    ('hp_segment_detail', 'Beygir Gücü Segmenti (Detay)', true),
    ('sales_analysis', 'Satış Analizi', true)
ON CONFLICT (key) DO NOTHING;

-- WhatsApp sorgu kanalı uygulamadan kaldırıldı; bayrağı katalogdan çıkar.
-- whatsapp_phones tablosu ve içindeki kayıtlar bilerek silinmez (veri kaybı olmasın).
DELETE FROM feature_flags WHERE key = 'whatsapp_query';
