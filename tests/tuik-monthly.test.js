'use strict';
// Aylık TÜİK dosyası okuma/doğrulama/eşleştirme (src/lib/tuik-monthly.js). Veritabanı gerekmez.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const T = require('../src/lib/tuik-monthly');

let XLSX = null;
try { XLSX = require('xlsx'); } catch (_) { /* bağımlılıklar kurulu değilse xlsx testleri atlanır */ }

const SAMPLE = path.join(__dirname, 'fixtures', 'tuik', 'tarmak_2021_11_ornek.tsv');
const NOW = new Date('2026-12-12T12:00:00Z');
const HEADER = ['YIL', 'AY', 'İL KODU', 'İL ADI', 'TAŞIT CİNSİ', 'MARKA', 'TİP', 'YAKIT TÜRÜ', 'KULLANIM AMACI', 'MODEL YILI', 'MOTOR SİLİNDİR HACMİ', 'RENK', 'SAYI'];

// Örnek dosyadaki tiplerin bir kısmını içeren küçük katalog
const CATALOG = {
    teknik: [
        { marka: 'BAŞAK', model: '2075 BK', tuik_model_adi: '2075 BK (KABİNLİ, 4WD)', motor_gucu_hp: '72', koruma: 'Kabin', cekis_tipi: '4wd', vites_sayisi: '16+8', kullanim_alani: 'Tarla' },
        { marka: 'TÜMOSAN', model: '6055', tuik_model_adi: '6055 (4WD,ROLL-BAR)', motor_gucu_hp: '55', koruma: 'Rollbar', cekis_tipi: '4wd', vites_sayisi: '12+12', kullanim_alani: 'Tarla' },
        { marka: 'NEW HOLLAND', model: 'TT50', tuik_model_adi: 'TT50 S', motor_gucu_hp: '50', koruma: 'Rollbar', cekis_tipi: '2wd', vites_sayisi: '8+2', kullanim_alani: 'Bahçe' },
        { marka: 'KIOTI', model: 'CK4010', tuik_model_adi: 'CK4010 H', motor_gucu_hp: '40', koruma: 'Rollbar', cekis_tipi: '4wd', vites_sayisi: '', kullanim_alani: 'Bahçe' },
        { marka: 'DEUTZ', model: '5125', tuik_model_adi: '5125 E', motor_gucu_hp: '125', koruma: 'Kabin', cekis_tipi: '4wd', vites_sayisi: '', kullanim_alani: 'Tarla' },
        { marka: 'DEUTZ', model: '5125', tuik_model_adi: '5125.0', motor_gucu_hp: '125', koruma: 'Kabin', cekis_tipi: '4wd', vites_sayisi: '', kullanim_alani: 'Tarla' },
        { marka: 'DİGER', model: 'DİGER', tuik_model_adi: 'DİGER', motor_gucu_hp: null, koruma: '', cekis_tipi: '', vites_sayisi: '', kullanim_alani: '' }
    ],
    historyBrands: ['BAŞAK', 'TÜMOSAN', 'NEW HOLLAND', 'KIOTI', 'DEUTZ', 'DİGER']
};

function tsv(rows, { title = 'Trafiğe kaydı yapılan traktörler, Kasım 2021', header = HEADER } = {}) {
    const lines = [];
    if (title) lines.push(title, '');
    lines.push(header.join('\t'));
    for (const r of rows) lines.push(r.join('\t'));
    return Buffer.from(lines.join('\n') + '\n', 'utf8');
}
const row = (over = {}) => {
    const base = { YIL: 2021, AY: 11, 'İL KODU': 1, 'İL ADI': 'ADANA', 'TAŞIT CİNSİ': 'TRAKTÖR', MARKA: 'BAŞAK', 'TİP': '2075 BK (KABİNLİ, 4WD)',
        'YAKIT TÜRÜ': 'DİZEL', 'KULLANIM AMACI': 'HUSUSİ', 'MODEL YILI': 2021, 'MOTOR SİLİNDİR HACMİ': 3142, RENK: 'KIRMIZI', SAYI: 3 };
    const o = { ...base, ...over };
    return HEADER.map(h => o[h]);
};
const analyze = (buf, opts = {}) => T.analyzeFile(buf, { fileName: 'x.tsv', catalog: T.buildCatalog(CATALOG), now: NOW, ...opts });

