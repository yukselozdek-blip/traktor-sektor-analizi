'use strict';
// Aylık TÜİK dosyasının veritabanı tarafı: katalog okuma, önizleme (karşılaştırmalar dahil), tek işlemle yazma,
// eşleştirme kuralları. Saf ayrıştırma/doğrulama tuik-monthly.js'tedir.
const T = require('./tuik-monthly');
const { deriveSalesAttrs } = require('./tuik-derive');

const LOCK_KEY = 724001; // import-tuik.js ile aynı: toplu ve aylık içe aktarma aynı anda çalışmaz
const BATCH = 1000;
const DATA_SOURCE = 'TUIK_Aylik';
const TUIK_SOURCES = ['TuikRapor_Excel', DATA_SOURCE];
// Marka tablosunda farklı adla durabilen markalar (init-db.js 'CASE IH'→'CASE', 'DEUTZ-FAHR'→'DEUTZ' eşleştirmesi):
// aynı gruptaki adlardan tabloda hangisi varsa o kullanılır.
const BRAND_TABLE_GROUPS = [['CASE', 'CASEIH'], ['DEUTZ', 'DEUTZFAHR']];
const ANOMALY_RATIO = 0.6;
const REASON_MIN_REPLACE = 10;

function periodKey(y, m) { return y * 100 + m; }
function prevPeriod(y, m) { return m === 1 ? { year: y - 1, month: 12 } : { year: y, month: m - 1 }; }

async function loadCatalog(db) {
    const [teknik, hist, bRules, mRules] = await Promise.all([
        db.query(`SELECT marka, model, tuik_model_adi, motor_gucu_hp, koruma, cekis_tipi, vites_sayisi, kullanim_alani, kaynak
                  FROM teknik_veri WHERE marka IS NOT NULL AND tuik_model_adi IS NOT NULL AND tuik_model_adi <> ''
                  ORDER BY id`),
        db.query(`SELECT DISTINCT marka FROM tuik_veri WHERE marka IS NOT NULL AND marka <> ''`),
        db.query(`SELECT id, raw_key, raw_name, action, target_marka FROM tuik_brand_rules`),
        db.query(`SELECT id, brand_key, raw_key, raw_name, marka, action, target_model FROM tuik_model_rules`)
    ]);
    return T.buildCatalog({
        teknik: teknik.rows,
        historyBrands: hist.rows.map(r => r.marka),
        brandRules: bRules.rows,
        modelRules: mRules.rows
    });
}

// Bir dönem kümesinin marka bazında toplamları (tuik_veri). Marka anahtarı yazım farklarını birleştirir.
async function brandTotals(db, periods) {
    if (!periods.length) return new Map();
    const res = await db.query(
        `SELECT tescil_yil AS y, tescil_ay AS m, marka, SUM(satis_adet)::bigint AS units, COUNT(*)::int AS rows
         FROM tuik_veri
         WHERE (tescil_yil * 100 + tescil_ay) = ANY($1::int[])
         GROUP BY 1, 2, 3`,
        [periods.map(p => periodKey(p.year, p.month))]
    );
    const out = new Map(); // periodKey -> { rows, units, brands: Map(key -> {name, units}) }
    for (const r of res.rows) {
        const k = periodKey(r.y, r.m);
        const p = out.get(k) || { rows: 0, units: 0, brands: new Map() };
        const units = Number(r.units);
        p.rows += r.rows; p.units += units;
        const bk = T.keyOf(r.marka);
        const b = p.brands.get(bk) || { name: r.marka, units: 0 };
        b.units += units;
        p.brands.set(bk, b);
        out.set(k, p);
    }
    return out;
}

function brandMapOf(records, y, m) {
    const map = new Map();
    for (const r of records) {
        if (r.year !== y || r.month !== m) continue;
        const b = map.get(r.brandKey) || { name: r.brand, units: 0 };
        b.units += r.count;
        map.set(r.brandKey, b);
    }
    return map;
}

function pct(a, b) {
    if (!b) return null;
    return Math.round(((a - b) / b) * 1000) / 10;
}

