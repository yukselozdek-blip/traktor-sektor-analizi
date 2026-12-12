'use strict';
// Aylık TÜİK "Trafiğe kaydı yapılan traktörler" (TARMAK) dosyasını okur, doğrular ve veritabanı kataloğuyla eşleştirir.
// Bu modül veritabanına dokunmaz (saf işlevler): okuma, sütun bulma, satır doğrulama, marka/tip eşleştirme ve özet.
// Veritabanı tarafı: tuik-monthly-db.js.
//
// Ham TÜİK verisinin uygulamaya aktarılma kuralları (data/TuikRapor.xlsx'teki 2022-01..2025-05 verisinden çıkarıldı):
//   - Sütunlar başlık adlarıyla bulunur; sıra, büyük/küçük harf ve Türkçe karakter farkı önemli değildir.
//   - YAKIT TÜRÜ = BENZİNLİ satırlar (ATV/UTV gibi traktör sayılan araçlar) aktarılmaz; ayrı listelenir.
//   - TAŞIT CİNSİ verilmişse ve TRAKTÖR değilse satır aktarılmaz; ayrı listelenir.
//   - HUSUSİ ve RESMİ kullanım amaçlarının ikisi de aktarılır (satır satır, toplanmadan).
//   - MODEL YILI "2018-" gibi aralık değerleri (TÜİK'in eski model yılları toplamı) yılın kendisi (2018) olarak saklanır.
//   - TİP adı, teknik_veri.tuik_model_adi ile eşleştirilir; yazım farkları (boşluk, noktalama, Türkçe karakter) yok sayılır
//     ve katalogdaki yazım saklanır ki teknik bilgilerle birleştirme (UPPER(marka)+UPPER(tuik_model_adi)) çalışsın.
//   - Bilinmeyen marka ve tipler sessizce atılmaz: önizlemede ayrı listelenir, yönetici eşleştirme tanımlar.

const crypto = require('crypto');
const { provinces: PROVINCE_SEED } = require('../../database/seed-data');

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_ROWS = 250000;
const HEADER_SCAN_ROWS = 40;
const MAX_LISTED_ERRORS = 200;

// ---------- Metin normalizasyonu ----------

function cleanText(v) {
    if (v === null || v === undefined) return '';
    return String(v).replace(/[  -​ ﻿]/g, ' ').replace(/\s+/g, ' ').trim();
}

function trUpper(v) {
    return cleanText(v).toLocaleUpperCase('tr-TR');
}

// Türkçe büyük harfe çevirip aksanları atar: "Kioti", "KİOTİ", "kıotı" → "KIOTI"
function fold(v) {
    return trUpper(v).normalize('NFKD').replace(/[̀-ͯ]/g, '');
}

// Karşılaştırma anahtarı: yalnızca A-Z ve 0-9 ("2075 BT (KABİNLİ, 4WD,SL)" → "2075BTKABINLI4WDSL")
function keyOf(v) {
    return fold(v).replace(/[^A-Z0-9]/g, '');
}

// ---------- Sütunlar ----------

const FIELDS = {
    year: { label: 'YIL', keys: ['YIL', 'TESCILYIL', 'TESCILYILI', 'YEAR'] },
    month: { label: 'AY', keys: ['AY', 'TESCILAY', 'TESCILAYI', 'MONTH'] },
    provinceCode: { label: 'İL KODU', keys: ['ILKODU', 'ILKOD', 'SEHIRKODU', 'PLAKA', 'PLAKAKODU'] },
    provinceName: { label: 'İL ADI', keys: ['ILADI', 'SEHIRADI', 'IL', 'SEHIR'] },
    vehicleType: { label: 'TAŞIT CİNSİ', keys: ['TASITCINSI', 'ARACCINSI', 'CINSI'] },
    brand: { label: 'MARKA', keys: ['MARKA', 'MARKASI'] },
    model: { label: 'TİP', keys: ['TIP', 'TIPI', 'TUIKMODELADI', 'MODELTIP'] },
    fuel: { label: 'YAKIT TÜRÜ', keys: ['YAKITTURU', 'YAKIT', 'YAKITCINSI'] },
    usage: { label: 'KULLANIM AMACI', keys: ['KULLANIMAMACI', 'KULLANIM'] },
    modelYear: { label: 'MODEL YILI', keys: ['MODELYILI', 'MODELYIL'] },
    cc: { label: 'MOTOR SİLİNDİR HACMİ', keys: ['MOTORSILINDIRHACMI', 'SILINDIRHACMI', 'MOTORHACMICC', 'MOTORHACMI'] },
    color: { label: 'RENK', keys: ['RENK', 'RENGI'] },
    count: { label: 'SAYI', keys: ['SAYI', 'ADET', 'SATISADET', 'TESCILSAYISI', 'TESCILADEDI'] }
};
const REQUIRED_FIELDS = ['year', 'month', 'brand', 'model', 'count'];
const RECOMMENDED_FIELDS = ['fuel', 'usage', 'modelYear', 'cc', 'color', 'vehicleType'];
const HEADER_LOOKUP = new Map();
for (const [field, def] of Object.entries(FIELDS)) for (const k of def.keys) HEADER_LOOKUP.set(k, field);