describe('TÜİK aylık dosya: metin normalizasyonu', () => {
    it('Türkçe büyük/küçük harf ve noktalama farklarını yok sayar', () => {
        assert.equal(T.keyOf('Kioti'), T.keyOf('KİOTİ'));
        assert.equal(T.keyOf('kıotı'), 'KIOTI');
        assert.equal(T.keyOf(' 2075 bk (kabinli,  4WD) '), T.keyOf('2075 BK (KABİNLİ, 4WD)'));
        assert.equal(T.keyOf('Deutz-Fahr'), 'DEUTZFAHR');
        assert.equal(T.trUpper('diğer'), 'DİĞER');
    });
    it('model yılı: "2018-" → 2018, sayı ve boş', () => {
        assert.deepEqual(T.parseModelYear('2018-'), { year: 2018, raw: '2018-' });
        assert.deepEqual(T.parseModelYear(2021), { year: 2021, raw: '2021' });
        assert.deepEqual(T.parseModelYear(''), { year: null, raw: '' });
        assert.equal(T.parseModelYear('abc').error, true);
    });
    it('motor hacmi: ondalık korunur, ".0" atılır', () => {
        assert.equal(T.normalizeCc('3142.0'), '3142');
        assert.equal(T.normalizeCc('499,5'), '499.5');
        assert.equal(T.normalizeCc(499.5), '499.5');
        assert.equal(T.normalizeCc('x'), null);
    });
    it('il: kod esas, eski/kısaltılmış adlar kabul, uyuşmazlık hata', () => {
        assert.deepEqual(T.resolveProvince(33, 'İÇEL'), { code: 33, name: 'MERSİN' });
        assert.deepEqual(T.resolveProvince(46, 'K.MARAŞ'), { code: 46, name: 'KAHRAMANMARAŞ' });
        assert.deepEqual(T.resolveProvince(63, 'Ş.URFA'), { code: 63, name: 'ŞANLIURFA' });
        assert.deepEqual(T.resolveProvince('03', 'AFYONKARAHİSA'), { code: 3, name: 'AFYONKARAHİSAR' });
        assert.deepEqual(T.resolveProvince(null, 'izmir'), { code: 35, name: 'İZMİR' });
        assert.match(T.resolveProvince(6, 'İSTANBUL').error, /uyuşmuyor/);
        assert.match(T.resolveProvince(82, 'X').error, /Geçersiz il kodu/);
    });
    it('başlıktaki dönem', () => {
        assert.deepEqual(T.parseTitlePeriod(['Trafiğe kaydı yapılan traktörler, Kasım 2021']).month, 11);
        assert.equal(T.parseTitlePeriod(['Ocak-Mart 2021']), null);
    });
});