// Önizleme: dosyayı doğrular, veritabanındaki durumla karşılaştırır. Hiçbir şey yazmaz.
async function analyze(db, buf, { fileName, now, xlsxLib } = {}) {
    const catalog = await loadCatalog(db);
    const { summary, records } = T.analyzeFile(buf, { fileName, catalog, now, xlsxLib });
    const periods = summary.periods;

    const compare = [];
    summary.existingPeriods = [];
    if (periods.length) {
        const wanted = [];
        for (const p of periods) {
            wanted.push(p, prevPeriod(p.year, p.month), { year: p.year - 1, month: p.month });
        }
        const totals = await brandTotals(db, wanted);
        const [latest, other] = await Promise.all([
            db.query(`SELECT MAX(tescil_yil * 100 + tescil_ay) AS k FROM tuik_veri`),
            db.query(
                `SELECT year, month, COALESCE(data_source, '') AS src, COUNT(*)::int AS rows, SUM(quantity)::bigint AS units
                 FROM sales_data WHERE (year * 100 + month) = ANY($1::int[])
                   AND (data_source IS NULL OR NOT (data_source = ANY($2::text[])))
                 GROUP BY 1, 2, 3`,
                [periods.map(p => periodKey(p.year, p.month)), TUIK_SOURCES]
            )
        ]);
        for (const p of periods) {
            const k = periodKey(p.year, p.month);
            const pv = prevPeriod(p.year, p.month);
            const cur = brandMapOf(records, p.year, p.month);
            const existing = totals.get(k) || null;
            const prev = totals.get(periodKey(pv.year, pv.month)) || null;
            const yoy = totals.get(periodKey(p.year - 1, p.month)) || null;
            const keys = new Set([...cur.keys(), ...(prev ? prev.brands.keys() : []), ...(yoy ? yoy.brands.keys() : []), ...(existing ? existing.brands.keys() : [])]);
            const brands = [...keys].map(bk => {
                const c = cur.get(bk);
                const name = (c && c.name) || (existing && existing.brands.get(bk) && existing.brands.get(bk).name)
                    || (prev && prev.brands.get(bk) && prev.brands.get(bk).name) || (yoy && yoy.brands.get(bk) && yoy.brands.get(bk).name) || bk;
                const units = c ? c.units : 0;
                const pu = prev && prev.brands.get(bk) ? prev.brands.get(bk).units : 0;
                const yu = yoy && yoy.brands.get(bk) ? yoy.brands.get(bk).units : 0;
                const eu = existing && existing.brands.get(bk) ? existing.brands.get(bk).units : null;
                return { brand: name, units, existingUnits: eu, prevUnits: pu, prevChangePct: pct(units, pu), yoyUnits: yu, yoyChangePct: pct(units, yu) };
            }).sort((a, b) => b.units - a.units || b.prevUnits - a.prevUnits);

            const entry = {
                year: p.year, month: p.month, label: p.label, rows: p.rows, units: p.units,
                existing: existing ? { rows: existing.rows, units: existing.units } : null,
                prev: { label: T.periodLabel(pv.year, pv.month), units: prev ? prev.units : null, changePct: prev ? pct(p.units, prev.units) : null },
                yoy: { label: T.periodLabel(p.year - 1, p.month), units: yoy ? yoy.units : null, changePct: yoy ? pct(p.units, yoy.units) : null },
                brands,
                otherSources: other.rows.filter(r => r.year === p.year && r.month === p.month)
                    .map(r => ({ source: r.src || '(boş)', rows: r.rows, units: Number(r.units) }))
            };
            compare.push(entry);

            if (existing) {
                summary.existingPeriods.push({ year: p.year, month: p.month, label: p.label, rows: existing.rows, units: existing.units });
            }
            if (entry.prev.units && Math.abs(entry.prev.changePct) >= ANOMALY_RATIO * 100) {
                summary.warnings.push(`${p.label} toplamı önceki aya göre %${entry.prev.changePct} değişmiş (${entry.prev.units} → ${p.units}). Dosyanın tam ay olduğunu kontrol edin.`);
            }
            if (entry.otherSources.length) {
                const t = entry.otherSources.map(o => `${o.source}: ${o.units} adet`).join(', ');
                summary.warnings.push(`${p.label} için satış tablosunda TÜİK dışı kaynaklı kayıtlar da var (${t}); bunlara dokunulmayacak.`);
            }
        }
        const lastK = latest.rows[0] && latest.rows[0].k ? Number(latest.rows[0].k) : null;
        if (lastK) {
            const first = periods[0];
            let y = Math.floor(lastK / 100), m = lastK % 100;
            const missing = [];
            for (;;) {
                m++; if (m > 12) { m = 1; y++; }
                if (periodKey(y, m) >= periodKey(first.year, first.month) || missing.length > 24) break;
                missing.push(T.periodLabel(y, m));
            }
            if (missing.length) {
                summary.warnings.push(`Veritabanındaki son ay ${T.periodLabel(Math.floor(lastK / 100), lastK % 100)}; arada eksik aylar var: ${missing.slice(0, 12).join(', ')}${missing.length > 12 ? ' …' : ''}.`);
            }
        }
    }
    summary.compare = compare;
    // Aynı dosya daha önce yüklenmiş mi?
    const sameFile = await db.query(
        `SELECT id, created_at FROM tuik_imports WHERE file_sha256 = $1 ORDER BY id DESC LIMIT 1`, [summary.file.sha256]);
    if (sameFile.rows[0]) {
        summary.sameFileImport = { id: sameFile.rows[0].id, created_at: sameFile.rows[0].created_at };
    }
    summary.blocked = summary.existingPeriods.length > 0;
    summary.replaceConfirmText = periods.map(p => T.trUpper(p.label)).join(', ');
    summary.unmatchedRows = records.filter(r => r.brandStatus === 'unmatched' || r.modelStatus === 'unmatched').length;
    summary.unmatchedUnits = records.filter(r => r.brandStatus === 'unmatched' || r.modelStatus === 'unmatched').reduce((s, r) => s + r.count, 0);
    return { summary, records };
}