const EXCLUDE_REASONS = {
    benzinli: 'Benzinli araç (ATV/UTV), traktör verisine alınmaz',
    tasit: 'Taşıt cinsi traktör değil',
    sifir: 'Adet sıfır',
    marka_haric: 'Marka, yönetici kuralıyla hariç tutuldu'
};

const MONTH_NAMES = ['OCAK', 'SUBAT', 'MART', 'NISAN', 'MAYIS', 'HAZIRAN', 'TEMMUZ', 'AGUSTOS', 'EYLUL', 'EKIM', 'KASIM', 'ARALIK'];
const MONTH_LABELS = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];

function periodLabel(year, month) {
    return `${MONTH_LABELS[month - 1] || month} ${year}`;
}

// ---------- İller ----------

const PROVINCES = new Map(); // kod -> { code, name, upper, key }
for (const p of PROVINCE_SEED) {
    const code = parseInt(p.plate_code, 10);
    PROVINCES.set(code, { code, name: p.name, upper: trUpper(p.name), key: keyOf(p.name) });
}
// TÜİK ve eski kayıtlarda görülen eski/kısa adlar
const PROVINCE_ALIASES = new Map([
    ['ICEL', 33], ['KMARAS', 46], ['MARAS', 46], ['SURFA', 63], ['URFA', 63], ['AFYON', 3], ['ANTEP', 27]
]);
const PROVINCE_BY_KEY = new Map();
for (const p of PROVINCES.values()) PROVINCE_BY_KEY.set(p.key, p.code);
for (const [k, c] of PROVINCE_ALIASES) PROVINCE_BY_KEY.set(k, c);

function provinceNameMatches(code, name) {
    const p = PROVINCES.get(code);
    const k = keyOf(name);
    if (!p || !k) return false;
    if (k === p.key || PROVINCE_ALIASES.get(k) === code) return true;
    // Hücre genişliği yüzünden kesilmiş adlar (AFYONKARAHİSA)
    return k.length >= 5 && p.key.startsWith(k);
}

// { code, name } veya { error }
function resolveProvince(codeValue, nameValue) {
    const name = cleanText(nameValue);
    const hasCode = codeValue !== null && codeValue !== undefined && cleanText(codeValue) !== '';
    if (hasCode) {
        const code = toInt(codeValue);
        if (code === null || !PROVINCES.has(code)) return { error: `Geçersiz il kodu: ${cleanText(codeValue)}` };
        const p = PROVINCES.get(code);
        if (name && !provinceNameMatches(code, name)) {
            return { error: `İl kodu ${code} (${p.upper}) ile il adı "${name}" uyuşmuyor` };
        }
        return { code, name: p.upper };
    }
    if (!name) return { error: 'İl kodu ve il adı boş' };
    const k = keyOf(name);
    let code = PROVINCE_BY_KEY.get(k);
    if (!code && k.length >= 5) {
        const hits = [...PROVINCES.values()].filter(p => p.key.startsWith(k));
        if (hits.length === 1) code = hits[0].code;
    }
    if (!code) return { error: `Bilinmeyen il adı: "${name}"` };
    return { code, name: PROVINCES.get(code).upper };
}

// ---------- Hücre dönüştürme ----------

function toInt(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number') return Number.isInteger(v) ? v : null;
    const s = cleanText(v);
    if (/^-?\d+$/.test(s)) return parseInt(s, 10);
    if (/^-?\d+[.,]0+$/.test(s)) return parseInt(s, 10);
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) return parseInt(s.replace(/\./g, ''), 10);
    return null;
}

function cellText(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
    return cleanText(v);
}

// "3142", "3142.0", "499,5" → "3142", "3142", "499.5"; sayı değilse null
function normalizeCc(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? String(v) : null;
    const s = cleanText(v).replace(/\s/g, '');
    if (!s) return '';
    if (/^\d+([.,]\d+)?$/.test(s)) return String(parseFloat(s.replace(',', '.')));
    return null;
}