describe('TÜİK aylık dosya: örnek Kasım 2021 dosyası', () => {
    it('tüm satırlar okunur, toplamlar tutar, benzinliler ayrılır', () => {
        const { summary, records } = analyze(fs.readFileSync(SAMPLE));
        assert.equal(summary.errorCount, 0, JSON.stringify(summary.errors));
        assert.equal(summary.totals.fileRows, 998);
        assert.equal(summary.totals.fileUnits, 2091);
        assert.equal(summary.totals.importedUnits + summary.totals.excludedUnits, 2091);
        const benz = summary.excluded.find(e => e.reason === 'benzinli');
        assert.ok(benz && benz.units === 40 && benz.rows === 26, JSON.stringify(summary.excluded));
        assert.deepEqual(summary.periods.map(p => [p.year, p.month]), [[2021, 11]]);
        assert.equal(summary.titlePeriod.month, 11);
        assert.equal(records.every(r => r.fuel !== 'BENZİNLİ'), true);
        // "2018-" eski model yılları toplamı
        const old = records.filter(r => r.modelYearRaw === '2018-');
        assert.ok(old.length > 0 && old.every(r => r.modelYear === 2018));
        // il adları kanonik
        assert.ok(records.every(r => /^[A-ZÇĞİÖŞÜ .]+$/.test(r.provinceName)));
        assert.equal(summary.canCommit, true);
    });
    it('katalogda olan tip katalog yazımıyla, olmayan ham haliyle listelenir; sessizce atılmaz', () => {
        const { summary, records } = analyze(fs.readFileSync(SAMPLE));
        const basak = records.find(r => r.brandRaw === 'BAŞAK' && r.modelRaw === '2075 BK (KABİNLİ, 4WD)');
        assert.equal(basak.modelStatus, 'known');
        assert.equal(basak.teknik.motor_gucu_hp, '72');
        const deutz5125 = summary.unmatchedModels.find(u => u.brand === 'DEUTZ' && u.raw === '5125');
        assert.ok(deutz5125, 'DEUTZ 5125 eşleşmeyenlerde olmalı');
        assert.equal(deutz5125.suggestions[0].name, '5125 E');
        const unmatchedUnits = records.filter(r => r.brandStatus === 'unmatched' || r.modelStatus === 'unmatched').reduce((s, r) => s + r.count, 0);
        const listed = summary.unmatchedBrands.reduce((s, u) => s + u.units, 0) + summary.unmatchedModels.reduce((s, u) => s + u.units, 0);
        assert.equal(listed, unmatchedUnits);
    });
});

