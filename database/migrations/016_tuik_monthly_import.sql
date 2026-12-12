-- 016: Aylık TÜİK traktör tescil verisinin yönetim panelinden içe aktarılması.
--
-- tuik_veri: TÜİK dosyasındaki ama eski Excel'de olmayan sütunlar (yakıt türü, kullanım amacı) ve dosyadaki ham
--   marka/tip/model yılı yazımları eklenir. marka ve tuik_model_adi katalogdaki (teknik_veri) yazımla saklanır ki
--   mevcut birleştirmeler çalışsın; ham yazım iz sürmek için ayrıca tutulur. import_id, satırı yazan yüklemeyi gösterir
--   (NULL = data/TuikRapor.xlsx'ten toplu içe aktarma).
-- teknik_veri.kaynak: 'panel' ise kayıt yönetim panelinde, yeni bir TÜİK tipi için eklenmiştir; toplu içe aktarma
--   (import-tuik.js) bu kayıtları silmez.
-- tuik_imports: her yüklemenin özeti (dosya, dönem, adetler, uyarılar, yükleyen).
-- tuik_brand_rules / tuik_model_rules: panelde tanımlanan eşleştirmeler; sonraki aylarda otomatik uygulanır.
ALTER TABLE tuik_veri ADD COLUMN IF NOT EXISTS yakit_turu VARCHAR(50);
ALTER TABLE tuik_veri ADD COLUMN IF NOT EXISTS kullanim_amaci VARCHAR(50);
ALTER TABLE tuik_veri ADD COLUMN IF NOT EXISTS ham_marka VARCHAR(200);
ALTER TABLE tuik_veri ADD COLUMN IF NOT EXISTS ham_tip VARCHAR(200);
ALTER TABLE tuik_veri ADD COLUMN IF NOT EXISTS model_yili_ham VARCHAR(20);
ALTER TABLE tuik_veri ADD COLUMN IF NOT EXISTS import_id INTEGER;
CREATE INDEX IF NOT EXISTS idx_tuik_veri_donem ON tuik_veri (tescil_yil, tescil_ay);

ALTER TABLE teknik_veri ADD COLUMN IF NOT EXISTS kaynak VARCHAR(20);

CREATE INDEX IF NOT EXISTS idx_sales_data_period_source ON sales_data (year, month, data_source);

CREATE TABLE IF NOT EXISTS tuik_imports (
    id SERIAL PRIMARY KEY,
    file_name VARCHAR(200),
    file_sha256 CHAR(64) NOT NULL,
    file_size INTEGER,
    periods JSONB NOT NULL DEFAULT '[]'::jsonb,
    row_count INTEGER NOT NULL DEFAULT 0,
    total_units INTEGER NOT NULL DEFAULT 0,
    excluded_rows INTEGER NOT NULL DEFAULT 0,
    excluded_units INTEGER NOT NULL DEFAULT 0,
    unmatched_rows INTEGER NOT NULL DEFAULT 0,
    unmatched_units INTEGER NOT NULL DEFAULT 0,
    replaced_rows INTEGER NOT NULL DEFAULT 0,
    replaced_units INTEGER NOT NULL DEFAULT 0,
    sales_rows INTEGER NOT NULL DEFAULT 0,
    warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
    summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_tuik_imports_created ON tuik_imports (created_at DESC);

CREATE TABLE IF NOT EXISTS tuik_brand_rules (
    id SERIAL PRIMARY KEY,
    raw_key VARCHAR(200) NOT NULL UNIQUE,
    raw_name VARCHAR(200) NOT NULL,
    action VARCHAR(10) NOT NULL CHECK (action IN ('alias', 'new', 'exclude')),
    target_marka VARCHAR(200),
    note TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (action <> 'alias' OR target_marka IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS tuik_model_rules (
    id SERIAL PRIMARY KEY,
    brand_key VARCHAR(200) NOT NULL,
    raw_key VARCHAR(200) NOT NULL,
    raw_name VARCHAR(200) NOT NULL,
    marka VARCHAR(200) NOT NULL,
    action VARCHAR(10) NOT NULL CHECK (action IN ('alias', 'new')),
    target_model VARCHAR(200),
    note TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (brand_key, raw_key),
    CHECK (action <> 'alias' OR target_model IS NOT NULL)
);