// "2021" → 2021, "2018-" → 2018 (TÜİK'in "2018 ve öncesi" toplamı), "" → null
function parseModelYear(v) {
    if (typeof v === 'number') return Number.isInteger(v) ? { year: v, raw: String(v) } : { error: true, raw: String(v) };
    const raw = cleanText(v);
    if (!raw) return { year: null, raw: '' };
    const m = /^(\d{4})(?:[.,]0+)?\s*(?:-|\+|ve\s+öncesi|ve\s+oncesi|öncesi|oncesi)?$/i.exec(raw);
    if (!m) return { error: true, raw };
    return { year: parseInt(m[1], 10), raw };
}

// ---------- Dosya okuma ----------

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function decodeText(buf) {
    let text;
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch (_) {
        // TÜİK'in eski CSV dışa aktarımları Windows-1254 (Türkçe) olabilir
        text = new TextDecoder('windows-1254').decode(buf);
    }
    return text.replace(/^﻿/, '');
}

function splitDelimited(line, delim) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (q) {
            if (ch === '"') {
                if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
            } else cur += ch;
        } else if (ch === '"' && cur.trim() === '') { q = true; cur = ''; }
        else if (ch === delim) { out.push(cur); cur = ''; }
        else cur += ch;
    }
    out.push(cur);
    return out;
}

function parseDelimitedText(text) {
    const lines = text.split(/\r\n|\n|\r/);
    // Ayırıcı: başlık satırına (ilk 40 satırdan en çok sütun veren) göre sekme, noktalı virgül veya virgül
    let delim = '\t';
    let best = 0;
    for (const d of ['\t', ';', ',']) {
        let max = 0;
        for (const l of lines.slice(0, HEADER_SCAN_ROWS)) max = Math.max(max, splitDelimited(l, d).length);
        if (max > best + 1) { best = max; delim = d; }
    }
    return lines.map(l => (l === '' ? [] : splitDelimited(l, delim)));
}

function detectFormat(buf, fileName) {
    if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return 'xlsx';
    if (buf.length >= 8 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) return 'xls';
    const head = buf.subarray(0, 2048).toString('latin1').toLowerCase();
    if (head.includes('<table') || head.includes('<html')) return 'html';
    const ext = String(fileName || '').toLowerCase();
    if (ext.endsWith('.csv')) return 'csv';
    return 'text';
}

// Çalışma kitabını { sheets: [{ name, rows, firstRow }] } biçimine çevirir. rows: hücre dizileri; firstRow: 1 tabanlı satır no.
function readSheets(buf, fileName, xlsxLib) {
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw userError('Dosya boş.');
    if (buf.length > MAX_FILE_BYTES) throw userError(`Dosya çok büyük (en fazla ${Math.round(MAX_FILE_BYTES / 1048576)} MB).`);
    const format = detectFormat(buf, fileName);
    if (format === 'csv' || format === 'text') {
        return { format, sheets: [{ name: format.toUpperCase(), rows: parseDelimitedText(decodeText(buf)), firstRow: 1 }] };
    }
    const XLSX = xlsxLib || require('xlsx');
    let wb;
    try {
        wb = format === 'html'
            ? XLSX.read(decodeText(buf), { type: 'string', cellDates: false })
            : XLSX.read(buf, { type: 'buffer', cellDates: false, cellFormula: false, cellHTML: false });
    } catch (err) {
        throw userError('Dosya okunamadı: Excel (xlsx/xls) veya CSV olmalı.');
    }
    const sheets = [];
    for (const name of wb.SheetNames || []) {
        const ws = wb.Sheets[name];
        if (!ws || !ws['!ref']) continue;
        const range = XLSX.utils.decode_range(ws['!ref']);
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, blankrows: true });
        sheets.push({ name, rows, firstRow: range.s.r + 1 });
    }
    return { format, sheets };
}

function userError(message, status = 400, extra) {
    const e = new Error(message);
    e.status = status;
    e.expose = true;
    if (extra) Object.assign(e, extra);
    return e;
}

// ---------- Tablo bulma ----------

function mapHeader(row) {
    const map = {};
    const unknown = [];
    const dup = [];
    (row || []).forEach((cell, idx) => {
        const text = cellText(cell);
        if (!text) return;
        const field = HEADER_LOOKUP.get(keyOf(text));
        if (!field) { unknown.push(text); return; }
        if (map[field] !== undefined) { dup.push(text); return; }
        map[field] = { idx, header: text };
    });
    return { map, unknown, dup };
}

function hasRequired(map) {
    return REQUIRED_FIELDS.every(f => map[f]) && (map.provinceCode || map.provinceName);
}

