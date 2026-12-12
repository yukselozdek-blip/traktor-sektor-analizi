-- 013: Yapay zekâ araçları ayarları (sesli asistan). Tek satırlık tablo (id = 1).
-- API anahtarları AES-256-GCM ile şifreli saklanır (src/lib/ai-settings.js); düz metin anahtar hiçbir sütunda tutulmaz.
CREATE TABLE IF NOT EXISTS ai_settings (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    enabled BOOLEAN NOT NULL DEFAULT false,
    provider TEXT NOT NULL DEFAULT 'openai',
    model TEXT NOT NULL DEFAULT '',
    base_url TEXT,
    api_key_enc TEXT,
    api_key_last4 TEXT,
    voice_api_key_enc TEXT,
    voice_api_key_last4 TEXT,
    web_search BOOLEAN NOT NULL DEFAULT true,
    stt_mode TEXT NOT NULL DEFAULT 'browser',
    tts_mode TEXT NOT NULL DEFAULT 'browser',
    tts_voice TEXT NOT NULL DEFAULT 'alloy',
    daily_limit INTEGER NOT NULL DEFAULT 50,
    persona TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by INTEGER
);
INSERT INTO ai_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
