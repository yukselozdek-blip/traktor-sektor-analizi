-- TÜİK verisi: yüklenmiş ayların korunması ve kayıt düzeltmeleri.
--  * tuik_imports.mode/reason: 'new' normal yükleme, 'replace' gerekçeli ve onaylı "ayı yeniden yükle".
--  * tuik_corrections: yüklenmiş bir aydaki tek bir kaydın düzeltilmesi veya kaldırılması. Eski ve yeni değerler
--    saklanır; açık (closed_at IS NULL) düzeltme geri alınabilir. Ay yeniden yüklenince düzeltmeler kapanır.

ALTER TABLE tuik_imports ADD COLUMN IF NOT EXISTS mode VARCHAR(10) NOT NULL DEFAULT 'new';
ALTER TABLE tuik_imports ADD COLUMN IF NOT EXISTS reason TEXT;

CREATE TABLE IF NOT EXISTS tuik_corrections (
    id SERIAL PRIMARY KEY,
    tuik_veri_id INTEGER NOT NULL,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    action VARCHAR(10) NOT NULL CHECK (action IN ('update', 'delete')),
    old_values JSONB NOT NULL,
    new_values JSONB,
    changed_fields TEXT[] NOT NULL DEFAULT '{}',
    reason TEXT NOT NULL,
    units_before BIGINT,
    units_after BIGINT,
    created_by INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    closed_at TIMESTAMPTZ,
    closed_reason VARCHAR(20) CHECK (closed_reason IS NULL OR closed_reason IN ('undone', 'replaced')),
    closed_by INTEGER,
    undo_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_tuik_corrections_period ON tuik_corrections (year, month, id DESC);
CREATE INDEX IF NOT EXISTS idx_tuik_corrections_row ON tuik_corrections (tuik_veri_id, id DESC);