function findTable(sheets) {
    const found = [];
    for (const sh of sheets) {
        const limit = Math.min(sh.rows.length, HEADER_SCAN_ROWS);
        for (let i = 0; i < limit; i++) {
            const h = mapHeader(sh.rows[i]);
            if (hasRequired(h.map)) {
                const titleLines = sh.rows.slice(0, i).map(r => (r || []).map(cellText).filter(Boolean).join(' ')).filter(Boolean);
                found.push({ sheet: sh, headerIndex: i, header: h, titleLines });
                break;
            }
        }
    }
    if (!found.length) {
        const missing = REQUIRED_FIELDS.map(f => FIELDS[f].label).concat(['İL KODU veya İL ADI']).join(', ');
        throw userError(`Dosyada TÜİK tablosu bulunamadı. Başlık satırında şu sütunlar olmalı: ${missing}.`, 422);
    }
    // Birden çok sayfada tablo varsa adı TARMAK olanı, yoksa ilkini kullan
    const pick = found.find(f => /TARMAK/i.test(f.sheet.name)) || found[0];
    return { table: pick, otherSheets: found.filter(f => f !== pick).map(f => f.sheet.name) };
}

// Başlıktaki "Kasım 2021" gibi dönem; birden çok ay adı (ör. "Ocak-Kasım") varsa null
function parseTitlePeriod(lines) {
    for (const line of lines) {
        const f = fold(line);
        const months = MONTH_NAMES.map((m, i) => (new RegExp(`(^|[^A-Z])${m}([^A-Z]|$)`).test(f) ? i + 1 : 0)).filter(Boolean);
        const year = /(^|\D)(20\d{2})(\D|$)/.exec(f);
        if (months.length === 1 && year) return { year: parseInt(year[2], 10), month: months[0], text: line };
        if (months.length > 1) return null;
    }
    return null;
}

// ---------- Satırlar ----------

function isTotalRow(cells) {
    return cells.some(c => typeof c === 'string' && /^(GENEL)?TOPLAM$/.test(keyOf(c)));
}

// Okunan tabloyu satır kayıtlarına çevirir ve satır düzeyinde doğrular.
function parseRecords(table, { now = new Date() } = {}) {
    const { sheet, headerIndex, header } = table;
    const col = header.map;
    const get = (row, f) => (col[f] ? row[col[f].idx] : undefined);
    const errors = [];
    const records = [];
    const excluded = [];
    const totals = [];
    let notes = 0;
    let emptyRows = 0;

    const nowYear = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric' }).format(now));
    const nowMonth = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', month: 'numeric' }).format(now));

    const dataRows = sheet.rows.length - headerIndex - 1;
    if (dataRows > MAX_ROWS) throw userError(`Dosyada çok fazla satır var (${dataRows}); en fazla ${MAX_ROWS}.`, 422);

    for (let i = headerIndex + 1; i < sheet.rows.length; i++) {
        const row = sheet.rows[i] || [];
        const line = sheet.firstRow + i;
        const cells = row.map(c => (typeof c === 'string' ? cleanText(c) : c)).filter(c => c !== null && c !== undefined && c !== '');
        if (!cells.length) { emptyRows++; continue; }
        const err = (msg) => errors.push({ line, message: msg });

        const yearRaw = get(row, 'year');
        const countRaw = get(row, 'count');
        if (isTotalRow(cells)) {
            const v = toInt(countRaw);
            if (v !== null) totals.push({ line, value: v });
            else notes++;
            continue;
        }
        // Dipnot / açıklama satırı ("Kaynak: TÜİK" vb.): yalnızca metin, yıl ve adet yok
        if (toInt(yearRaw) === null && toInt(countRaw) === null && cells.every(c => typeof c === 'string')) { notes++; continue; }

        const year = toInt(yearRaw);
        const month = toInt(get(row, 'month'));
        if (year === null || year < 2000 || year > nowYear) { err(`YIL geçersiz: "${cellText(yearRaw)}"`); continue; }
        if (month === null || month < 1 || month > 12) { err(`AY geçersiz: "${cellText(get(row, 'month'))}"`); continue; }
        if (year === nowYear && month > nowMonth) { err(`${periodLabel(year, month)} henüz gelmemiş bir dönem`); continue; }

        const count = toInt(countRaw);
        if (count === null || count < 0) { err(`SAYI geçersiz: "${cellText(countRaw)}"`); continue; }

        const brandRaw = cleanText(get(row, 'brand'));
        const modelRaw = cleanText(get(row, 'model'));
        if (!brandRaw) { err('MARKA boş'); continue; }
        if (!modelRaw) { err('TİP boş'); continue; }
        if (brandRaw.length > 200 || modelRaw.length > 200) { err('MARKA veya TİP 200 karakterden uzun'); continue; }

        const prov = resolveProvince(get(row, 'provinceCode'), get(row, 'provinceName'));
        if (prov.error) { err(prov.error); continue; }

        const my = parseModelYear(get(row, 'modelYear'));
        if (my.error) { err(`MODEL YILI geçersiz: "${my.raw}"`); continue; }
        if (my.year !== null && (my.year < 1900 || my.year > year + 1)) { err(`MODEL YILI tescil yılıyla tutarsız: ${my.raw}`); continue; }

        let cc = normalizeCc(get(row, 'cc'));
        let ccWarn = false;
        if (cc === null) { cc = cellText(get(row, 'cc')).slice(0, 50); ccWarn = true; }

        const rec = {
            line,
            year,
            month,
            provinceCode: prov.code,
            provinceName: prov.name,
            vehicleType: trUpper(get(row, 'vehicleType')),
            brandRaw,
            modelRaw,
            fuel: trUpper(get(row, 'fuel')).slice(0, 50),
            usage: trUpper(get(row, 'usage')).slice(0, 50),
            modelYear: my.year,
            modelYearRaw: my.raw.slice(0, 20),
            cc,
            ccWarn,
            color: trUpper(get(row, 'color')).slice(0, 100),
            count
        };

        let reason = null;
        if (rec.vehicleType && keyOf(rec.vehicleType) !== 'TRAKTOR') reason = 'tasit';
        else if (keyOf(rec.fuel) === 'BENZINLI') reason = 'benzinli';
        else if (count === 0) reason = 'sifir';
        if (reason) { excluded.push({ ...rec, reason }); continue; }
        records.push(rec);
    }
    return { records, excluded, errors, totals, notes, emptyRows };
}