describe('TÜİK aylık dosya: biçim ve sütunlar', () => {
    it('sütun sırası ve başlık yazımı değişse de çalışır', () => {
        const order = [12, 6, 5, 3, 2, 1, 0, 4, 7, 8, 9, 10, 11];
        const header = order.map(i => HEADER[i].toLowerCase().replace('i̇', 'i'));
        header[0] = 'Sayı'; header[1] = 'Tip';
        const rows = [row(), row({ SAYI: 5, 'İL KODU': 35, 'İL ADI': 'İZMİR' })].map(r => order.map(i => r[i]));
        const { summary, records } = analyze(tsv(rows, { header }));
        assert.equal(summary.errorCount, 0, JSON.stringify(summary.errors));
        assert.equal(summary.totals.importedUnits, 8);
        assert.equal(records[1].provinceName, 'İZMİR');
        assert.equal(records[0].model, '2075 BK (KABİNLİ, 4WD)');
    });
    it('noktalı virgüllü, Windows-1254 kodlu CSV', () => {
        const text = ['YIL;AY;IL KODU;IL ADI;MARKA;TIP;SAYI', '2021;11;34;İSTANBUL;TÜMOSAN;6055 (4WD,ROLL-BAR);2'].join('\r\n');
        const map = { 'İ': 0xdd, 'Ü': 0xdc };
        const bytes = [];
        for (const ch of text) bytes.push(map[ch] !== undefined ? map[ch] : ch.charCodeAt(0));
        const { summary, records } = T.analyzeFile(Buffer.from(bytes), { fileName: 'a.csv', catalog: T.buildCatalog(CATALOG), now: NOW });
        assert.equal(summary.errorCount, 0, JSON.stringify(summary.errors));
        assert.equal(records[0].brand, 'TÜMOSAN');
        assert.equal(records[0].provinceName, 'İSTANBUL');
        assert.ok(summary.warnings.some(w => /YAKIT TÜRÜ/.test(w)), 'eksik sütun uyarısı');
    });
    it('zorunlu sütun yoksa anlaşılır hata', () => {
        const header = HEADER.filter(h => h !== 'SAYI');
        assert.throws(() => analyze(tsv([row().slice(0, 12)], { header })), e => e.status === 422 && /SAYI/.test(e.message));
    });
    it('tanınmayan sütun uyarı olarak bildirilir', () => {
        const header = [...HEADER, 'NOT'];
        const { summary } = analyze(tsv([[...row(), 'x']], { header }));
        assert.ok(summary.warnings.some(w => /Tanınmayan sütunlar.*NOT/.test(w)));
    });
    it('boş dosya ve çok büyük dosya reddedilir', () => {
        assert.throws(() => analyze(Buffer.alloc(0)), /boş/);
        assert.throws(() => analyze(Buffer.alloc(T.MAX_FILE_BYTES + 1, 0x41)), /çok büyük/);
    });
    it('xlsx: başlık satırı aşağıda, sayılar sayı hücresi, TOPLAM satırı kontrol edilir', { skip: !XLSX && 'xlsx kurulu değil' }, () => {
        const aoa = [['Trafiğe kaydı yapılan traktörler, Kasım 2021'], [], HEADER, row(), row({ 'MODEL YILI': '2018-', MARKA: 'DİGER', 'TİP': 'DİGER', SAYI: 4 }), ['TOPLAM', null, null, null, null, null, null, null, null, null, null, null, 7], ['Kaynak: TÜİK']];
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'TARMAK');
        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        const { summary, records } = analyze(buf, { fileName: 'tarmak.xlsx', xlsxLib: XLSX });
        assert.equal(summary.errorCount, 0, JSON.stringify(summary.errors));
        assert.equal(summary.file.format, 'xlsx');
        assert.equal(summary.file.headerRow, 3);
        assert.deepEqual(summary.controlTotal, { value: 7, fileUnits: 7, matches: true });
        assert.equal(records[1].modelYear, 2018);
        // Toplam tutmazsa hata
        aoa[5][12] = 8;
        const wb2 = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb2, XLSX.utils.aoa_to_sheet(aoa), 'TARMAK');
        const bad = analyze(XLSX.write(wb2, { type: 'buffer', bookType: 'xlsx' }), { xlsxLib: XLSX });
        assert.ok(bad.summary.errors.some(e => /TOPLAM \(8\)/.test(e.message)));
        assert.equal(bad.summary.canCommit, false);
    });
});

describe('TÜİK aylık dosya: satır doğrulama', () => {
    it('geçersiz değerler satır numarasıyla listelenir ve yazmayı engeller', () => {
        const rows = [
            row(),
            row({ AY: 13 }),
            row({ SAYI: 'x' }),
            row({ SAYI: -1 }),
            row({ 'İL KODU': 6, 'İL ADI': 'İSTANBUL' }),
            row({ 'MODEL YILI': 2030 }),
            row({ MARKA: '' })
        ];
        const { summary } = analyze(tsv(rows, { title: null }));
        assert.equal(summary.errorCount, 6, JSON.stringify(summary.errors));
        assert.deepEqual(summary.errors.map(e => e.line), [3, 4, 5, 6, 7, 8]);
        assert.equal(summary.canCommit, false);
    });
    it('gelecek ay ve başlıkla uyuşmayan dönem hata', () => {
        const future = analyze(tsv([row({ YIL: 2027, AY: 1 })], { title: null }));
        assert.ok(future.summary.errors.some(e => /YIL geçersiz/.test(e.message)));
        const nextMonth = analyze(tsv([row({ YIL: 2026, AY: 12 })], { title: null }), { now: new Date('2026-11-20T12:00:00Z') });
        assert.ok(nextMonth.summary.errors.some(e => /henüz gelmemiş/.test(e.message)));
        const mism = analyze(tsv([row({ AY: 10 })]));
        assert.ok(mism.summary.errors.some(e => /başlığı Kasım 2021 diyor/.test(e.message)));
    });
    it('traktör dışı, benzinli ve sıfır adetli satırlar ayrılır; aynı satırlar uyarı verir', () => {
        const rows = [row(), row(), row({ 'TAŞIT CİNSİ': 'KAMYONET' }), row({ 'YAKIT TÜRÜ': 'BENZİNLİ', MARKA: 'KUBA' }), row({ SAYI: 0 })];
        const { summary } = analyze(tsv(rows));
        assert.equal(summary.totals.importedRows, 2);
        assert.deepEqual(summary.excluded.map(e => e.reason).sort(), ['benzinli', 'sifir', 'tasit']);
        assert.ok(summary.warnings.some(w => /tüm sütunlarda aynı/.test(w)));
    });
    it('dipnot ve boş satırlar atlanır', () => {
        const buf = Buffer.concat([tsv([row()]), Buffer.from('\n\nKaynak: TÜİK, Motorlu Kara Taşıtları\n')]);
        const { summary } = analyze(buf);
        assert.equal(summary.errorCount, 0);
        assert.equal(summary.totals.noteRows, 1);
    });
    it('birden çok ay: uyarı ve ayrı dönemler', () => {
        const { summary } = analyze(tsv([row(), row({ AY: 10 })], { title: null }));
        assert.equal(summary.periods.length, 2);
        assert.ok(summary.warnings.some(w => /2 farklı ay/.test(w)));
    });
});

