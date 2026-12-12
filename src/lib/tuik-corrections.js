'use strict';
// Yüklenmiş bir aydaki TÜİK kayıtlarının tek tek düzeltilmesi, kaldırılması ve geri alınması.
//
// Her işlem tek bir veritabanı işlemidir: aylık içe aktarmayla aynı kilit alınır, kayıt "siz bakarken değişti mi"
// diye kontrol edilir, değişiklik ve eski/yeni değerler tuik_corrections'a yazılır, ayın panolardaki satış özeti
// (sales_data) tuik_veri'den yeniden kurulup toplamlar karşılaştırılır, denetim kaydı yazılır. Bir adım bile
// başarısız olursa hiçbir şey değişmez.
const T = require('./tuik-monthly');
const TDB = require('./tuik-monthly-db');

const REASON_MIN = 5;
const MAX_UNITS = 100000;
const PAGE_SIZE = 50;

// Düzeltilebilir alanlar (sehir_adi il koduna göre kendiliğinden yazılır)
const FIELDS = {
    sehir_kodu: 'İl',
    marka: 'Marka',
    tuik_model_adi: 'Tip',
    model_yili: 'Model yılı',
    motor_hacmi_cc: 'Motor hacmi (cc)',
    renk: 'Renk',
    satis_adet: 'Adet'
};
const FIELD_KEYS = Object.keys(FIELDS);

function userOf(user) { return user && user.id != null ? Number(user.id) : null; }

function norm(v) {
    if (v === null || v === undefined) return '';
    return String(v).trim();
}

function cleanReason(reason) {
    const r = T.cleanText(reason).slice(0, 500);
    if (r.length < REASON_MIN) throw T.userError(`Lütfen kısa bir gerekçe yazın (en az ${REASON_MIN} karakter).`, 400);
    return r;
}

function parsePeriod(year, month) {
    const y = Number(year);
    const m = Number(month);
    if (!Number.isInteger(y) || y < 2000 || y > 2100 || !Number.isInteger(m) || m < 1 || m > 12) {
        throw T.userError('Geçersiz ay.', 400);
    }
    return { year: y, month: m, key: TDB.periodKey(y, m), label: T.periodLabel(y, m) };
}

function publicRow(r) {
    return {
        id: r.id,
        sehir_kodu: r.sehir_kodu,
        sehir_adi: r.sehir_adi,
        marka: r.marka,
        tuik_model_adi: r.tuik_model_adi,
        model_yili: r.model_yili,
        motor_hacmi_cc: r.motor_hacmi_cc,
        renk: r.renk,
        satis_adet: r.satis_adet,
        ham_marka: r.ham_marka || null,
        ham_tip: r.ham_tip || null
    };
}

// ---------- Okuma ----------

async function months(db) {
    const [m, c, imp] = await Promise.all([
        db.query(`SELECT tescil_yil AS year, tescil_ay AS month, COUNT(*)::int AS rows, SUM(satis_adet)::bigint AS units
                  FROM tuik_veri GROUP BY 1, 2 ORDER BY 1 DESC, 2 DESC`),
        db.query(`SELECT year, month, COUNT(*) FILTER (WHERE closed_at IS NULL)::int AS open, COUNT(*)::int AS total
                  FROM tuik_corrections GROUP BY 1, 2`),
        db.query(`SELECT DISTINCT ON (p.y, p.m) p.y AS year, p.m AS month, i.created_at, i.file_name, i.mode
                  FROM tuik_imports i, LATERAL (SELECT (e->>'year')::int AS y, (e->>'month')::int AS m FROM jsonb_array_elements(i.periods) e) p
                  ORDER BY p.y, p.m, i.id DESC`)
    ]);
    const corr = new Map(c.rows.map(r => [TDB.periodKey(r.year, r.month), r]));
    const imps = new Map(imp.rows.map(r => [TDB.periodKey(r.year, r.month), r]));
    return {
        months: m.rows.map(r => {
            const k = TDB.periodKey(r.year, r.month);
            const cr = corr.get(k);
            const im = imps.get(k);
            return {
                year: r.year, month: r.month, label: T.periodLabel(r.year, r.month), rows: r.rows, units: Number(r.units),
                openCorrections: cr ? cr.open : 0, corrections: cr ? cr.total : 0,
                lastImport: im ? { created_at: im.created_at, file_name: im.file_name, mode: im.mode } : null
            };
        }),
        provinces: T.provinceList(),
        fields: FIELDS
    };
}