// ---------- Katalog eşleştirme ----------

// Basit benzerlik: Levenshtein tabanlı oran (0..1) + kapsama bonusu
function similarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const m = a.length, n = b.length;
    let prev = new Array(n + 1);
    let cur = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
        cur[0] = i;
        for (let j = 1; j <= n; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        }
        [prev, cur] = [cur, prev];
    }
    let score = 1 - prev[n] / Math.max(m, n);
    if (a.includes(b) || b.includes(a)) score = Math.max(score, 0.75);
    const da = a.replace(/\D/g, ''), db = b.replace(/\D/g, '');
    if (da && da === db) score += 0.15;
    return Math.min(score, 0.99);
}

function suggest(key, candidates, limit = 3) {
    return candidates
        .map(c => ({ c, s: similarity(key, c.key) }))
        .filter(x => x.s >= 0.5)
        .sort((x, y) => y.s - x.s || x.c.name.localeCompare(y.c.name, 'tr'))
        .slice(0, limit)
        .map(x => x.c);
}

// Katalog: veritabanından okunan veriyle kurulur (tuik-monthly-db.loadCatalog).
//   teknik: [{ marka, model, tuik_model_adi, motor_gucu_hp, koruma, cekis_tipi, vites_sayisi, kullanim_alani }]
//   historyBrands: [marka] (tuik_veri'de geçmişte görülen yazımlar)
//   brandRules: [{ id, raw_key, raw_name, action, target_marka }]
//   modelRules: [{ id, brand_key, raw_key, raw_name, action, target_model }]
function buildCatalog({ teknik = [], historyBrands = [], brandRules = [], modelRules = [] } = {}) {
    const brands = new Map(); // brandKey -> { name, inTeknik }
    const models = new Map(); // brandKey -> { exact: Map(UPPER -> entry), byKey: Map(key -> [entry]), list: [entry] }
    for (const t of teknik) {
        const bName = cleanText(t.marka);
        const mName = cleanText(t.tuik_model_adi);
        if (!bName || !mName) continue;
        const bKey = keyOf(bName);
        if (!brands.has(bKey) || !brands.get(bKey).inTeknik) brands.set(bKey, { name: bName, inTeknik: true });
        if (!models.has(bKey)) models.set(bKey, { exact: new Map(), byKey: new Map(), list: [] });
        const bucket = models.get(bKey);
        const up = trUpper(mName);
        if (bucket.exact.has(up)) continue; // katalogda aynı tip iki kez (ör. HATTAT): ilkini kullan
        const entry = { name: mName, key: keyOf(mName), model: cleanText(t.model), teknik: t };
        bucket.exact.set(up, entry);
        if (!bucket.byKey.has(entry.key)) bucket.byKey.set(entry.key, []);
        bucket.byKey.get(entry.key).push(entry);
        bucket.list.push(entry);
    }
    for (const b of historyBrands) {
        const name = cleanText(b);
        const k = keyOf(name);
        if (k && !brands.has(k)) brands.set(k, { name, inTeknik: false });
    }
    const bRules = new Map();
    for (const r of brandRules) bRules.set(r.raw_key, r);
    const mRules = new Map();
    for (const r of modelRules) mRules.set(`${r.brand_key}|${r.raw_key}`, r);
    return { brands, models, brandRules: bRules, modelRules: mRules };
}