async function batchInsert(db, sql, cols, rows) {
    for (let i = 0; i < rows.length; i += BATCH) {
        const chunk = rows.slice(i, i + BATCH);
        await db.query(sql, cols.map(c => chunk.map(r => {
            const v = c.get(r);
            return v === undefined ? null : v;
        })));
    }
}

function slugify(name) {
    return T.fold(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'marka';
}

// brands tablosundan marka id'si; yoksa ekler (var olan markanın adı asla değiştirilmez).
async function brandIdResolver(db) {
    const res = await db.query('SELECT id, name, slug FROM brands');
    const byKey = new Map();
    for (const b of res.rows) {
        const k = T.keyOf(b.name);
        if (!byKey.has(k)) byKey.set(k, b.id);
    }
    const created = [];
    return {
        created,
        async get(name) {
            const k = T.keyOf(name);
            if (byKey.has(k)) return byKey.get(k);
            const group = BRAND_TABLE_GROUPS.find(g => g.includes(k));
            const alt = group && group.find(g => byKey.has(g));
            if (alt) { byKey.set(k, byKey.get(alt)); return byKey.get(alt); }
            const clean = T.cleanText(name).slice(0, 100);
            const slug = slugify(clean);
            await db.query(`INSERT INTO brands (name, slug) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [clean, slug]);
            const row = (await db.query(`SELECT id FROM brands WHERE slug = $1 OR name = $2 ORDER BY (name = $2) DESC LIMIT 1`, [slug, clean])).rows[0];
            if (!row) throw new Error(`Marka eklenemedi: ${clean}`);
            byKey.set(k, row.id);
            created.push(clean);
            return row.id;
        }
    };
}

// Verilen ayların TÜİK kaynaklı sales_data satırlarını tuik_veri'den yeniden kurar (import-tuik.js ile aynı gruplama).
// Teknik bilgi kayıttaki marka + tip adıyla katalogdan alınır. İşlem içinde çağrılmalıdır.
async function rebuildMonthSales(client, periodKeys, catalog) {
    const cat = catalog || await loadCatalog(client);
    await client.query(
        `DELETE FROM sales_data WHERE (year * 100 + month) = ANY($1::int[]) AND data_source = ANY($2::text[])`,
        [periodKeys, TUIK_SOURCES]);
    const rows = (await client.query(
        `SELECT marka, tuik_model_adi, tescil_yil, tescil_ay, sehir_kodu, model_yili, satis_adet
         FROM tuik_veri WHERE (tescil_yil * 100 + tescil_ay) = ANY($1::int[])`, [periodKeys])).rows;
    const brands = await brandIdResolver(client);
    const prov = await client.query('SELECT id, plate_code FROM provinces');
    const provByCode = new Map(prov.rows.map(p => [parseInt(p.plate_code, 10), p.id]));
    const buckets = new Map();
    let units = 0;
    for (const r of rows) {
        const qty = Number(r.satis_adet) || 0;
        if (!r.marka || qty <= 0) continue;
        const brandId = await brands.get(r.marka);
        const hit = T.findModel(cat, T.keyOf(r.marka), r.tuik_model_adi || '');
        const a = deriveSalesAttrs(hit.entry ? hit.entry.teknik : null);
        const provinceId = provByCode.get(Number(r.sehir_kodu)) || null;
        const modelYear = r.model_yili || null;
        const k = [brandId, provinceId || 0, r.tescil_yil, r.tescil_ay, a.category, a.cabinType, a.driveType, a.hpRange || 'N/A', a.gearConfig, modelYear || 0].join('|');
        const b = buckets.get(k) || { brandId, provinceId, year: r.tescil_yil, month: r.tescil_ay, quantity: 0, ...a, modelYear };
        b.quantity += qty;
        units += qty;
        buckets.set(k, b);
    }
    const salesRows = [...buckets.values()];
    await batchInsert(client,
        `INSERT INTO sales_data (brand_id, province_id, year, month, quantity, category, cabin_type, drive_type, hp_range, gear_config, model_year, data_source)
         SELECT u.*, '${DATA_SOURCE}' FROM unnest($1::int[], $2::int[], $3::int[], $4::int[], $5::int[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[], $11::int[]) AS u`,
        [
            { get: x => x.brandId }, { get: x => x.provinceId }, { get: x => x.year }, { get: x => x.month }, { get: x => x.quantity },
            { get: x => x.category }, { get: x => x.cabinType }, { get: x => String(x.driveType).slice(0, 10) }, { get: x => x.hpRange },
            { get: x => String(x.gearConfig).slice(0, 20) }, { get: x => x.modelYear || null }
        ], salesRows);
    return { salesRows: salesRows.length, units, newBrands: brands.created };
}

// Önizlemesi gösterilen dosyayı tek işlemde yazar.
//   expect: { sha256, importedUnits, unmatchedCount } — önizlemede görülenle aynı olmalı
//   allowUnmatched: eşleşmeyen tipleri (teknik bilgisiz) yine de yaz
//   mode: 'new' (varsayılan; veritabanında olan bir ay varsa reddedilir) veya 'replace' (ayı tamamen yeniden yükle;
//         gerekçe ve ayın adının yazılarak onaylanması zorunlu)
async function commit(pool, buf, { fileName, user, ip, expect = {}, allowUnmatched = false, mode = 'new', reason, confirm, now, xlsxLib, onCommitted } = {}) {
    if (!['new', 'replace'].includes(mode)) throw T.userError('Geçersiz yükleme türü.', 400);
    const replaceReason = T.cleanText(reason).slice(0, 500);
    if (mode === 'replace' && replaceReason.length < REASON_MIN_REPLACE) {
        throw T.userError(`Ayı yeniden yüklemek için en az ${REASON_MIN_REPLACE} karakterlik bir gerekçe yazın.`, 400);
    }
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL lock_timeout = '15s'`);
        await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);

        const { summary, records } = await analyze(client, buf, { fileName, now, xlsxLib });
        if (expect.sha256 && expect.sha256 !== summary.file.sha256) {
            throw T.userError('Dosya önizlemedekiyle aynı değil. Dosyayı yeniden seçip önizleyin.', 409);
        }
        if (summary.errorCount) throw T.userError('Dosyada hata var; önce düzeltin.', 422, { summary });
        if (!summary.canCommit) throw T.userError('Aktarılacak satır yok.', 422, { summary });
        if ((expect.importedUnits != null && Number(expect.importedUnits) !== summary.totals.importedUnits)
            || (expect.unmatchedCount != null && Number(expect.unmatchedCount) !== summary.unmatchedCount)) {
            throw T.userError('Önizlemeden sonra eşleştirmeler değişti. Lütfen yeniden önizleyin.', 409, { summary });
        }
        if (summary.unmatchedCount && !allowUnmatched) {
            throw T.userError('Eşleşmeyen marka/tip var. Eşleştirin veya "eşleşmeyenleri de aktar" seçeneğini işaretleyin.', 409, { summary });
        }
        if (summary.existingPeriods.length && mode !== 'replace') {
            throw T.userError(`${summary.existingPeriods.map(p => p.label).join(', ')} zaten yüklü. Aynı ay ikinci kez yüklenemez. `
                + 'Hatalı kayıtları "Yüklenmiş ayı düzelt" bölümünden tek tek düzeltebilirsiniz.', 409, { summary, code: 'month_exists' });
        }
        if (mode === 'replace' && T.keyOf(confirm) !== T.keyOf(summary.replaceConfirmText)) {
            throw T.userError(`Onay metni eşleşmedi. Kutuya tam olarak "${summary.replaceConfirmText}" yazın.`, 400);
        }
        const replacing = mode === 'replace' && summary.existingPeriods.length > 0;

        const periodKeys = summary.periods.map(p => periodKey(p.year, p.month));
        const replaced = await client.query(
            `DELETE FROM tuik_veri WHERE (tescil_yil * 100 + tescil_ay) = ANY($1::int[]) RETURNING satis_adet`, [periodKeys]);
        const replacedUnits = replaced.rows.reduce((s, r) => s + (Number(r.satis_adet) || 0), 0);
        // Değiştirilen aydaki açık düzeltmeler artık geri alınamaz
        await client.query(
            `UPDATE tuik_corrections SET closed_at = NOW(), closed_reason = 'replaced', closed_by = $2
             WHERE (year * 100 + month) = ANY($1::int[]) AND closed_at IS NULL`,
            [periodKeys, user && user.id != null ? Number(user.id) : null]);

        const imp = await client.query(
            `INSERT INTO tuik_imports (file_name, file_sha256, file_size, periods, row_count, total_units, excluded_rows, excluded_units,
                                       unmatched_rows, unmatched_units, replaced_rows, replaced_units, warnings, summary, created_by, mode, reason)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id, created_at`,
            [summary.file.name || null, summary.file.sha256, summary.file.size, JSON.stringify(summary.periods.map(p => ({ year: p.year, month: p.month, rows: p.rows, units: p.units }))),
                summary.totals.importedRows, summary.totals.importedUnits, summary.totals.excludedRows, summary.totals.excludedUnits,
                summary.unmatchedRows, summary.unmatchedUnits, replaced.rowCount, replacedUnits,
                JSON.stringify(summary.warnings), JSON.stringify(compactSummary(summary)), user && user.id != null ? Number(user.id) : null,
                replacing ? 'replace' : 'new', replacing ? replaceReason : null]
        );
        const importId = imp.rows[0].id;

        await batchInsert(client,
            `INSERT INTO tuik_veri (marka, tuik_model_adi, tescil_yil, tescil_ay, sehir_kodu, sehir_adi, model_yili, motor_hacmi_cc, renk, satis_adet,
                                    yakit_turu, kullanim_amaci, ham_marka, ham_tip, model_yili_ham, import_id)
             SELECT u.*, ${Number(importId)}::int FROM unnest($1::text[], $2::text[], $3::int[], $4::int[], $5::int[], $6::text[], $7::int[], $8::text[], $9::text[], $10::int[],
                                         $11::text[], $12::text[], $13::text[], $14::text[], $15::text[]) AS u`,
            [
                { get: r => r.brand }, { get: r => r.model }, { get: r => r.year }, { get: r => r.month },
                { get: r => r.provinceCode }, { get: r => r.provinceName }, { get: r => r.modelYear }, { get: r => r.cc || null },
                { get: r => r.color || null }, { get: r => r.count }, { get: r => r.fuel || null }, { get: r => r.usage || null },
                { get: r => r.brandRaw }, { get: r => r.modelRaw }, { get: r => r.modelYearRaw || null }
            ], records);

        // Panolar için sales_data: ayın tuik_veri satırlarından yeniden kurulur (düzeltmelerle aynı yol)
        const sales = await rebuildMonthSales(client, periodKeys);
        // Yazılanı geri okuyup doğrula: toplamlar dosyayla birebir aynı olmalı
        const check = await client.query(
            `SELECT (SELECT COALESCE(SUM(satis_adet), 0) FROM tuik_veri WHERE import_id = $1)::bigint AS tuik_units,
                    (SELECT COUNT(*) FROM tuik_veri WHERE import_id = $1)::int AS tuik_rows,
                    (SELECT COALESCE(SUM(quantity), 0) FROM sales_data WHERE (year * 100 + month) = ANY($2::int[]) AND data_source = $3)::bigint AS sales_units`,
            [importId, periodKeys, DATA_SOURCE]);
        const c = check.rows[0];
        if (Number(c.tuik_units) !== summary.totals.importedUnits || c.tuik_rows !== summary.totals.importedRows || Number(c.sales_units) !== summary.totals.importedUnits) {
            throw new Error(`Doğrulama başarısız: beklenen ${summary.totals.importedRows} satır/${summary.totals.importedUnits} adet, yazılan ${c.tuik_rows}/${c.tuik_units}, satış tablosu ${c.sales_units}`);
        }

        await client.query(`UPDATE tuik_imports SET sales_rows = $2 WHERE id = $1`, [importId, sales.salesRows]);
        const result = {
            importId,
            periods: summary.periods,
            importedRows: summary.totals.importedRows,
            importedUnits: summary.totals.importedUnits,
            excludedRows: summary.totals.excludedRows,
            excludedUnits: summary.totals.excludedUnits,
            unmatchedRows: summary.unmatchedRows,
            unmatchedUnits: summary.unmatchedUnits,
            replacedRows: replaced.rowCount,
            replacedUnits,
            salesRows: sales.salesRows,
            newBrands: sales.newBrands,
            mode: replacing ? 'replace' : 'new',
            reason: replacing ? replaceReason : null
        };
        // Denetim kaydı işlemin parçası: yazılamazsa veri de yazılmaz
        await client.query(
            `INSERT INTO admin_audit_log (actor_user_id, action, target_type, target_id, details, ip_address) VALUES ($1, $2, $3, $4, $5, $6)`,
            [user && user.id != null ? Number(user.id) : null, replacing ? 'tuik.import.replace' : 'tuik.import', 'tuik_import', String(importId),
                JSON.stringify({ file: summary.file.name, sha256: summary.file.sha256, ...result, periods: summary.periods.map(p => p.label) }),
                ip ? String(ip).slice(0, 45) : null]);
        await client.query('COMMIT');

        try { await client.query('ANALYZE tuik_veri'); await client.query('ANALYZE sales_data'); } catch (_) { /* yalnızca istatistik */ }
        if (typeof onCommitted === 'function') { try { onCommitted(result); } catch (_) { /* önbellek temizliği */ } }
        return { result, summary };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) { /* bağlantı kopmuş olabilir */ }
        throw err;
    } finally {
        client.release();
    }
}

// tuik_imports.summary için kısaltılmış özet (satır listeleri olmadan)
function compactSummary(s) {
    return {
        file: s.file,
        totals: s.totals,
        titlePeriod: s.titlePeriod,
        controlTotal: s.controlTotal,
        excluded: s.excluded,
        unmatchedBrands: s.unmatchedBrands.map(u => ({ raw: u.raw, units: u.units })),
        unmatchedModels: s.unmatchedModels.map(u => ({ brand: u.brand, raw: u.raw, units: u.units })),
        ruleHits: s.ruleHits
    };
}

async function status(db) {
    const [last, months, imports, rules] = await Promise.all([
        db.query(`SELECT tescil_yil AS year, tescil_ay AS month, COUNT(*)::int AS rows, SUM(satis_adet)::bigint AS units,
                         BOOL_OR(import_id IS NOT NULL) AS monthly
                  FROM tuik_veri GROUP BY 1, 2 ORDER BY 1 DESC, 2 DESC LIMIT 1`),
        db.query(`SELECT COUNT(DISTINCT (tescil_yil * 100 + tescil_ay))::int AS months, MIN(tescil_yil * 100 + tescil_ay) AS first FROM tuik_veri`),
        db.query(`SELECT i.id, i.file_name, i.periods, i.row_count, i.total_units, i.excluded_units, i.unmatched_units, i.replaced_rows,
                         i.replaced_units, i.mode, i.reason, i.created_at, u.email AS created_by_email
                  FROM tuik_imports i LEFT JOIN users u ON u.id = i.created_by ORDER BY i.id DESC LIMIT 30`),
        db.query(`SELECT (SELECT COUNT(*) FROM tuik_brand_rules)::int AS brand_rules, (SELECT COUNT(*) FROM tuik_model_rules)::int AS model_rules`)
    ]);
    const l = last.rows[0];
    const first = months.rows[0].first ? Number(months.rows[0].first) : null;
    return {
        latest: l ? { year: l.year, month: l.month, label: T.periodLabel(l.year, l.month), rows: l.rows, units: Number(l.units), monthly: l.monthly } : null,
        first: first ? { year: Math.floor(first / 100), month: first % 100, label: T.periodLabel(Math.floor(first / 100), first % 100) } : null,
        monthCount: months.rows[0].months,
        imports: imports.rows.map(r => ({ ...r, periods: (r.periods || []).map(p => ({ ...p, label: T.periodLabel(p.year, p.month) })) })),
        rules: rules.rows[0]
    };
}

// ---------- Eşleştirme kuralları ----------

async function listRules(db) {
    const [b, m] = await Promise.all([
        db.query(`SELECT r.id, r.raw_name, r.action, r.target_marka, r.note, r.created_at, r.updated_at, u.email AS created_by_email
                  FROM tuik_brand_rules r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.raw_name`),
        db.query(`SELECT r.id, r.marka, r.raw_name, r.action, r.target_model, r.note, r.created_at, r.updated_at, u.email AS created_by_email
                  FROM tuik_model_rules r LEFT JOIN users u ON u.id = r.created_by ORDER BY r.marka, r.raw_name`)
    ]);
    return { brandRules: b.rows, modelRules: m.rows };
}

async function catalogInfo(db, brand) {
    const catalog = await loadCatalog(db);
    const brands = [...catalog.brands.values()].map(b => b.name).sort((a, b) => a.localeCompare(b, 'tr'));
    let models = [];
    if (brand) {
        const bucket = catalog.models.get(T.keyOf(brand));
        models = bucket ? bucket.list.map(e => ({ name: e.name, model: e.model || null, hp: e.teknik.motor_gucu_hp != null ? Number(e.teknik.motor_gucu_hp) : null }))
            .sort((a, b) => a.name.localeCompare(b.name, 'tr')) : [];
    }
    return { brands, models };
}

function cleanNote(v) {
    const s = T.cleanText(v);
    return s ? s.slice(0, 500) : null;
}

async function saveBrandRule(pool, { raw, action, target, note }, { user, ip }) {
    const rawName = T.cleanText(raw);
    const rawKey = T.keyOf(rawName);
    if (!rawKey) throw T.userError('Ham marka adı boş.', 400);
    if (!['alias', 'new', 'exclude'].includes(action)) throw T.userError('Geçersiz işlem.', 400);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        let targetName = null;
        if (action === 'alias') {
            const catalog = await loadCatalog(client);
            const hit = catalog.brands.get(T.keyOf(target));
            if (!hit) throw T.userError(`Hedef marka katalogda yok: ${T.cleanText(target) || '(boş)'}`, 400);
            if (T.keyOf(target) === rawKey) throw T.userError('Marka kendisine eşlenemez.', 400);
            targetName = hit.name;
        }
        const res = await client.query(
            `INSERT INTO tuik_brand_rules (raw_key, raw_name, action, target_marka, note, created_by)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (raw_key) DO UPDATE SET raw_name = EXCLUDED.raw_name, action = EXCLUDED.action, target_marka = EXCLUDED.target_marka,
                 note = EXCLUDED.note, updated_at = NOW()
             RETURNING id, raw_name, action, target_marka`,
            [rawKey, rawName.slice(0, 200), action, targetName, cleanNote(note), user && user.id != null ? Number(user.id) : null]);
        const rule = res.rows[0];
        await audit(client, user, ip, 'tuik.rule.brand.save', 'tuik_brand_rule', rule.id, rule);
        await client.query('COMMIT');
        return rule;
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) { /* yok say */ }
        throw err;
    } finally { client.release(); }
}