function likeOf(v) {
    return '%' + T.trUpper(T.cleanText(v)).replace(/[\\%_]/g, ch => '\\' + ch) + '%';
}

async function listRows(db, { year, month, il, marka, tip, page } = {}) {
    const p = parsePeriod(year, month);
    const where = ['tescil_yil = $1', 'tescil_ay = $2'];
    const params = [p.year, p.month];
    if (norm(il)) {
        if (/^\d{1,2}$/.test(norm(il))) {
            params.push(Number(norm(il)));
            where.push(`sehir_kodu = $${params.length}`);
        } else {
            params.push(likeOf(il));
            where.push(`UPPER(COALESCE(sehir_adi, '')) LIKE $${params.length}`);
        }
    }
    if (norm(marka)) { params.push(likeOf(marka)); where.push(`UPPER(COALESCE(marka, '')) LIKE $${params.length}`); }
    if (norm(tip)) { params.push(likeOf(tip)); where.push(`UPPER(COALESCE(tuik_model_adi, '')) LIKE $${params.length}`); }
    const pg = Math.max(1, Math.min(10000, Number(page) || 1));
    const w = where.join(' AND ');
    const [tot, rows, monthTot] = await Promise.all([
        db.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(satis_adet), 0)::bigint AS units FROM tuik_veri WHERE ${w}`, params),
        db.query(`SELECT * FROM tuik_veri WHERE ${w} ORDER BY sehir_kodu, marka, tuik_model_adi, id LIMIT ${PAGE_SIZE} OFFSET ${(pg - 1) * PAGE_SIZE}`, params),
        db.query(`SELECT COUNT(*)::int AS n, COALESCE(SUM(satis_adet), 0)::bigint AS units FROM tuik_veri WHERE tescil_yil = $1 AND tescil_ay = $2`, [p.year, p.month])
    ]);
    return {
        period: { year: p.year, month: p.month, label: p.label, rows: monthTot.rows[0].n, units: Number(monthTot.rows[0].units) },
        total: tot.rows[0].n,
        units: Number(tot.rows[0].units),
        page: pg,
        pageSize: PAGE_SIZE,
        rows: rows.rows.map(publicRow)
    };
}

async function listCorrections(db, { year, month } = {}) {
    const p = parsePeriod(year, month);
    const res = await db.query(
        `SELECT c.*, u.email AS created_by_email, u2.email AS closed_by_email,
                EXISTS (SELECT 1 FROM tuik_corrections l WHERE l.tuik_veri_id = c.tuik_veri_id AND l.id > c.id AND l.closed_at IS NULL) AS has_later
         FROM tuik_corrections c
         LEFT JOIN users u ON u.id = c.created_by
         LEFT JOIN users u2 ON u2.id = c.closed_by
         WHERE c.year = $1 AND c.month = $2 ORDER BY c.id DESC LIMIT 500`, [p.year, p.month]);
    return {
        period: { year: p.year, month: p.month, label: p.label },
        corrections: res.rows.map(c => ({
            id: c.id,
            rowId: c.tuik_veri_id,
            action: c.action,
            changes: c.action === 'update'
                ? (c.changed_fields || []).map(f => ({ field: f, label: FIELDS[f] || f, old: (c.old_values || {})[f], new: (c.new_values || {})[f] }))
                : [],
            row: publicRow(c.old_values || {}),
            reason: c.reason,
            unitsBefore: c.units_before == null ? null : Number(c.units_before),
            unitsAfter: c.units_after == null ? null : Number(c.units_after),
            created_at: c.created_at,
            created_by_email: c.created_by_email,
            closed_at: c.closed_at,
            closed_reason: c.closed_reason,
            closed_by_email: c.closed_by_email,
            undo_reason: c.undo_reason,
            canUndo: !c.closed_at && !c.has_later
        }))
    };
}

// ---------- Doğrulama ----------

function checkExpect(row, expect) {
    if (!expect || typeof expect !== 'object') throw T.userError('Kaydın görülen hali eksik. Sayfayı yenileyin.', 400);
    for (const f of FIELD_KEYS) {
        if (!(f in expect)) throw T.userError('Kaydın görülen hali eksik. Sayfayı yenileyin.', 400);
        if (norm(expect[f]) !== norm(row[f])) {
            throw T.userError('Bu kayıt siz bakarken değişmiş. Liste yenilendi; lütfen yeniden kontrol edin.', 409, { code: 'stale' });
        }
    }
}

// Değişiklikleri doğrular; yalnızca gerçekten değişen alanları döner ({ field: newValue }, il için sehir_adi dahil)
function validateChanges(catalog, row, changes, now = new Date()) {
    if (!changes || typeof changes !== 'object') throw T.userError('Değişiklik yok.', 400);
    const out = {};
    for (const f of Object.keys(changes)) {
        if (!FIELDS[f]) throw T.userError(`Bu alan düzeltilemez: ${f}`, 400);
    }
    if ('sehir_kodu' in changes) {
        const pr = T.resolveProvince(changes.sehir_kodu, null);
        if (pr.error) throw T.userError(pr.error, 400);
        if (pr.code !== Number(row.sehir_kodu)) { out.sehir_kodu = pr.code; out.sehir_adi = pr.name; }
    }
    let brandName = row.marka;
    if ('marka' in changes && T.keyOf(changes.marka) !== T.keyOf(row.marka)) {
        const b = T.resolveBrand(catalog, changes.marka);
        if (b.status === 'unmatched' || b.status === 'excluded' || !T.keyOf(changes.marka)) {
            throw T.userError(`"${T.cleanText(changes.marka)}" markası tanınmıyor. Listeden bir marka seçin; yeni bir marka gerekiyorsa önce "Eşleştirme kuralları" bölümünden tanımlayın.`, 400);
        }
        brandName = b.name;
        if (brandName !== row.marka) out.marka = brandName;
    }
    const tipChanged = 'tuik_model_adi' in changes && T.trUpper(T.cleanText(changes.tuik_model_adi)) !== T.trUpper(T.cleanText(row.tuik_model_adi));
    if (tipChanged || out.marka) {
        const tip = 'tuik_model_adi' in changes ? T.cleanText(changes.tuik_model_adi) : T.cleanText(row.tuik_model_adi);
        if (!tip) throw T.userError('Tip boş olamaz.', 400);
        const bKey = T.keyOf(brandName);
        const m = T.resolveModel(catalog, bKey, tip);
        if (m.status === 'unmatched') {
            const bucket = catalog.models.get(bKey);
            const sugg = bucket ? T.suggest(T.keyOf(tip), bucket.list).map(e => e.name) : [];
            throw T.userError(`"${tip}" tipi ${brandName} kataloğunda yok.`
                + (sugg.length ? ` Benzer tipler: ${sugg.join(', ')}.` : '')
                + ' Yeni bir tip gerekiyorsa önce "Eşleştirme kuralları" bölümünden tanımlayın.', 400, { suggestions: sugg });
        }
        if (m.name !== row.tuik_model_adi) out.tuik_model_adi = m.name;
    }
    if ('model_yili' in changes) {
        const v = norm(changes.model_yili);
        let y = null;
        if (v) {
            const parsed = T.parseModelYear(v);
            y = parsed && !parsed.error ? parsed.year : null;
            const max = now.getFullYear() + 1;
            if (!y || y < 1950 || y > max) throw T.userError(`Model yılı 1950 ile ${max} arasında olmalı.`, 400);
        }
        if ((y || null) !== (row.model_yili == null ? null : Number(row.model_yili))) out.model_yili = y;
    }
    if ('motor_hacmi_cc' in changes) {
        const v = norm(changes.motor_hacmi_cc);
        let cc = null;
        if (v) {
            cc = T.normalizeCc(v);
            if (!/^\d{2,5}(\.\d+)?$/.test(cc || '')) throw T.userError('Motor hacmi sayı olmalı (örnek: 3142).', 400);
        }
        if (norm(cc) !== norm(row.motor_hacmi_cc)) out.motor_hacmi_cc = cc;
    }
    if ('renk' in changes) {
        const v = T.trUpper(T.cleanText(changes.renk)).slice(0, 100) || null;
        if (norm(v) !== norm(row.renk)) out.renk = v;
    }
    if ('satis_adet' in changes) {
        const v = norm(changes.satis_adet);
        const n = /^\d{1,7}$/.test(v) ? Number(v) : NaN;
        if (!Number.isInteger(n) || n < 1 || n > MAX_UNITS) {
            throw T.userError(`Adet 1 ile ${MAX_UNITS} arasında bir tam sayı olmalı. Kaydı tamamen silmek için "Kaldır"ı kullanın.`, 400);
        }
        if (n !== Number(row.satis_adet)) out.satis_adet = n;
    }
    if (!Object.keys(out).length) throw T.userError('Değişiklik yok: girilen değerler kayıttakiyle aynı.', 400);
    return out;
}

// ---------- Yazma ----------

async function monthUnits(client, p) {
    const r = await client.query(
        `SELECT COALESCE(SUM(satis_adet), 0)::bigint AS units FROM tuik_veri WHERE tescil_yil = $1 AND tescil_ay = $2`, [p.year, p.month]);
    return Number(r.rows[0].units);
}

// Ayın satış özetini yeniden kurar ve toplamları karşılaştırır
async function rebuildAndVerify(client, p) {
    const sales = await TDB.rebuildMonthSales(client, [p.key]);
    const chk = await client.query(
        `SELECT (SELECT COALESCE(SUM(satis_adet), 0) FROM tuik_veri WHERE tescil_yil = $1 AND tescil_ay = $2)::bigint AS tuik,
                (SELECT COALESCE(SUM(quantity), 0) FROM sales_data WHERE year = $1 AND month = $2 AND data_source = ANY($3::text[]))::bigint AS sales`,
        [p.year, p.month, TDB.TUIK_SOURCES]);
    if (Number(chk.rows[0].tuik) !== Number(chk.rows[0].sales)) {
        throw new Error(`Doğrulama başarısız: ${p.label} kayıt toplamı ${chk.rows[0].tuik}, satış özeti ${chk.rows[0].sales}`);
    }
    return { units: Number(chk.rows[0].tuik), salesRows: sales.salesRows };
}

async function inTxn(pool, fn, onCommitted) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL lock_timeout = '15s'`);
        await client.query('SELECT pg_advisory_xact_lock($1)', [TDB.LOCK_KEY]);
        const out = await fn(client);
        await client.query('COMMIT');
        if (typeof onCommitted === 'function') { try { onCommitted(out); } catch (_) { /* önbellek temizliği */ } }
        return out;
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (_) { /* bağlantı kopmuş olabilir */ }
        throw err;
    } finally {
        client.release();
    }
}