function findModel(catalog, brandKey, name) {
    const bucket = catalog.models.get(brandKey);
    if (!bucket) return { entry: null };
    const exact = bucket.exact.get(trUpper(name));
    if (exact) return { entry: exact };
    const list = bucket.byKey.get(keyOf(name)) || [];
    if (list.length === 1) return { entry: list[0] };
    if (list.length > 1) return { entry: null, ambiguous: list.map(e => e.name) };
    return { entry: null };
}

function resolveBrand(catalog, raw) {
    const key = keyOf(raw);
    const rule = catalog.brandRules.get(key);
    if (rule) {
        if (rule.action === 'exclude') return { status: 'excluded', rule };
        if (rule.action === 'alias') {
            const t = catalog.brands.get(keyOf(rule.target_marka));
            return { status: 'rule', name: t ? t.name : cleanText(rule.target_marka), key: keyOf(rule.target_marka), rule };
        }
        if (rule.action === 'new') return { status: 'rule', name: trUpper(raw), key, rule };
    }
    const known = catalog.brands.get(key);
    if (known) return { status: 'known', name: known.name, key };
    return { status: 'unmatched', name: trUpper(raw), key };
}

function resolveModel(catalog, brandKey, raw) {
    const key = keyOf(raw);
    const rule = catalog.modelRules.get(`${brandKey}|${key}`);
    if (rule) {
        if (rule.action === 'alias') {
            const hit = findModel(catalog, brandKey, rule.target_model);
            if (hit.entry) return { status: 'rule', name: hit.entry.name, entry: hit.entry, rule };
            return { status: 'unmatched', name: raw, note: `Kuraldaki hedef model katalogda yok: ${rule.target_model}` };
        }
        if (rule.action === 'new') {
            const hit = findModel(catalog, brandKey, raw);
            return { status: 'rule', name: hit.entry ? hit.entry.name : raw, entry: hit.entry || null, rule };
        }
    }
    const hit = findModel(catalog, brandKey, raw);
    if (hit.entry) return { status: 'known', name: hit.entry.name, entry: hit.entry };
    return { status: 'unmatched', name: raw, ambiguous: hit.ambiguous };
}

// Kayıtları katalogla eşleştirir; her kayda marka/model ve teknik bilgi ekler.
function resolveRecords(parsed, catalog) {
    const records = [];
    const excluded = parsed.excluded.slice();
    const unmatchedBrands = new Map();
    const unmatchedModels = new Map();
    const ruleHits = { brand: 0, model: 0 };
    const brandCache = new Map();
    const modelCache = new Map();

    for (const r of parsed.records) {
        let b = brandCache.get(r.brandRaw);
        if (!b) { b = resolveBrand(catalog, r.brandRaw); brandCache.set(r.brandRaw, b); }
        if (b.status === 'excluded') { excluded.push({ ...r, reason: 'marka_haric' }); continue; }
        if (b.status === 'rule') ruleHits.brand++;

        const mk = `${b.key}|${r.modelRaw}`;
        let m = modelCache.get(mk);
        if (!m) { m = resolveModel(catalog, b.key, r.modelRaw); modelCache.set(mk, m); }
        if (m.status === 'rule') ruleHits.model++;

        const rec = { ...r, brand: b.name, brandKey: b.key, model: m.name, teknik: m.entry ? m.entry.teknik : null,
            brandStatus: b.status, modelStatus: m.status };
        records.push(rec);

        if (b.status === 'unmatched') {
            const u = unmatchedBrands.get(b.key) || { raw: r.brandRaw, key: b.key, rows: 0, units: 0, models: new Map() };
            u.rows++; u.units += r.count;
            u.models.set(r.modelRaw, (u.models.get(r.modelRaw) || 0) + r.count);
            unmatchedBrands.set(b.key, u);
        } else if (m.status === 'unmatched') {
            const k = `${b.key}|${keyOf(r.modelRaw)}`;
            const u = unmatchedModels.get(k) || { brand: b.name, brandKey: b.key, raw: r.modelRaw, key: keyOf(r.modelRaw), rows: 0, units: 0,
                note: m.note || null, ambiguous: m.ambiguous || null };
            u.rows++; u.units += r.count;
            unmatchedModels.set(k, u);
        }
    }

    const brandCandidates = [...catalog.brands.entries()].map(([key, v]) => ({ key, name: v.name }));
    const brandsOut = [...unmatchedBrands.values()].sort((a, b) => b.units - a.units).map(u => ({
        raw: u.raw, key: u.key, rows: u.rows, units: u.units,
        models: [...u.models.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, units]) => ({ name, units })),
        suggestions: suggest(u.key, brandCandidates).map(c => c.name)
    }));
    const modelsOut = [...unmatchedModels.values()].sort((a, b) => b.units - a.units || a.raw.localeCompare(b.raw, 'tr')).map(u => {
        const bucket = catalog.models.get(u.brandKey);
        const cands = bucket ? bucket.list : [];
        const sugg = u.ambiguous ? cands.filter(c => u.ambiguous.includes(c.name)) : suggest(u.key, cands);
        return {
            brand: u.brand, brandKey: u.brandKey, raw: u.raw, key: u.key, rows: u.rows, units: u.units, note: u.note,
            suggestions: sugg.map(c => ({ name: c.name, model: c.model || null }))
        };
    });
    return { records, excluded, unmatchedBrands: brandsOut, unmatchedModels: modelsOut, ruleHits };
}

