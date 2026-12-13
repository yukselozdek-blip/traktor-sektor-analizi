-- Sesli sohbette açılan görselin (tablo, grafik, harita) e-posta ya da WhatsApp ile gönderilmesi.
-- visual_shares: paylaşılan görselin kendisi (sunucunun imzaladığı görsel tarifi + tarayıcıda çizilen resim).
--   Herkese açık sayfa /paylasim/:token yalnız tahmin edilemeyen jetonla açılır ve süresi dolunca kapanır.
-- visual_share_sends: gönderim kaydı (günlük sınır ve denetim için).
CREATE TABLE IF NOT EXISTS visual_shares (
    id BIGSERIAL PRIMARY KEY,
    token TEXT NOT NULL UNIQUE,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    spec JSONB NOT NULL,
    image BYTEA,
    image_mime TEXT,
    views INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_visual_shares_user_created ON visual_shares (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_visual_shares_expires ON visual_shares (expires_at);

CREATE TABLE IF NOT EXISTS visual_share_sends (
    id BIGSERIAL PRIMARY KEY,
    share_id BIGINT REFERENCES visual_shares(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
    channel TEXT NOT NULL,
    recipient TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_visual_share_sends_user_created ON visual_share_sends (user_id, created_at DESC);
