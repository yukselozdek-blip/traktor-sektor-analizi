'use strict';
// Yönetim paneli aylık TÜİK yüklemesi (/api/admin/console/tuik/*): yetki, önizleme, tek işlemle yazma,
// yüklenmiş ayın ikinci kez yüklenmesinin engellenmesi, gerekçeli ve onaylı yeniden yükleme, hata durumunda geri alma,
// eşleştirme kurallarının sonraki aya uygulanması, kayıt kayıt düzeltme ve geri alma, denetim kaydı ve
// toplu içe aktarmanın (import-tuik.js) aylık veriyi koruması.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const xlsx = require('xlsx');
const { startServer, SKIP_DB, SKIP_REASON } = require('./helpers');
const { provinces } = require('../database/seed-data');

const SAMPLE = path.join(__dirname, 'fixtures', 'tuik', 'tarmak_2021_11_ornek.tsv');
const HEADER = ['YIL', 'AY', 'İL KODU', 'İL ADI', 'TAŞIT CİNSİ', 'MARKA', 'TİP', 'YAKIT TÜRÜ', 'KULLANIM AMACI', 'MODEL YILI', 'MOTOR SİLİNDİR HACMİ', 'RENK', 'SAYI'];
const row = (o = {}) => {
    const base = { YIL: 2021, AY: 12, 'İL KODU': 1, 'İL ADI': 'ADANA', 'TAŞIT CİNSİ': 'TRAKTÖR', MARKA: 'BAŞAK', 'TİP': '2075 BK (KABİNLİ, 4WD)',
        'YAKIT TÜRÜ': 'DİZEL', 'KULLANIM AMACI': 'HUSUSİ', 'MODEL YILI': 2021, 'MOTOR SİLİNDİR HACMİ': 3142, RENK: 'KIRMIZI', SAYI: 3 };
    const v = { ...base, ...o };
    return HEADER.map(h => v[h]);
};
function xlsxFile(title, rows) {
    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet([[title], [], HEADER, ...rows]), 'TARMAK');
    return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