// ---------- Özet ----------

function summarize(parsed, resolved, tableInfo) {
    const sum = (list) => list.reduce((s, r) => s + r.count, 0);
    const periods = new Map();
    for (const r of resolved.records) {
        const k = `${r.year}-${r.month}`;
        const p = periods.get(k) || { year: r.year, month: r.month, label: periodLabel(r.year, r.month), rows: 0, units: 0 };
        p.rows++; p.units += r.count;
        periods.set(k, p);
    }
    const periodList = [...periods.values()].sort((a, b) => a.year - b.year || a.month - b.month);

    const exMap = new Map();
    for (const r of resolved.excluded) {
        const e = exMap.get(r.reason) || { reason: r.reason, label: EXCLUDE_REASONS[r.reason] || r.reason, rows: 0, units: 0, brands: new Map() };
        e.rows++; e.units += r.count;
        e.brands.set(r.brandRaw, (e.brands.get(r.brandRaw) || 0) + r.count);
        exMap.set(r.reason, e);
    }
    const excluded = [...exMap.values()].map(e => ({
        reason: e.reason, label: e.label, rows: e.rows, units: e.units,
        brands: [...e.brands.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([name, units]) => ({ name, units }))
    }));

    const importedUnits = sum(resolved.records);
    const excludedUnits = sum(resolved.excluded);
    const fileUnits = importedUnits + excludedUnits;

    const errors = parsed.errors.slice();
    const warnings = [];

    // Kontrol toplamı (dosyada TOPLAM satırı varsa)
    let controlTotal = null;
    if (parsed.totals.length) {
        const value = Math.max(...parsed.totals.map(t => t.value));
        controlTotal = { value, fileUnits, matches: value === fileUnits };
        if (!controlTotal.matches && errors.length === 0) {
            errors.push({ line: parsed.totals.find(t => t.value === value).line, message: `Dosyadaki TOPLAM (${value}) satırların toplamıyla (${fileUnits}) uyuşmuyor` });
        }
    }

    // Başlıktaki dönem (ör. "Trafiğe kaydı yapılan traktörler, Kasım 2021") verideki dönemle uyuşmalı
    const titlePeriod = parseTitlePeriod(tableInfo.titleLines || []);
    const allPeriods = new Set(parsed.records.concat(parsed.excluded).map(r => `${r.year}-${r.month}`));
    if (titlePeriod && allPeriods.size === 1) {
        const [y, m] = [...allPeriods][0].split('-').map(Number);
        if (titlePeriod.year !== y || titlePeriod.month !== m) {
            errors.push({ line: 0, message: `Dosya başlığı ${periodLabel(titlePeriod.year, titlePeriod.month)} diyor, satırlar ${periodLabel(y, m)}` });
        }
    }
    if (allPeriods.size > 1) warnings.push(`Dosyada ${allPeriods.size} farklı ay var; her ay ayrı ayrı yeniden yazılacak.`);

    const missingRecommended = RECOMMENDED_FIELDS.filter(f => !tableInfo.header.map[f]).map(f => FIELDS[f].label);
    if (missingRecommended.length) warnings.push(`Dosyada şu sütunlar yok: ${missingRecommended.join(', ')}. Bu bilgiler boş kalacak${missingRecommended.includes('YAKIT TÜRÜ') ? '; benzinli araçlar ayıklanamaz' : ''}.`);
    if (!tableInfo.header.map.provinceCode) warnings.push('İL KODU sütunu yok; iller adlarından bulundu.');
    if (tableInfo.header.unknown.length) warnings.push(`Tanınmayan sütunlar yok sayıldı: ${tableInfo.header.unknown.join(', ')}`);
    if (tableInfo.header.dup.length) warnings.push(`Aynı alan için ikinci sütun yok sayıldı: ${tableInfo.header.dup.join(', ')}`);
    if (tableInfo.otherSheets && tableInfo.otherSheets.length) warnings.push(`Başka sayfalarda da tablo var, yalnızca "${tableInfo.sheet.name}" okundu: ${tableInfo.otherSheets.join(', ')}`);
    const ccWarn = resolved.records.filter(r => r.ccWarn).length;
    if (ccWarn) warnings.push(`${ccWarn} satırda motor hacmi sayı değil; olduğu gibi saklanacak.`);

    // Tamamen aynı satırlar (13 sütunun hepsi aynı)
    const seen = new Map();
    let dupRows = 0;
    for (const r of resolved.records) {
        const k = [r.year, r.month, r.provinceCode, r.vehicleType, r.brandRaw, r.modelRaw, r.fuel, r.usage, r.modelYearRaw, r.cc, r.color].join('\u0001');
        if (seen.has(k)) dupRows++; else seen.set(k, true);
    }
    if (dupRows) warnings.push(`${dupRows} satır başka bir satırla tüm sütunlarda aynı; ikisi de aktarılacak (TÜİK dosyasında olduğu gibi).`);

    if (!resolved.records.length && !errors.length) errors.push({ line: 0, message: 'Aktarılacak traktör satırı yok.' });

    return {
        periods: periodList,
        titlePeriod: titlePeriod ? { year: titlePeriod.year, month: titlePeriod.month, label: periodLabel(titlePeriod.year, titlePeriod.month), text: titlePeriod.text } : null,
        totals: {
            importedRows: resolved.records.length,
            importedUnits,
            excludedRows: resolved.excluded.length,
            excludedUnits,
            fileRows: resolved.records.length + resolved.excluded.length,
            fileUnits,
            noteRows: parsed.notes
        },
        controlTotal,
        excluded,
        errorCount: errors.length,
        errors: errors.slice(0, MAX_LISTED_ERRORS),
        warnings,
        unmatchedBrands: resolved.unmatchedBrands,
        unmatchedModels: resolved.unmatchedModels,
        ruleHits: resolved.ruleHits
    };
}