describe('TÜİK aylık dosya: eşleştirme kuralları', () => {
    it('marka: büyük/küçük harf, Türkçe karakter; bilinmeyen marka listelenir', () => {
        const rows = [row({ MARKA: 'Kioti', 'TİP': 'ck4010 h' }), row({ MARKA: 'YENİMARKA', 'TİP': 'X1', SAYI: 2 })];
        const { summary, records } = analyze(tsv(rows));
        assert.equal(records[0].brand, 'KIOTI');
        assert.equal(records[0].model, 'CK4010 H');
        assert.equal(records[0].modelStatus, 'known');
        assert.deepEqual(summary.unmatchedBrands.map(u => [u.raw, u.units]), [['YENİMARKA', 2]]);
    });
    it('kurallar sonraki aylarda otomatik uygulanır: takma ad, yeni model, hariç marka', () => {
        const catalog = T.buildCatalog({
            ...CATALOG,
            brandRules: [{ raw_key: 'DEUTZFAHR', raw_name: 'DEUTZ-FAHR', action: 'alias', target_marka: 'DEUTZ' }, { raw_key: 'KUBA', raw_name: 'KUBA', action: 'exclude' }],
            modelRules: [{ brand_key: 'DEUTZ', raw_key: '5125', raw_name: '5125', action: 'alias', target_model: '5125 E' }]
        });
        const rows = [row({ MARKA: 'DEUTZ-FAHR', 'TİP': '5125' }), row({ MARKA: 'KUBA', 'TİP': 'ATV' }), row({ MARKA: 'DEUTZ', 'TİP': '5125' })];
        const { summary, records } = T.analyzeFile(tsv(rows), { catalog, now: NOW });
        assert.equal(summary.unmatchedCount, 0);
        assert.deepEqual(records.map(r => [r.brand, r.model]), [['DEUTZ', '5125 E'], ['DEUTZ', '5125 E']]);
        assert.ok(summary.excluded.some(e => e.reason === 'marka_haric' && e.units === 3));
        assert.equal(summary.ruleHits.model, 2);
    });
    it('anahtarı birden çok katalog tipine uyan ad belirsiz sayılır, tahmin edilmez', () => {
        const catalog = T.buildCatalog({ teknik: [
            { marka: 'X', model: 'A', tuik_model_adi: 'A-1' }, { marka: 'X', model: 'A', tuik_model_adi: 'A 1' }
        ] });
        const { summary, records } = T.analyzeFile(tsv([row({ MARKA: 'X', 'TİP': 'A.1' })]), { catalog, now: NOW });
        assert.equal(records[0].modelStatus, 'unmatched');
        assert.equal(summary.unmatchedModels[0].suggestions.length, 2);
    });
});