function numOrNull(v, { min = 0, max = 1e9, int = false } = {}) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n < min || n > max) throw T.userError(`Geçersiz sayı: ${v}`, 400);
    return int ? Math.round(n) : n;
}

function shortText(v, max = 100) {
    const s = T.cleanText(v);
    return s ? s.slice(0, max) : null;
}

// Model kuralı. action 'alias': ham tip katalogdaki bir tipe eşlenir. action 'new': ham tip yeni bir model olarak
// teknik_veri'ye (kaynak='panel') eklenir; teknik alanlar isteğe bağlıdır.
async function saveModelRule(pool, { brand, raw, action, target, note, teknik = {} }, { user, ip }) {
    const rawName = T.cleanText(raw);
    const rawKey = T.keyOf(rawName);
    if (!rawKey) throw T.userError('Ham tip adı boş.', 400);
    if (!['alias', 'new'].includes(action)) throw T.userError('Geçersiz işlem.', 400);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const catalog = await loadCatalog(client);
        const brandInfo = catalog.brands.get(T.keyOf(brand));
        // Marka katalogda yoksa bir marka kuralıyla yeni marka olarak tanımlanmış olmalı
        const bRule = catalog.brandRules.get(T.keyOf(brand));
        let brandName = brandInfo ? brandInfo.name : null;
        if (!brandName && bRule && bRule.action === 'new') brandName = T.trUpper(bRule.raw_name);
        if (!brandName) throw T.userError(`Marka katalogda yok: ${T.cleanText(brand) || '(boş)'}. Önce markayı tanımlayın.`, 400);
        const brandKey = T.keyOf(brandName);

        let targetModel = null;
        if (action === 'alias') {
            const bucket = catalog.models.get(brandKey);
            const hit = bucket && (bucket.exact.get(T.trUpper(target)) || ((bucket.byKey.get(T.keyOf(target)) || []).length === 1 ? bucket.byKey.get(T.keyOf(target))[0] : null));
            if (!hit) throw T.userError(`Hedef tip ${brandName} kataloğunda yok: ${T.cleanText(target) || '(boş)'}`, 400);
            targetModel = hit.name;
        } else {
            const exists = await client.query(
                `SELECT 1 FROM teknik_veri WHERE UPPER(marka) = UPPER($1) AND UPPER(tuik_model_adi) = UPPER($2) LIMIT 1`, [brandName, rawName]);
            if (!exists.rowCount) {
                const hp = numOrNull(teknik.motor_gucu_hp, { min: 1, max: 1000 });
                await client.query(
                    `INSERT INTO teknik_veri (marka, model, tuik_model_adi, motor_gucu_hp, cekis_tipi, koruma, vites_sayisi, kullanim_alani, fiyat_usd, kaynak)
                     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'panel')`,
                    [brandName, shortText(teknik.model, 200) || rawName.slice(0, 200), rawName.slice(0, 200), hp,
                        shortText(teknik.cekis_tipi), shortText(teknik.koruma), shortText(teknik.vites_sayisi), shortText(teknik.kullanim_alani),
                        numOrNull(teknik.fiyat_usd, { min: 0, max: 1e7 })]);
            }
        }
        const res = await client.query(
            `INSERT INTO tuik_model_rules (brand_key, raw_key, raw_name, marka, action, target_model, note, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (brand_key, raw_key) DO UPDATE SET raw_name = EXCLUDED.raw_name, marka = EXCLUDED.marka, action = EXCLUDED.action,
                 target_model = EXCLUDED.target_model, note = EXCLUDED.note, updated_at = NOW()
             RETURNING id, marka, raw_name, action, target_model`,
            [brandKey, rawKey, rawName.slice(0, 200), brandName, action, targetModel, cleanNote(note), user && user.id != null ? Number(user.id) : null]);
        const rule = res.rows[0];
        await audit(client, user, ip, 'tuik.rule.model.save', 'tuik_model_rule', rule.id, { ...rule, teknik: action === 'new' ? teknik : undefined });
        await client.query('COMMIT');
        return rule;
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) { /* yok say */ }
        throw err;
    } finally { client.release(); }
}