// Dosyayı okuyup doğrular ve katalogla eşleştirir. Dönüş: { summary, records, file }
function analyzeFile(buf, { fileName = '', catalog, xlsxLib, now = new Date() } = {}) {
    const { format, sheets } = readSheets(buf, fileName, xlsxLib);
    const { table, otherSheets } = findTable(sheets);
    if (table.header.dup.some(d => HEADER_LOOKUP.has(keyOf(d)) && REQUIRED_FIELDS.includes(HEADER_LOOKUP.get(keyOf(d))))) {
        throw userError(`Zorunlu bir sütun iki kez var: ${table.header.dup.join(', ')}`, 422);
    }
    const parsed = parseRecords(table, { now });
    const resolved = resolveRecords(parsed, catalog || buildCatalog());
    const tableInfo = { header: table.header, titleLines: table.titleLines, sheet: table.sheet, otherSheets };
    const summary = summarize(parsed, resolved, tableInfo);
    summary.file = {
        name: String(fileName || '').slice(0, 200),
        size: buf.length,
        sha256: sha256(buf),
        format,
        sheet: table.sheet.name,
        headerRow: table.sheet.firstRow + table.headerIndex,
        columns: Object.fromEntries(Object.entries(table.header.map).map(([f, v]) => [FIELDS[f].label, v.header]))
    };
    summary.unmatchedCount = summary.unmatchedBrands.length + summary.unmatchedModels.length;
    summary.canCommit = summary.errorCount === 0 && resolved.records.length > 0;
    return { summary, records: resolved.records };
}

function provinceList() {
    return [...PROVINCES.values()].sort((a, b) => a.code - b.code).map(p => ({ code: p.code, name: p.upper }));
}

module.exports = {
    analyzeFile,
    provinceList,
    findModel,
    resolveBrand,
    resolveModel,
    suggest,
    buildCatalog,
    readSheets,
    findTable,
    parseRecords,
    resolveRecords,
    resolveProvince,
    parseModelYear,
    parseTitlePeriod,
    normalizeCc,
    toInt,
    cleanText,
    trUpper,
    fold,
    keyOf,
    similarity,
    periodLabel,
    sha256,
    userError,
    FIELDS,
    EXCLUDE_REASONS,
    MAX_FILE_BYTES
};