async function lockRow(client, id) {
    if (!Number.isInteger(id) || id <= 0) throw T.userError('Geçersiz kayıt.', 400);
    const r = await client.query('SELECT * FROM tuik_veri WHERE id = $1 FOR UPDATE', [id]);
    if (!r.rows[0]) throw T.userError('Kayıt bulunamadı; silinmiş olabilir. Liste yenilendi.', 404, { code: 'stale' });
    return r.rows[0];
}

async function correctRow(pool, { id, expect, changes, reason }, { user, ip, now, onCommitted } = {}) {
    const why = cleanReason(reason);
    return inTxn(pool, async client => {
        const row = await lockRow(client, Number(id));
        checkExpect(row, expect);
        const catalog = await TDB.loadCatalog(client);
        const out = validateChanges(catalog, row, changes, now || new Date());
        const p = parsePeriod(row.tescil_yil, row.tescil_ay);
        const before = await monthUnits(client, p);

        const cols = Object.keys(out);
        await client.query(
            `UPDATE tuik_veri SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`,
            [row.id, ...cols.map(c => out[c])]);
        const after = await rebuildAndVerify(client, p);
        if (after.units !== before - Number(row.satis_adet) + Number(out.satis_adet != null ? out.satis_adet : row.satis_adet)) {
            throw new Error('Doğrulama başarısız: ay toplamı beklenen değerde değil');
        }
        const changed = cols.filter(c => c !== 'sehir_adi');
        const oldVals = { ...row };
        const newVals = { ...out };
        const ins = await client.query(
            `INSERT INTO tuik_corrections (tuik_veri_id, year, month, action, old_values, new_values, changed_fields, reason, units_before, units_after, created_by)
             VALUES ($1, $2, $3, 'update', $4, $5, $6, $7, $8, $9, $10) RETURNING id, created_at`,
            [row.id, p.year, p.month, JSON.stringify(oldVals), JSON.stringify(newVals), changed, why, before, after.units, userOf(user)]);
        const correctionId = ins.rows[0].id;
        await TDB.audit(client, user, ip, 'tuik.correction.update', 'tuik_veri', row.id, {
            correction: correctionId, period: p.label, reason: why,
            changes: Object.fromEntries(changed.map(f => [f, { old: row[f], new: out[f] }])),
            unitsBefore: before, unitsAfter: after.units
        });
        const fresh = (await client.query('SELECT * FROM tuik_veri WHERE id = $1', [row.id])).rows[0];
        return { correctionId, period: { year: p.year, month: p.month, label: p.label }, unitsBefore: before, unitsAfter: after.units,
            changes: changed.map(f => ({ field: f, label: FIELDS[f], old: row[f], new: out[f] })), row: publicRow(fresh) };
    }, onCommitted);
}