describe('aylık TÜİK yükleme (tuik-import)', { skip: SKIP_DB && SKIP_REASON }, () => {
    let s, superUser, admin;
    const sample = fs.readFileSync(SAMPLE);

    const upload = (step, buf, token, query = '') => s.api('POST', `/api/admin/console/tuik/${step}${query}`, {
        token, rawBody: buf, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('tarmak_202111.tsv') }
    });
    const commitQuery = (summary, extra = '') =>
        `?sha=${summary.file.sha256}&units=${summary.totals.importedUnits}&unmatched=${summary.unmatchedCount}${extra}`;
    const count = async (sql, params = []) => Number((await s.pool.query(sql, params)).rows[0].n);

    before(async () => {
        s = await startServer();
        superUser = await s.createUserWithToken({ role: 'admin' });
        await s.pool.query('UPDATE users SET is_superuser = true WHERE id = $1', [superUser.id]);
        admin = await s.createUserWithToken({ role: 'admin' });
        for (const p of provinces) {
            await s.pool.query(`INSERT INTO provinces (name, plate_code, region) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [p.name, p.plate_code, p.region]);
        }
        // Küçük teknik katalog (örnek dosyadaki bazı tipler)
        await s.pool.query(`INSERT INTO teknik_veri (marka, model, tuik_model_adi, motor_gucu_hp, koruma, cekis_tipi, vites_sayisi, kullanim_alani) VALUES
            ('BAŞAK', '2075 BK', '2075 BK (KABİNLİ, 4WD)', 72, 'Kabin', '4wd', '16+8', 'Tarla'),
            ('DEUTZ', '5125', '5125 E', 125, 'Kabin', '4wd', '', 'Tarla'),
            ('DİGER', 'DİGER', 'DİGER', NULL, '', '', '', '')`);
        // Geçmiş: Ekim 2021 (önceki ay) ve toplu içe aktarmadan gelmiş eski bir Kasım 2021 kaydı
        await s.pool.query(`INSERT INTO tuik_veri (marka, tuik_model_adi, tescil_yil, tescil_ay, sehir_kodu, sehir_adi, satis_adet) VALUES
            ('BAŞAK', '2075 BK (KABİNLİ, 4WD)', 2021, 10, 1, 'ADANA', 2000),
            ('BAŞAK', '2075 BK (KABİNLİ, 4WD)', 2021, 11, 1, 'ADANA', 999)`);
        const b = (await s.pool.query(`INSERT INTO brands (name, slug) VALUES ('BAŞAK', 'basak-tuik-test') ON CONFLICT DO NOTHING RETURNING id`)).rows[0];
        const brandId = b ? b.id : (await s.pool.query(`SELECT id FROM brands WHERE name = 'BAŞAK'`)).rows[0].id;
        await s.pool.query(`INSERT INTO sales_data (brand_id, year, month, quantity, data_source) VALUES ($1, 2021, 11, 999, 'TuikRapor_Excel'), ($1, 2021, 11, 7, 'TurkTractor')`, [brandId]);
    });
    after(async () => { if (s) await s.stop(); });

    it('1. yalnızca superuser: yönetici ve oturumsuz istek reddedilir', async () => {
        assert.equal((await s.api('GET', '/api/admin/console/tuik/status')).status, 401);
        assert.equal((await s.api('GET', '/api/admin/console/tuik/status', { token: admin.token })).status, 403);
        assert.equal((await upload('preview', sample, admin.token)).status, 403);
        assert.equal((await s.api('POST', '/api/admin/console/tuik/rules/brand', { token: admin.token, body: { raw: 'X', action: 'exclude' } })).status, 403);
        const ok = await s.api('GET', '/api/admin/console/tuik/status', { token: superUser.token });
        assert.equal(ok.status, 200, ok.text);
    });

    it('2. önizleme hiçbir şey yazmaz; eşleşmeyenleri, mevcut ayı ve karşılaştırmayı gösterir', async () => {
        const before = await count('SELECT COUNT(*) AS n FROM tuik_veri');
        const r = await upload('preview', sample, superUser.token);
        assert.equal(r.status, 200, r.text);
        const sm = r.json.summary;
        assert.equal(sm.totals.fileUnits, 2091);
        assert.equal(sm.totals.excludedUnits, 40);
        assert.equal(sm.totals.importedUnits, 2051);
        assert.equal(sm.errorCount, 0);
        assert.ok(sm.unmatchedCount > 0);
        assert.ok(sm.unmatchedModels.some(u => u.brand === 'DEUTZ' && u.raw === '5125'));
        const c = sm.compare[0];
        assert.equal(c.existing.units, 999);
        assert.equal(c.prev.units, 2000);
        assert.equal(sm.blocked, true, 'Kasım 2021 zaten yüklü');
        assert.deepEqual(sm.existingPeriods.map(p => [p.label, p.units]), [['Kasım 2021', 999]]);
        assert.equal(sm.replaceConfirmText, 'KASIM 2021');
        assert.ok(sm.warnings.some(w => /TurkTractor/.test(w)));
        assert.equal(await count('SELECT COUNT(*) AS n FROM tuik_veri'), before);
        assert.equal(await count('SELECT COUNT(*) AS n FROM tuik_imports'), 0);
    });

    it('3. eşleşmeyen varken onaysız yazılmaz; yanlış dosya/özetle yazılmaz', async () => {
        const sm = (await upload('preview', sample, superUser.token)).json.summary;
        const r = await upload('commit', sample, superUser.token, commitQuery(sm));
        assert.equal(r.status, 409, r.text);
        const wrongSha = await upload('commit', sample, superUser.token, `?sha=${'a'.repeat(64)}&units=${sm.totals.importedUnits}&unmatched=${sm.unmatchedCount}&allow_unmatched=1`);
        assert.equal(wrongSha.status, 409);
        const wrongUnits = await upload('commit', sample, superUser.token, `?sha=${sm.file.sha256}&units=1&unmatched=${sm.unmatchedCount}&allow_unmatched=1`);
        assert.equal(wrongUnits.status, 409);
        assert.equal((await upload('commit', sample, superUser.token)).status, 400);
        assert.equal(await count('SELECT COUNT(*) AS n FROM tuik_imports'), 0);
    });

    it('4. kural tanımlanır: katalogda olmayan hedef reddedilir; takma ad ve yeni model kaydedilir, denetlenir', async () => {
        const bad = await s.api('POST', '/api/admin/console/tuik/rules/model', { token: superUser.token, body: { brand: 'DEUTZ', raw: '5125', action: 'alias', target: 'YOK' } });
        assert.equal(bad.status, 400);
        const a = await s.api('POST', '/api/admin/console/tuik/rules/model', { token: superUser.token, body: { brand: 'deutz', raw: '5125', action: 'alias', target: '5125 e' } });
        assert.equal(a.status, 200, a.text);
        assert.equal(a.json.rule.target_model, '5125 E');
        const n = await s.api('POST', '/api/admin/console/tuik/rules/model', {
            token: superUser.token, body: { brand: 'KUBOTA', raw: 'M7040', action: 'new', teknik: { motor_gucu_hp: '70', cekis_tipi: '4wd', koruma: 'Kabin' } }
        });
        assert.equal(n.status, 400, 'KUBOTA bu küçük katalogda yok');
        const nb = await s.api('POST', '/api/admin/console/tuik/rules/brand', { token: superUser.token, body: { raw: 'KUBOTA', action: 'new' } });
        assert.equal(nb.status, 200, nb.text);
        const n2 = await s.api('POST', '/api/admin/console/tuik/rules/model', {
            token: superUser.token, body: { brand: 'KUBOTA', raw: 'M7040', action: 'new', teknik: { motor_gucu_hp: '70', cekis_tipi: '4wd', koruma: 'Kabin' } }
        });
        assert.equal(n2.status, 200, n2.text);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM teknik_veri WHERE kaynak = 'panel' AND tuik_model_adi = 'M7040' AND motor_gucu_hp = 70`), 1);
        const rules = await s.api('GET', '/api/admin/console/tuik/rules', { token: superUser.token });
        assert.equal(rules.json.modelRules.length, 2);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM admin_audit_log WHERE action LIKE 'tuik.rule.%'`), 3);
        const cat = await s.api('GET', '/api/admin/console/tuik/catalog?brand=Deutz', { token: superUser.token });
        assert.deepEqual(cat.json.models.map(m => m.name), ['5125 E']);
    });

    it('5. yüklü ay normal yolla yazılamaz; gerekçe ve ay adıyla yeniden yüklenir, TÜİK dışı kaynak korunur, denetlenir', async () => {
        const sm = (await upload('preview', sample, superUser.token)).json.summary;
        assert.ok(sm.ruleHits.model > 0);
        const blocked = await upload('commit', sample, superUser.token, commitQuery(sm, '&allow_unmatched=1'));
        assert.equal(blocked.status, 409, blocked.text);
        assert.equal(blocked.json.code, 'month_exists');
        const reason = encodeURIComponent('TÜİK düzeltilmiş dosya yayımladı');
        const short = await upload('commit', sample, superUser.token, commitQuery(sm, `&allow_unmatched=1&mode=replace&reason=kisa&confirm=KASIM%202021`));
        assert.equal(short.status, 400, short.text);
        const wrong = await upload('commit', sample, superUser.token, commitQuery(sm, `&allow_unmatched=1&mode=replace&reason=${reason}&confirm=ARALIK%202021`));
        assert.equal(wrong.status, 400, wrong.text);
        assert.equal(await count('SELECT SUM(satis_adet) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 11'), 999, 'reddedilen istekler hiçbir şey değiştirmez');
        assert.equal(await count('SELECT COUNT(*) AS n FROM tuik_imports'), 0);
        const r = await upload('commit', sample, superUser.token, commitQuery(sm, `&allow_unmatched=1&mode=replace&reason=${reason}&confirm=kas%C4%B1m%202021`));
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.result.mode, 'replace');
        assert.equal(r.json.result.importedUnits, 2051);
        assert.equal(r.json.result.replacedUnits, 999);
        assert.equal(await count('SELECT SUM(satis_adet) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 11'), 2051);
        assert.equal(await count('SELECT SUM(satis_adet) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 10'), 2000);
        assert.equal(await count(`SELECT SUM(quantity) AS n FROM sales_data WHERE year = 2021 AND month = 11 AND data_source = 'TUIK_Aylik'`), 2051);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM sales_data WHERE year = 2021 AND month = 11 AND data_source = 'TuikRapor_Excel'`), 0);
        assert.equal(await count(`SELECT SUM(quantity) AS n FROM sales_data WHERE year = 2021 AND month = 11 AND data_source = 'TurkTractor'`), 7);
        // Kural uygulanmış: DEUTZ 5125 katalog adıyla, ham adı korunarak
        assert.ok(await count(`SELECT COUNT(*) AS n FROM tuik_veri WHERE marka = 'DEUTZ' AND tuik_model_adi = '5125 E' AND ham_tip = '5125'`) > 0);
        assert.ok(await count(`SELECT COUNT(*) AS n FROM tuik_veri WHERE model_yili = 2018 AND model_yili_ham = '2018-'`) > 0);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM tuik_veri WHERE yakit_turu = 'BENZİNLİ'`), 0);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'tuik.import.replace'`), 1);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM tuik_imports WHERE mode = 'replace' AND reason = 'TÜİK düzeltilmiş dosya yayımladı'`), 1);
        const st = await s.api('GET', '/api/admin/console/tuik/status', { token: superUser.token });
        assert.equal(st.json.latest.label, 'Kasım 2021');
        assert.equal(st.json.imports.length, 1);
        assert.equal(st.json.imports[0].mode, 'replace');
    });

    it('6. aynı dosya ikinci kez yüklenemez; yeniden yükleme çift kayıt üretmez', async () => {
        const sm = (await upload('preview', sample, superUser.token)).json.summary;
        assert.ok(sm.sameFileImport, 'aynı dosyanın daha önce yüklendiği gösterilir');
        const again = await upload('commit', sample, superUser.token, commitQuery(sm, '&allow_unmatched=1'));
        assert.equal(again.status, 409, again.text);
        assert.equal(again.json.code, 'month_exists');
        const r = await upload('commit', sample, superUser.token,
            commitQuery(sm, `&allow_unmatched=1&mode=replace&reason=${encodeURIComponent('Deneme amaçlı yeniden yükleme')}&confirm=KASIM%202021`));
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.result.replacedUnits, 2051);
        assert.equal(await count('SELECT SUM(satis_adet) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 11'), 2051);
        assert.equal(await count(`SELECT SUM(quantity) AS n FROM sales_data WHERE year = 2021 AND month = 11 AND data_source = 'TUIK_Aylik'`), 2051);
    });

    it('7. hatalı dosya hiçbir şey yazmaz (satır hatası 422, geri alma)', async () => {
        const buf = xlsxFile('Trafiğe kaydı yapılan traktörler, Aralık 2021', [row(), row({ 'İL KODU': 6, 'İL ADI': 'İSTANBUL' })]);
        const p = await upload('preview', buf, superUser.token);
        assert.equal(p.status, 200, p.text);
        assert.equal(p.json.summary.errorCount, 1);
        assert.equal(p.json.summary.errors[0].line, 5);
        const sm = p.json.summary;
        const c = await upload('commit', buf, superUser.token, commitQuery(sm, '&allow_unmatched=1'));
        assert.equal(c.status, 422);
        assert.equal(await count('SELECT COUNT(*) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 12'), 0);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM tuik_imports`), 2);
        const junk = await upload('preview', Buffer.from('merhaba dünya'), superUser.token);
        assert.equal(junk.status, 422);
    });

    it('8. sonraki ay (xlsx): kurallar otomatik uygulanır, yazılır; hariç tutulan marka listelenir', async () => {
        await s.api('POST', '/api/admin/console/tuik/rules/brand', { token: superUser.token, body: { raw: 'KUBA', action: 'exclude' } });
        const buf = xlsxFile('Trafiğe kaydı yapılan traktörler, Aralık 2021', [
            row(), row({ MARKA: 'DEUTZ', 'TİP': '5125', SAYI: 2 }), row({ MARKA: 'KUBOTA', 'TİP': 'M7040', SAYI: 1 }), row({ MARKA: 'KUBA', 'TİP': 'X', SAYI: 5 })
        ]);
        const p = await upload('preview', buf, superUser.token);
        assert.equal(p.status, 200, p.text);
        const sm = p.json.summary;
        assert.equal(sm.unmatchedCount, 0, JSON.stringify(sm.unmatchedModels));
        assert.ok(sm.excluded.some(e => e.reason === 'marka_haric' && e.units === 5));
        const c = await upload('commit', buf, superUser.token, commitQuery(sm));
        assert.equal(c.status, 200, c.text);
        assert.equal(await count('SELECT SUM(satis_adet) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 12'), 6);
        // Yeni model teknik bilgisi satış tablosuna yansır (70 HP → 70-79, kabinli)
        assert.equal(await count(`SELECT COUNT(*) AS n FROM sales_data sd JOIN brands b ON b.id = sd.brand_id
            WHERE sd.year = 2021 AND sd.month = 12 AND UPPER(b.name) = 'KUBOTA' AND sd.hp_range = '70-79' AND sd.cabin_type = 'kabinli' AND sd.quantity = 1`), 1);
    });

    it('9. kural silinir; paneldeki yeni model kaydı da kalkar; denetlenir', async () => {
        const rules = (await s.api('GET', '/api/admin/console/tuik/rules', { token: superUser.token })).json;
        const m = rules.modelRules.find(r => r.raw_name === 'M7040');
        const d = await s.api('DELETE', `/api/admin/console/tuik/rules/model/${m.id}`, { token: superUser.token });
        assert.equal(d.status, 200, d.text);
        assert.equal(d.json.removedTeknik, 1);
        assert.equal((await s.api('DELETE', `/api/admin/console/tuik/rules/model/${m.id}`, { token: superUser.token })).status, 404);
        assert.equal((await s.api('DELETE', '/api/admin/console/tuik/rules/x/1', { token: superUser.token })).status, 400);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'tuik.rule.model.delete'`), 1);
    });

    // ---------- Yüklenmiş ayı düzeltme ----------
    const FIELDS = ['sehir_kodu', 'marka', 'tuik_model_adi', 'model_yili', 'motor_hacmi_cc', 'renk', 'satis_adet'];
    const expectOf = r => Object.fromEntries(FIELDS.map(f => [f, r[f]]));
    const novSums = async () => ({
        tuik: await count('SELECT COALESCE(SUM(satis_adet), 0) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 11'),
        sales: await count(`SELECT COALESCE(SUM(quantity), 0) AS n FROM sales_data WHERE year = 2021 AND month = 11 AND data_source = 'TUIK_Aylik'`),
        other: await count(`SELECT COALESCE(SUM(quantity), 0) AS n FROM sales_data WHERE year = 2021 AND month = 11 AND data_source = 'TurkTractor'`)
    });
    const findRows = async (q) => {
        const r = await s.api('GET', `/api/admin/console/tuik/rows?year=2021&month=11&${q}`, { token: superUser.token });
        assert.equal(r.status, 200, r.text);
        return r.json;
    };
    const post = (url, body, token = superUser.token) => s.api('POST', url, { token, body });

    it('10. düzeltme ekranı yalnızca superuser içindir', async () => {
        for (const [m, u] of [['GET', '/api/admin/console/tuik/months'], ['GET', '/api/admin/console/tuik/rows?year=2021&month=11'],
            ['GET', '/api/admin/console/tuik/corrections?year=2021&month=11'], ['POST', '/api/admin/console/tuik/rows/1/correct'],
            ['POST', '/api/admin/console/tuik/rows/1/delete'], ['POST', '/api/admin/console/tuik/corrections/1/undo']]) {
            assert.equal((await s.api(m, u, { body: m === 'POST' ? {} : undefined })).status, 401, u);
            assert.equal((await s.api(m, u, { token: admin.token, body: m === 'POST' ? {} : undefined })).status, 403, u);
        }
        const months = await s.api('GET', '/api/admin/console/tuik/months', { token: superUser.token });
        assert.equal(months.status, 200, months.text);
        const nov = months.json.months.find(x => x.year === 2021 && x.month === 11);
        assert.equal(nov.units, 2051);
        assert.equal(months.json.provinces.length, 81);
    });

    it('11. tek kayıt düzeltilir: satış tablosu yeniden kurulur, eski ve yeni değer saklanır, hatalı giriş reddedilir', async () => {
        const list = await findRows('il=1&marka=BA%C5%9EAK&tip=2075%20BK%20(KAB');
        assert.ok(list.total >= 1);
        const r0 = list.rows[0];
        const url = `/api/admin/console/tuik/rows/${r0.id}/correct`;
        const before = await novSums();
        // Gerekçesiz, değişikliksiz, sıfır adet, bilinmeyen tip ve eski görünüm reddedilir
        assert.equal((await post(url, { expect: expectOf(r0), changes: { satis_adet: r0.satis_adet + 2 } })).status, 400);
        assert.equal((await post(url, { expect: expectOf(r0), changes: { satis_adet: r0.satis_adet }, reason: 'Deneme gerekçe' })).status, 400);
        assert.equal((await post(url, { expect: expectOf(r0), changes: { satis_adet: 0 }, reason: 'Deneme gerekçe' })).status, 400);
        const badTip = await post(url, { expect: expectOf(r0), changes: { tuik_model_adi: '2075 BK (KABİNLİ, 4WD) XL' }, reason: 'Deneme gerekçe' });
        assert.equal(badTip.status, 400);
        assert.ok(Array.isArray(badTip.json.suggestions) && badTip.json.suggestions.length > 0, badTip.text);
        const stale = await post(url, { expect: { ...expectOf(r0), satis_adet: 9999 }, changes: { satis_adet: 1 }, reason: 'Deneme gerekçe' });
        assert.equal(stale.status, 409);
        assert.equal(stale.json.code, 'stale');
        assert.deepEqual(await novSums(), before, 'reddedilen düzeltmeler hiçbir şey değiştirmez');
        // Adet ve il düzeltmesi
        const ok = await post(url, { expect: expectOf(r0), changes: { satis_adet: r0.satis_adet + 2, sehir_kodu: 6 }, reason: 'TÜİK düzeltme listesi' });
        assert.equal(ok.status, 200, ok.text);
        assert.equal(ok.json.result.unitsBefore, before.tuik);
        assert.equal(ok.json.result.unitsAfter, before.tuik + 2);
        assert.equal(ok.json.result.row.sehir_adi, 'ANKARA');
        const after = await novSums();
        assert.equal(after.tuik, before.tuik + 2);
        assert.equal(after.sales, after.tuik, 'satış tablosu TÜİK verisiyle aynı toplamda');
        assert.equal(after.other, before.other, 'TÜİK dışı kaynak korunur');
        const c = (await s.pool.query(`SELECT * FROM tuik_corrections WHERE id = $1`, [ok.json.result.correctionId])).rows[0];
        assert.equal(c.old_values.satis_adet, r0.satis_adet);
        assert.equal(c.new_values.satis_adet, r0.satis_adet + 2);
        assert.deepEqual([...c.changed_fields].sort(), ['satis_adet', 'sehir_kodu']);
        assert.equal(c.created_by, superUser.id);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'tuik.correction.update'`), 1);
        // Marka ve tip birlikte düzeltilir; satış tablosunda yeni markaya geçer
        const r1 = ok.json.result.row;
        const deutzBefore = await count(`SELECT COALESCE(SUM(sd.quantity), 0) AS n FROM sales_data sd JOIN brands b ON b.id = sd.brand_id
            WHERE sd.year = 2021 AND sd.month = 11 AND sd.data_source = 'TUIK_Aylik' AND UPPER(b.name) = 'DEUTZ'`);
        const br = await post(url, { expect: expectOf(r1), changes: { marka: 'deutz', tuik_model_adi: '5125 e' }, reason: 'Marka yanlış girilmiş' });
        assert.equal(br.status, 200, br.text);
        assert.equal(br.json.result.row.marka, 'DEUTZ');
        assert.equal(br.json.result.row.tuik_model_adi, '5125 E');
        assert.equal(await count(`SELECT COALESCE(SUM(sd.quantity), 0) AS n FROM sales_data sd JOIN brands b ON b.id = sd.brand_id
            WHERE sd.year = 2021 AND sd.month = 11 AND sd.data_source = 'TUIK_Aylik' AND UPPER(b.name) = 'DEUTZ'`), deutzBefore + r1.satis_adet);
    });

    it('12. kayıt kaldırılır ve düzeltmeler sondan başa geri alınır; ay eski haline döner', async () => {
        const start = await novSums();
        const r = (await findRows('marka=T%C3%9CMOSAN')).rows[0];
        const del = await post(`/api/admin/console/tuik/rows/${r.id}/delete`, { expect: expectOf(r), reason: 'Mükerrer kayıt' });
        assert.equal(del.status, 200, del.text);
        assert.equal((await novSums()).tuik, start.tuik - r.satis_adet);
        assert.equal((await novSums()).sales, start.tuik - r.satis_adet);
        const list = (await s.api('GET', '/api/admin/console/tuik/corrections?year=2021&month=11', { token: superUser.token })).json.corrections;
        assert.equal(list.length, 3);
        const [d, upd2, upd1] = list;
        assert.equal(d.action, 'delete');
        assert.equal(upd1.canUndo, false, 'aynı kayıtta daha yeni düzeltme var');
        assert.equal(upd2.canUndo, true);
        const undo = id => post(`/api/admin/console/tuik/corrections/${id}/undo`, { reason: 'Yanlışlıkla yapılmış' });
        assert.equal((await post(`/api/admin/console/tuik/corrections/${d.id}/undo`, {})).status, 400, 'gerekçe zorunlu');
        assert.equal((await undo(upd1.id)).status, 409, 'sıra dışı geri alma reddedilir');
        assert.equal((await undo(d.id)).status, 200);
        assert.equal(await count('SELECT satis_adet AS n FROM tuik_veri WHERE id = $1', [r.id]), r.satis_adet, 'kaldırılan kayıt aynı kimlikle geri gelir');
        assert.equal((await undo(upd2.id)).status, 200);
        assert.equal((await undo(upd1.id)).status, 200);
        assert.equal((await undo(upd1.id)).status, 409, 'ikinci kez geri alınamaz');
        const back = (await s.pool.query('SELECT * FROM tuik_veri WHERE id = $1', [upd1.rowId])).rows[0];
        assert.equal(back.marka, 'BAŞAK');
        assert.equal(back.sehir_kodu, 1);
        assert.equal(back.sehir_adi, 'ADANA');
        const end = await novSums();
        assert.equal(end.tuik, 2051);
        assert.equal(end.sales, 2051);
        assert.equal(end.other, 7);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'tuik.correction.undo'`), 3);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'tuik.correction.delete'`), 1);
    });

    it('13. ayın son kaydı silinemez; ayı yeniden yüklemek açık düzeltmeleri kapatır', async () => {
        const decSum = () => count('SELECT COALESCE(SUM(satis_adet), 0) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 12');
        const dec = (await s.api('GET', '/api/admin/console/tuik/rows?year=2021&month=12', { token: superUser.token })).json.rows;
        assert.ok(dec.length >= 2);
        const removed = [];
        for (const x of dec.slice(1)) {
            const d = await post(`/api/admin/console/tuik/rows/${x.id}/delete`, { expect: expectOf(x), reason: 'Deneme amaçlı' });
            assert.equal(d.status, 200, d.text);
            removed.push(d.json.result.correctionId);
        }
        const last = await post(`/api/admin/console/tuik/rows/${dec[0].id}/delete`, { expect: expectOf(dec[0]), reason: 'Deneme amaçlı' });
        assert.equal(last.status, 400, last.text);
        for (const id of removed) {
            assert.equal((await post(`/api/admin/console/tuik/corrections/${id}/undo`, { reason: 'Deneme bitti' })).status, 200);
        }
        assert.equal(await decSum(), 6);
        const r = (await findRows('il=6')).rows[0];
        const c = await post(`/api/admin/console/tuik/rows/${r.id}/correct`, { expect: expectOf(r), changes: { renk: 'MAVİ' + (r.renk === 'MAVİ' ? ' AÇIK' : '') }, reason: 'Renk yanlış' });
        assert.equal(c.status, 200, c.text);
        const sm = (await upload('preview', sample, superUser.token)).json.summary;
        const rep = await upload('commit', sample, superUser.token,
            commitQuery(sm, `&allow_unmatched=1&mode=replace&reason=${encodeURIComponent('TÜİK revize dosya yayımladı')}&confirm=KASIM%202021`));
        assert.equal(rep.status, 200, rep.text);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM tuik_corrections WHERE year = 2021 AND month = 11 AND closed_at IS NULL`), 0);
        const u = await post(`/api/admin/console/tuik/corrections/${c.json.result.correctionId}/undo`, { reason: 'Geri almayı dene' });
        assert.equal(u.status, 409);
        assert.equal((await novSums()).tuik, 2051);
    });

    it('14. toplu içe aktarma (import-tuik.js) Excel’de olmayan aylık veriyi ve panel teknik kayıtlarını korur', async () => {
        await s.pool.query(`INSERT INTO teknik_veri (marka, model, tuik_model_adi, motor_gucu_hp, kaynak) VALUES ('SOLIS', 'S75', 'SOLIS 75', 75, 'panel')`);
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuik-full-'));
        const file = path.join(dir, 'TuikRapor.xlsx');
        const wb = xlsx.utils.book_new();
        xlsx.utils.book_append_sheet(wb, xlsx.utils.json_to_sheet([
            { Marka: 'BAŞAK', TuikModelAdi: '2075 BK (KABİNLİ, 4WD)', TescilYil: 2021, TescilAy: 10, SehirKodu: 1, SehirAdi: 'ADANA', ModelYili: 2021, MotorHacmiCC: '3142', Renk: 'KIRMIZI', SatisAdet: 50 }
        ]), 'TuikVeri');
        xlsx.utils.book_append_sheet(wb, xlsx.utils.json_to_sheet([
            { Marka: 'BAŞAK', Model: '2075 BK', TuikModelAdi: '2075 BK (KABİNLİ, 4WD)', FiyatUSD: '', EmisyonSeviyesi: '', CekisTipi: '4wd', Koruma: 'Kabin', VitesSayisi: '16+8', Mensei: '', KullanimAlani: 'Tarla', MotorMarka: '', SilindirSayisi: '', MotorGucuHP: 72, MotorDevriRPM: '', MaksimumTork: '', DepoHacmiLT: '', HidrolikKaldirma: '', Agirlik: '', DingilMesafesi: '', Uzunluk: '', Yukseklik: '', Genislik: '', ModelYillari: '' }
        ]), 'TeknikVeri');
        xlsx.writeFile(wb, file);
        const out = await new Promise((resolve, reject) => {
            const c = spawn(process.execPath, ['-e', `require('./import-tuik.js').importExcel().then(r => console.log('RESULT ' + JSON.stringify(r)), e => { console.log('ERR ' + e.message); process.exit(1); })`], {
                cwd: path.join(__dirname, '..'),
                env: { ...process.env, DATABASE_URL: s.pool.options.connectionString, TUIK_EXCEL_PATH: file }
            });
            let buf = '';
            c.stdout.on('data', d => { buf += d; }); c.stderr.on('data', d => { buf += d; });
            c.on('exit', () => resolve(buf)); c.on('error', reject);
            setTimeout(() => { c.kill(); reject(new Error('import zaman aşımı:\n' + buf)); }, 60000).unref();
        });
        fs.rmSync(dir, { recursive: true, force: true });
        assert.match(out, /RESULT/, out.slice(-1500));
        // Ekim 2021 Excel'den yeniden yazıldı; Kasım ve Aralık 2021 (aylık yükleme) korundu
        assert.equal(await count('SELECT SUM(satis_adet) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 10'), 50);
        assert.equal(await count('SELECT SUM(satis_adet) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 11'), 2051);
        assert.equal(await count('SELECT SUM(satis_adet) AS n FROM tuik_veri WHERE tescil_yil = 2021 AND tescil_ay = 12'), 6);
        assert.equal(await count(`SELECT SUM(quantity) AS n FROM sales_data WHERE year = 2021 AND month = 11 AND data_source = 'TUIK_Aylik'`), 2051);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM teknik_veri WHERE kaynak = 'panel' AND tuik_model_adi = 'SOLIS 75'`), 1);
        assert.equal(await count(`SELECT COUNT(*) AS n FROM teknik_veri WHERE tuik_model_adi = '5125 E'`), 0, 'Excel dışı (panel olmayan) teknik kayıt silinir');
    });
});