// Kural silme. Yeni model kuralı silinirse panelde eklenen teknik kayıt da silinir (yalnızca kaynak='panel').
async function deleteRule(pool, kind, id, { user, ip }) {
    const table = kind === 'brand' ? 'tuik_brand_rules' : 'tuik_model_rules';
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const res = await client.query(`DELETE FROM ${table} WHERE id = $1 RETURNING *`, [id]);
        if (!res.rowCount) throw T.userError('Kural bulunamadı.', 404);
        const rule = res.rows[0];
        let removedTeknik = 0;
        if (kind === 'model' && rule.action === 'new') {
            const d = await client.query(
                `DELETE FROM teknik_veri WHERE kaynak = 'panel' AND UPPER(marka) = UPPER($1) AND UPPER(tuik_model_adi) = UPPER($2)`,
                [rule.marka, rule.raw_name]);
            removedTeknik = d.rowCount;
        }
        await audit(client, user, ip, `tuik.rule.${kind}.delete`, kind === 'brand' ? 'tuik_brand_rule' : 'tuik_model_rule', id,
            { raw_name: rule.raw_name, action: rule.action, target: rule.target_marka || rule.target_model || null, removedTeknik });
        await client.query('COMMIT');
        return { rule, removedTeknik };
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) { /* yok say */ }
        throw err;
    } finally { client.release(); }
}

async function audit(client, user, ip, action, targetType, targetId, details) {
    await client.query(
        `INSERT INTO admin_audit_log (actor_user_id, action, target_type, target_id, details, ip_address) VALUES ($1, $2, $3, $4, $5, $6)`,
        [user && user.id != null ? Number(user.id) : null, action.slice(0, 80), targetType, targetId == null ? null : String(targetId),
            JSON.stringify(details || {}), ip ? String(ip).slice(0, 45) : null]);
}

module.exports = {
    loadCatalog,
    analyze,
    commit,
    status,
    listRules,
    catalogInfo,
    saveBrandRule,
    saveModelRule,
    deleteRule,
    rebuildMonthSales,
    audit,
    periodKey,
    TUIK_SOURCES,
    REASON_MIN_REPLACE,
    DATA_SOURCE,
    LOCK_KEY
};