async function deleteRow(pool, { id, expect, reason }, { user, ip, onCommitted } = {}) {
    const why = cleanReason(reason);
    return inTxn(pool, async client => {
        const row = await lockRow(client, Number(id));
        checkExpect(row, expect);
        const p = parsePeriod(row.tescil_yil, row.tescil_ay);
        const before = await monthUnits(client, p);
        const left = await client.query(
            `SELECT COUNT(*)::int AS n FROM tuik_veri WHERE tescil_yil = $1 AND tescil_ay = $2 AND id <> $3`, [p.year, p.month, row.id]);
        if (!left.rows[0].n) {
            throw T.userError('Bu, ayın son kaydı. Ayın tüm kayıtları kaldırılamaz; ay tamamen yanlışsa "Ayı yeniden yükle" yolunu kullanın.', 400);
        }
        await client.query('DELETE FROM tuik_veri WHERE id = $1', [row.id]);
        const after = await rebuildAndVerify(client, p);
        if (after.units !== before - Number(row.satis_adet)) throw new Error('Doğrulama başarısız: ay toplamı beklenen değerde değil');
        const ins = await client.query(
            `INSERT INTO tuik_corrections (tuik_veri_id, year, month, action, old_values, new_values, changed_fields, reason, units_before, units_after, created_by)
             VALUES ($1, $2, $3, 'delete', $4, NULL, '{}', $5, $6, $7, $8) RETURNING id`,
            [row.id, p.year, p.month, JSON.stringify(row), why, before, after.units, userOf(user)]);
        const correctionId = ins.rows[0].id;
        await TDB.audit(client, user, ip, 'tuik.correction.delete', 'tuik_veri', row.id, {
            correction: correctionId, period: p.label, reason: why, row: publicRow(row), unitsBefore: before, unitsAfter: after.units
        });
        return { correctionId, period: { year: p.year, month: p.month, label: p.label }, unitsBefore: before, unitsAfter: after.units, row: publicRow(row) };
    }, onCommitted);
}

