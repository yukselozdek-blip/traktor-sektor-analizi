-- 015: Sesli asistan için Türkçe okunuş sözlüğü ve Google Gemini seslendirme ayarları.
--
-- ai_pronunciations: cevap sesli okunmadan önce metindeki terim (marka, model kodu, kısaltma) "say" okunuşuyla
-- değiştirilir. Yönetim panelinden (Yapay Zekâ Araçları) eklenip düzenlenir. Başlangıç kayıtları uygulamanın marka
-- listesinden ve sık kısaltmalardan çıkarılmış tahmini okunuşlardır (is_seed = true); panelden değiştirilebilir.
CREATE TABLE IF NOT EXISTS ai_pronunciations (
    id SERIAL PRIMARY KEY,
    term TEXT NOT NULL,
    say TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT true,
    is_seed BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS ai_pronunciations_term_uq ON ai_pronunciations (lower(term));

INSERT INTO ai_pronunciations (term, say, is_seed) VALUES
    ('NEW HOLLAND', 'Nyu Holland', true),
    ('JOHN DEERE', 'Con Dir', true),
    ('MASSEY FERGUSON', 'Mesi Fırgısın', true),
    ('CASE IH', 'Keys Ay Eyç', true),
    ('DEUTZ-FAHR', 'Doyç Far', true),
    ('DEUTZ', 'Doyç', true),
    ('FENDT', 'Fent', true),
    ('CLAAS', 'Klas', true),
    ('McCORMICK', 'Mek Kormik', true),
    ('ANTONIO CARRARO', 'Antonyo Karraro', true),
    ('LAMBORGHINI', 'Lamborgini', true),
    ('HÜRLIMANN', 'Hürliman', true),
    ('KIOTI', 'Kiyoti', true),
    ('STEYR', 'Ştayr', true),
    ('FIAT', 'Fiyat', true),
    ('LS TRAKTÖR', 'El Es Traktör', true),
    ('MF', 'Me Fe', true),
    ('IH', 'Ay Eyç', true),
    ('HP', 'beygir gücü', true),
    ('BG', 'beygir gücü', true),
    ('TL', 'lira', true),
    ('4WD', 'dört çeker', true),
    ('2WD', 'iki çeker', true),
    ('4x4', 'dört çeker', true),
    ('CVT', 'ce ve te', true),
    ('PTO', 'pe te o', true),
    ('TÜİK', 'Tüik', true),
    ('ROPS', 'rops', true)
ON CONFLICT DO NOTHING;

-- Google Gemini seslendirme. Ana sağlayıcı Gemini ise ana anahtar kullanılır; değilse isteğe bağlı ayrı Google anahtarı
-- (AES-256-GCM ile şifreli, src/lib/ai-settings.js). Ses tonu ve hız, Gemini'nin doğal dil stil talimatıyla verilir.
ALTER TABLE ai_settings
    ADD COLUMN IF NOT EXISTS gemini_api_key_enc TEXT,
    ADD COLUMN IF NOT EXISTS gemini_api_key_last4 TEXT,
    ADD COLUMN IF NOT EXISTS gemini_tts_model TEXT NOT NULL DEFAULT 'gemini-3.8-flash-tts',
    ADD COLUMN IF NOT EXISTS gemini_voice TEXT NOT NULL DEFAULT 'Sulafat',
    ADD COLUMN IF NOT EXISTS gemini_pace TEXT NOT NULL DEFAULT 'normal',
    ADD COLUMN IF NOT EXISTS gemini_style TEXT NOT NULL DEFAULT '';
