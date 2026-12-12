-- 014: Sesli asistan için MiniMax seslendirme (text-to-speech) ayarları.
-- Ayrı MiniMax anahtarı isteğe bağlıdır; ana sağlayıcı MiniMax ise onun anahtarı kullanılır.
-- Anahtar, diğerleri gibi AES-256-GCM ile şifreli saklanır (src/lib/ai-settings.js).
ALTER TABLE ai_settings
    ADD COLUMN IF NOT EXISTS minimax_api_key_enc TEXT,
    ADD COLUMN IF NOT EXISTS minimax_api_key_last4 TEXT,
    ADD COLUMN IF NOT EXISTS minimax_region TEXT NOT NULL DEFAULT 'global',
    ADD COLUMN IF NOT EXISTS minimax_tts_model TEXT NOT NULL DEFAULT 'speech-2.8-turbo',
    ADD COLUMN IF NOT EXISTS minimax_voice_tr TEXT NOT NULL DEFAULT 'Turkish_CalmWoman',
    ADD COLUMN IF NOT EXISTS minimax_voice_en TEXT NOT NULL DEFAULT 'English_CalmWoman',
    ADD COLUMN IF NOT EXISTS minimax_voice_zh TEXT NOT NULL DEFAULT 'Chinese (Mandarin)_Mature_Woman';