async function undoCorrection(pool, { id, reason }, { user, ip, onCommitted } = {}) {
    const why = cleanReason(reason);
    return inTxn(pool, async client => {
        const cid = Number(id);
        if (!Number.isInteger(cid) || cid <= 0) throw T.userError('Geçersiz düzeltme.', 400);
        const c = (await client.query('SELECT * FROM tuik_corrections WHERE id = $1 FOR UPDATE', [cid])).rows[0];
        if (!c) throw T.userError('Düzeltme bulunamadı.', 404);
        if (c.closed_at) {
            throw T.userError(c.closed_reason === 'replaced'
                ? 'Bu ay daha sonra yeniden yüklendiği için bu düzeltme geri alınamaz.'
                : 'Bu düzeltme zaten geri alınmış.', 409);
        }
        const later = await client.query(
            `SELECT id FROM tuik_corrections WHERE tuik_veri_id = $1 AND id > $2 AND closed_at IS NULL ORDER BY id DESC LIMIT 1`,
            [c.tuik_veri_id, c.id]);
        if (later.rows[0]) {
            throw T.userError('Bu kayıtta daha sonra yapılmış bir düzeltme var. Önce en son düzeltmeyi geri alın.', 409);
        }
        const p = parsePeriod(c.year, c.month);
        const before = await monthUnits(client, p);
        const oldV = c.old_values || {};
        let expectedAfter;
        if (c.action === 'update') {
            const row = (await client.query('SELECT * FROM tuik_veri WHERE id = $1 FOR UPDATE', [c.tuik_veri_id])).rows[0];
            if (!row) throw T.userError('Düzeltilen kayıt artık yok; geri alınamaz.', 409);
            const fields = [...(c.changed_fields || [])];
            for (const f of fields) {
                if (norm(row[f]) !== norm((c.new_values || {})[f])) {
                    throw T.userError('Kayıt bu düzeltmeden sonra başka bir yolla değişmiş; geri alınamaz.', 409);
                }
            }
            if (fields.includes('sehir_kodu')) fields.push('sehir_adi');
            await client.query(
                `UPDATE tuik_veri SET ${fields.map((f, i) => `${f} = $${i + 2}`).join(', ')} WHERE id = $1`,
                [c.tuik_veri_id, ...fields.map(f => (oldV[f] === undefined ? null : oldV[f]))]);
            expectedAfter = before - Number(row.satis_adet) + Number(fields.includes('satis_adet') ? oldV.satis_adet : row.satis_adet);
        } else {
            const exists = await client.query('SELECT 1 FROM tuik_veri WHERE id = $1', [c.tuik_veri_id]);
            if (exists.rowCount) throw T.userError('Kaldırılan kayıt zaten yerinde; geri alınamaz.', 409);
            await client.query(`INSERT INTO tuik_veri SELECT * FROM jsonb_populate_record(NULL::tuik_veri, $1::jsonb)`, [JSON.stringify(oldV)]);
            expectedAfter = before + Number(oldV.satis_adet || 0);
        }
        const after = await rebuildAndVerify(client, p);
        if (after.units !== expectedAfter) throw new Error('Doğrulama başarısız: ay toplamı beklenen değerde değil');
        await client.query(
            `UPDATE tuik_corrections SET closed_at = NOW(), closed_reason = 'undone', closed_by = $2, undo_reason = $3 WHERE id = $1`,
            [c.id, userOf(user), why]);
        await TDB.audit(client, user, ip, 'tuik.correction.undo', 'tuik_correction', c.id, {
            period: p.label, action: c.action, row: c.tuik_veri_id, reason: why, unitsBefore: before, unitsAfter: after.units
        });
        return { correctionId: c.id, action: c.action, period: { year: p.year, month: p.month, label: p.label }, unitsBefore: before, unitsAfter: after.units };
    }, onCommitted);
}

module.exports = {
    months,
    listRows,
    listCorrections,
    correctRow,
    deleteRow,
    undoCorrection,
    validateChanges,
    FIELDS,
    REASON_MIN,
    PAGE_SIZE
};
