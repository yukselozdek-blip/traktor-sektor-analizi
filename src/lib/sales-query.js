'use strict';
// Yapılandırılmış satış sorgusu: asistanın (canlı sesli görüşme, yazılı sohbet, WhatsApp/telefon, web sohbeti)
// sayısal satış sorularını serbest metinden SQL üretmeden, süzgeçleri birleştirerek kesin rakamla cevaplaması için.
//
// Kaynak: TÜİK tescil verisi (tuik_veri), model teknik verisiyle (teknik_veri: motor gücü, çekiş, kullanım alanı,
// koruma) ve il tablosuyla (bölge) birleşir. Model yılı penceresi panodaki satış görünümüyle aynıdır.
// Süzgeçler: beygir aralığı, marka, model, il, bölge, dönem (ay, yıl, yılbaşından bugüne, son 12 ay, tüm yıllar),
// çekiş, kategori (tarla/bahçe), kabin. Sonuç: toplam adet, pazar payı, geçen yılın aynı dönemi ve sıralama.
//
// Sorgular yalnız sabit SQL ve parametre kullanır; kullanıcıdan gelen hiçbir değer SQL metnine yazılmaz.
// Söylenen sayılar ("doksan", "yüz on") ve bariz yazım hataları ("1110 beygir" → 110) yorumlanır,
// yapılan varsayım sonuca açıkça yazılır; anlamlı bir yorum yoksa sorgu çalıştırılmaz, geri sorulur.

const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const REGIONS = ['Marmara', 'Ege', 'Akdeniz', 'İç Anadolu', 'Karadeniz', 'Doğu Anadolu', 'Güneydoğu Anadolu'];
const GROUPS = ['none', 'brand', 'model', 'province', 'region', 'hp_band', 'drive_type', 'category', 'month', 'year'];
const PERIODS = ['ytd', 'year', 'latest_month', 'last_12_months', 'all'];
// Ekran şablonları: uygulamanın rapor sayfalarına karşılık gelir (Marka & Distribütör, Satış Analizi, Türkiye Haritası,
// Tarihsel Gelişim, HP Segment Merkezi, Marka Karşılaştırma, Bölgesel Mekanizasyon). Şablon sorgunun kırılımını belirler,
// ekranda yalnız istenen bilgi gösterilir. group: zorunlu kırılım; limit/period: verilmediyse varsayılan.
const TEMPLATES = {
    auto: {},
    market_share: { group: 'brand', limit: 10, title: 'Pazar payı' },
    top_models: { group: 'model', limit: 10, title: 'En çok satan modeller' },
    province_map: { group: 'province', title: 'İllere göre satış' },
    monthly_trend: { group: 'month', period: 'last_12_months', title: 'Aylık gidişat' },
    yearly_trend: { group: 'year', period: 'all', title: 'Yıllık gidişat' },
    hp_segments: { group: 'hp_band', limit: 20, title: 'Beygir gruplarına göre' },
    brand_comparison: { group: 'brand', title: 'Marka karşılaştırma' },
    region_split: { group: 'region', limit: 10, title: 'Bölgelere göre' },
    drive_split: { group: 'drive_type', limit: 5, title: 'Çekişe göre' },
    year_over_year: { group: 'none', title: 'Geçen yılla karşılaştırma' },
    table: {},
    none: {}
};
const TEMPLATE_NAMES = Object.keys(TEMPLATES);
const HP_PLAUSIBLE_MAX = 400; // Türkiye pazarında bundan güçlü traktör yok denecek kadar az; üstü yazım hatası sayılır.
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;
const TIME_LIMIT = 36;
const PROVINCE_ROWS = 81;   // il haritası için bütün iller (sesli cevap yine limit kadar sayar)

const SALES_TOOL = {
    name: 'query_sales',
    description: 'Exact Turkish tractor sales (registration) figures from the app database with combinable filters. '
        + 'Use it for every numeric sales question: units sold, totals, market share, rankings, comparisons and trends, '
        + 'filtered by horsepower (HP) range, brand, model, province, region, period (month, year, year to date, last 12 months), '
        + 'drive type (2WD/4WD), category (field or orchard) and cabin. Pass the numbers exactly as the person said them; '
        + 'the tool fixes obvious slips (for example 1110 HP becomes 110 HP) and tells you what it assumed. '
        + 'Returns a short Turkish summary with the figures, the period used, any assumptions and, if there is no data, a clear statement of that.',
    parameters: {
        type: 'object',
        properties: {
            hp_min: { type: 'number', description: 'Lowest engine power in HP (inclusive), e.g. 90' },
            hp_max: { type: 'number', description: 'Highest engine power in HP (inclusive), e.g. 110' },
            brands: { type: 'array', items: { type: 'string' }, description: 'Brand names, e.g. ["New Holland", "Massey Ferguson"]' },
            model: { type: 'string', description: 'Model name or part of it, e.g. "TD5.110" or "5050"' },
            provinces: { type: 'array', items: { type: 'string' }, description: 'Province names, e.g. ["Konya"]' },
            region: { type: 'string', enum: REGIONS, description: 'Geographic region of Türkiye' },
            year: { type: 'integer', description: 'Year, e.g. 2025. Leave empty for the newest data year.' },
            year_to: { type: 'integer', description: 'Last year for a multi-year range (with year as the first year)' },
            month: { type: 'integer', description: 'Month 1-12 (single month, or the first month with month_to)' },
            month_to: { type: 'integer', description: 'Last month 1-12 of a month range' },
            period: { type: 'string', enum: PERIODS, description: 'ytd = January to the newest month with data (default), year = whole year, latest_month = newest month with data, last_12_months, all = every year' },
            drive_type: { type: 'string', enum: ['2WD', '4WD'], description: 'Drive type' },
            category: { type: 'string', enum: ['tarla', 'bahce'], description: 'tarla = field tractor, bahce = orchard/vineyard tractor' },
            cabin: { type: 'string', enum: ['kabinli', 'rollbar'], description: 'With cabin or with roll bar' },
            group_by: { type: 'string', enum: GROUPS, description: 'Ranking or breakdown dimension. Default: brand (model when one brand is given). none = only the total.' },
            limit: { type: 'integer', description: 'How many ranking rows, 1-20 (default 5)' },
            template: { type: 'string', enum: TEMPLATE_NAMES, description: 'Report template shown full screen while you keep talking; it also sets the breakdown. '
                + 'market_share = brand shares (bar chart), top_models = best-selling models, province_map = Turkey province map, monthly_trend = month-by-month line, '
                + 'yearly_trend = year-by-year line, hp_segments = horsepower groups, brand_comparison = the given brands side by side, region_split = regions, '
                + 'drive_split = two-wheel against four-wheel drive, year_over_year = this period against the same period last year, table = the same figures as a table, '
                + 'auto (default) = picks one from the breakdown, none = show nothing. Pick the one that matches the question; show only what was asked.' },
            views: { type: 'array', items: { type: 'string', enum: ['chart', 'table', 'map'] }, description: 'Optional: which views the person asked to see, in their order (for example ["table", "chart", "map"]). The screen opens on the first and the person can swipe to the others. For one province with a ranking, the map highlights that province.' }
        }
    }
};

// ---------- metin yardımcıları ----------
const FOLD_FROM = 'ÇĞİÖŞÜçğıiöşü';
const FOLD_TO = 'CGIOSUCGIIOSU';
// Karşılaştırma anahtarı: büyük harf, Türkçe harfler ASCII, harf ve rakam dışı her şey atılır.
function foldKey(s) {
    let out = '';
    for (const ch of String(s == null ? '' : s)) {
        const i = FOLD_FROM.indexOf(ch);
        out += i >= 0 ? FOLD_TO[i] : ch;
    }
    return out.toUpperCase().replace(/[^A-Z0-9]/g, '');
}
// Aynı anahtarın SQL karşılığı (translate fazladan verilen karakterleri siler).
const foldSql = expr => `translate(UPPER(COALESCE(${expr}, '')), '${FOLD_FROM} .-_/''()+', '${FOLD_TO}')`;

// Kesme işaretinden sonraki ekleri ve sondaki bulunma eklerini atar: "Konya'da" → "Konya".
function stripSuffix(s) {
    return String(s || '').replace(/['’`].*$/, '').trim();
}

const BRAND_ALIASES = {
    MF: 'MASSEYFERGUSON', MASSEY: 'MASSEYFERGUSON', NH: 'NEWHOLLAND', NEWHOLAND: 'NEWHOLLAND', NYUHOLLAND: 'NEWHOLLAND',
    JD: 'JOHNDEERE', DEERE: 'JOHNDEERE', CASEIH: 'CASE', DEUTZFAHR: 'DEUTZ', KIOTI: 'KIOTI', LS: 'LSTRACTOR',
    ANTONIO: 'ANTONIOCARRARO', CARRARO: 'ANTONIOCARRARO'
};

// ---------- sayılar ----------
const NUM_WORDS = [
    ['altmis', 60], ['yetmis', 70], ['seksen', 80], ['doksan', 90], ['yirmi', 20], ['otuz', 30], ['sekiz', 8], ['dokuz', 9],
    ['sifir', 0], ['dort', 4], ['yedi', 7], ['kirk', 40], ['elli', 50], ['alti', 6], ['iki', 2], ['bes', 5], ['bir', 1],
    ['uc', 3], ['on', 10], ['yuz', 100], ['bin', 1000]
];
const lowerFold = s => foldKey(s).toLowerCase();

// "yüz on", "doksan", "bin iki yüz" gibi Türkçe sayıları çözer. Çözülemezse null.
function parseTurkishNumber(text) {
    const words = String(text || '').toLowerCase().split(/[\s-]+/).map(lowerFold).filter(Boolean);
    if (!words.length) return null;
    let total = 0;
    let cur = 0;
    let seen = false;
    for (const w of words) {
        let rest = w;
        while (rest) {
            const hit = NUM_WORDS.find(([k]) => rest.startsWith(k));
            if (!hit) return null;
            const v = hit[1];
            rest = rest.slice(hit[0].length);
            seen = true;
            if (v === 100) cur = (cur || 1) * 100;
            else if (v === 1000) { total += (cur || 1) * 1000; cur = 0; } else cur += v;
        }
    }
    return seen ? total + cur : null;
}

// Sayı, "110", "1.110", "110 hp", "yüz on" → sayı. Geçersizse null.
function toNumber(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    const s = String(v).trim().toLowerCase().replace(/\b(hp|bg|ps|beygir|beygir gucu)\b/g, '').trim();
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ''));
    const m = s.match(/^-?\d+(?:[.,]\d+)?$/);
    if (m) return Number(s.replace(',', '.'));
    return parseTurkishNumber(s);
}

// Tek rakam silinerek elde edilebilen sayılar ("1110" → 110, 111). Çift yazılan rakamı ve fazladan basılan tuşu yakalar.
function oneDigitDeletions(n) {
    const s = String(Math.round(n));
    const out = new Set();
    for (let i = 0; i < s.length; i++) {
        const c = s.slice(0, i) + s.slice(i + 1);
        if (c && !/^0\d/.test(c)) out.add(Number(c));
    }
    return Array.from(out).sort((a, b) => a - b);
}

const fmtInt = n => String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
const fmtPct = x => (Math.round(x * 10) / 10).toFixed(1).replace('.', ',').replace(/,0$/, '');
const fmtHp = n => (Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10).replace('.', ','));

// ---------- süzgeç çözümleme (saf, veritabanı gerekmez) ----------
function normalizeHp(minIn, maxIn) {
    const notes = [];
    let min = toNumber(minIn);
    let max = toNumber(maxIn);
    if (min != null && min <= 0) min = null;
    if (max != null && max <= 0) return { error: 'Beygir sınırı sıfırdan büyük olmalı. Kaç beygire kadar bakayım?' };

    const repair = (bad, other, side) => {
        const lo = side === 'max' ? (other || 0) : 0;
        const hi = side === 'max' ? HP_PLAUSIBLE_MAX : Math.min(HP_PLAUSIBLE_MAX, other == null ? HP_PLAUSIBLE_MAX : other);
        const c = oneDigitDeletions(bad).filter(x => x > 0 && x >= lo && x <= hi && (side === 'max' ? x > lo : true));
        return c.length ? c[0] : null;
    };

    if (max != null && max > HP_PLAUSIBLE_MAX) {
        const fixed = repair(max, min, 'max');
        if (fixed == null) return { error: `${fmtInt(max)} beygir bir traktör için çok yüksek görünüyor. Kaç beygire kadar bakayım?` };
        notes.push(`Üst sınır ${fmtInt(max)} beygir olarak geldi; traktörde bu kadar güç olmadığı için ${fixed} beygir kabul ettim.`);
        max = fixed;
    }
    if (min != null && min > HP_PLAUSIBLE_MAX) {
        const fixed = repair(min, max, 'min');
        if (fixed == null) return { error: `${fmtInt(min)} beygir bir traktör için çok yüksek görünüyor. Kaç beygirden başlayayım?` };
        notes.push(`Alt sınır ${fmtInt(min)} beygir olarak geldi; ${fixed} beygir kabul ettim.`);
        min = fixed;
    }
    if (min != null && max != null && min > max) {
        notes.push(`Beygir sınırları ters gelmişti; ${fmtHp(max)}–${fmtHp(min)} beygir olarak aldım.`);
        [min, max] = [max, min];
    }
    return { min, max, notes };
}

const clampMonth = m => { const n = toNumber(m); return n != null && n >= 1 && n <= 12 ? Math.round(n) : null; };
function toYear(y) {
    const n = toNumber(y);
    if (n == null) return null;
    if (n >= 0 && n < 100) return 2000 + Math.round(n);
    return n >= 1990 && n <= 2100 ? Math.round(n) : null;
}
const ym = (y, m) => y * 100 + m;
const shiftMonths = (y, m, d) => { const t = y * 12 + (m - 1) + d; return { y: Math.floor(t / 12), m: (t % 12) + 1 }; };

function periodLabel(from, to) {
    if (!from) return 'tüm yıllar';
    if (from.y === to.y && from.m === to.m) return `${MONTHS_TR[from.m - 1]} ${from.y}`;
    if (from.y === to.y && from.m === 1 && to.m === 12) return `${from.y} yılı`;
    if (from.y === to.y) return `${from.y} ${MONTHS_TR[from.m - 1]}–${MONTHS_TR[to.m - 1]}`;
    if (from.m === 1 && to.m === 12) return `${from.y}–${to.y} yılları`;
    return `${MONTHS_TR[from.m - 1]} ${from.y} – ${MONTHS_TR[to.m - 1]} ${to.y}`;
}

// Dönem: { from, to } (dahil) ya da tüm yıllar (from null). latest: verideki en son { year, month }.
function resolvePeriod(args, latest) {
    const L = latest && latest.year ? { y: Number(latest.year), m: Number(latest.month) || 12 } : null;
    const notes = [];
    const period = PERIODS.includes(args.period) ? args.period : null;
    const year = toYear(args.year);
    const yearTo = toYear(args.year_to);
    const month = clampMonth(args.month);
    const monthTo = clampMonth(args.month_to);
    let from;
    let to;
    if (period === 'all' && year == null) return { from: null, to: null, label: 'tüm yıllar', notes };
    if (year != null) {
        if (month != null) { from = { y: year, m: month }; to = { y: yearTo || year, m: monthTo || month }; }
        else if (yearTo != null && yearTo !== year) { from = { y: Math.min(year, yearTo), m: 1 }; to = { y: Math.max(year, yearTo), m: 12 }; }
        else if (period === 'ytd' && L) { from = { y: year, m: 1 }; to = { y: year, m: L.m }; }
        else { from = { y: year, m: 1 }; to = { y: year, m: 12 }; }
    } else if (!L) {
        return { from: null, to: null, label: 'tüm yıllar', notes };
    } else if (month != null) {
        const y = month <= L.m ? L.y : L.y - 1;
        from = { y, m: month }; to = { y, m: monthTo && monthTo >= month ? monthTo : month };
    } else if (period === 'latest_month') {
        from = { y: L.y, m: L.m }; to = { y: L.y, m: L.m };
    } else if (period === 'last_12_months') {
        from = shiftMonths(L.y, L.m, -11); to = { y: L.y, m: L.m };
    } else if (period === 'year') {
        from = { y: L.y, m: 1 }; to = { y: L.y, m: 12 };
    } else {
        from = { y: L.y, m: 1 }; to = { y: L.y, m: L.m };
    }
    if (ym(from.y, from.m) > ym(to.y, to.m)) [from, to] = [to, from];
    let beyond = false;
    if (L && ym(to.y, to.m) > ym(L.y, L.m)) {
        if (ym(from.y, from.m) > ym(L.y, L.m)) beyond = true;
        else { to = { y: L.y, m: L.m }; notes.push(`Veri ${MONTHS_TR[L.m - 1]} ${L.y} ayına kadar var; dönem oraya kadar hesaplandı.`); }
    }
    return { from, to, label: periodLabel(from, to), notes, beyond };
}

function cleanList(v, max = 6) {
    const arr = Array.isArray(v) ? v : (v == null || v === '' ? [] : String(v).split(/,|\bve\b|\bile\b/));
    return arr.map(x => stripSuffix(String(x).trim()).replace(/\s+(ili|il|şehri|sehri|merkezi)$/i, '').trim()).filter(x => x && x.length <= 60).slice(0, max);
}

// Aracın gelen argümanlarını doğrular. Döner: { filters, notes } ya da { clarify }.
// Şablon kırılımı belirler; dönem ve satır sayısı verilmediyse şablonun varsayılanı kullanılır.
function applyTemplate(rawArgs) {
    const args = Object.assign({}, rawArgs && typeof rawArgs === 'object' ? rawArgs : {});
    const t = TEMPLATES[args.template];
    if (!t || !t.group) return args;
    args.group_by = t.group;
    if (t.group === 'brand' && args.template === 'brand_comparison') {
        const n = cleanList(args.brands || args.brand).length;
        if (n && args.limit == null) args.limit = n;
    }
    if (t.limit && args.limit == null) args.limit = t.limit;
    if (t.period && args.period == null && args.year == null && args.month == null) args.period = t.period;
    return args;
}

function normalizeSalesArgs(rawArgs, latest) {
    const args = applyTemplate(rawArgs);
    const hp = normalizeHp(args.hp_min, args.hp_max);
    if (hp.error) return { clarify: hp.error };
    const per = resolvePeriod(args, latest);
    const brands = cleanList(args.brands || args.brand);
    const provinces = cleanList(args.provinces || args.province);
    const regionKey = foldKey(args.region);
    const region = regionKey ? REGIONS.find(r => foldKey(r) === regionKey || foldKey(r).startsWith(regionKey)) || null : null;
    const notes = hp.notes.concat(per.notes);
    if (args.region && !region) notes.push(`"${String(args.region).slice(0, 40)}" diye bir bölge yok; bölge süzgeci uygulanmadı.`);
    const drive = /4|dort|cift/i.test(lowerFold(args.drive_type)) ? '4WD' : (/2|iki|tek/i.test(lowerFold(args.drive_type)) ? '2WD' : null);
    const category = /bah/.test(lowerFold(args.category)) ? 'bahce' : (/tar/.test(lowerFold(args.category)) ? 'tarla' : null);
    const cabin = /kabin/.test(lowerFold(args.cabin)) ? 'kabinli' : (/rol|roll|rops/.test(lowerFold(args.cabin)) ? 'rollbar' : null);
    const model = stripSuffix(args.model || '').slice(0, 60);
    let group = GROUPS.includes(args.group_by) ? args.group_by : null;
    if (!group) group = brands.length === 1 && !model ? 'model' : (model ? 'none' : 'brand');
    const isTime = group === 'month' || group === 'year';
    let limit = Math.round(toNumber(args.limit) || 0);
    limit = isTime ? TIME_LIMIT : Math.min(Math.max(limit || DEFAULT_LIMIT, 1), MAX_LIMIT);
    return {
        filters: {
            hpMin: hp.min, hpMax: hp.max,
            brands: brands.map(b => ({ raw: b, key: BRAND_ALIASES[foldKey(b)] || foldKey(b) })).filter(b => b.key.length >= 2),
            model: model ? { raw: model, key: foldKey(model) } : null,
            provinces: provinces.map(p => ({ raw: p, key: foldKey(p) })).filter(p => p.key.length >= 2),
            region, drive, category, cabin,
            from: per.from, to: per.to, periodLabel: per.label, beyond: !!per.beyond,
            group, limit
        },
        notes
    };
}

// ---------- SQL ----------
const BRAND_NORM = `CASE WHEN UPPER(tv.marka) = 'CASE IH' THEN 'CASE' WHEN UPPER(tv.marka) = 'DEUTZ-FAHR' THEN 'DEUTZ' WHEN UPPER(tv.marka) = 'KIOTI' THEN 'KİOTİ' ELSE UPPER(tv.marka) END`;
const TK_BRAND_NORM = `CASE WHEN UPPER(t.marka) = 'CASE IH' THEN 'CASE' WHEN UPPER(t.marka) = 'DEUTZ-FAHR' THEN 'DEUTZ' WHEN UPPER(t.marka) = 'KIOTI' THEN 'KİOTİ' ELSE UPPER(t.marka) END`;
const HP_BAND = `CASE WHEN hp IS NULL THEN 'beygir bilgisi yok'
    WHEN ROUND(hp) <= 39 THEN '1-39 beygir' WHEN ROUND(hp) <= 49 THEN '40-49 beygir' WHEN ROUND(hp) <= 59 THEN '50-59 beygir'
    WHEN ROUND(hp) <= 69 THEN '60-69 beygir' WHEN ROUND(hp) <= 79 THEN '70-79 beygir' WHEN ROUND(hp) <= 89 THEN '80-89 beygir'
    WHEN ROUND(hp) <= 99 THEN '90-99 beygir' WHEN ROUND(hp) <= 109 THEN '100-109 beygir' WHEN ROUND(hp) <= 119 THEN '110-119 beygir'
    ELSE '120 beygir ve üstü' END`;
const GROUP_EXPR = {
    brand: 'brand',
    model: `brand || ' ' || model`,
    province: 'province',
    region: `COALESCE(region, 'bölge bilgisi yok')`,
    hp_band: HP_BAND,
    drive_type: `COALESCE(drive, 'çekiş bilgisi yok')`,
    category: `COALESCE(category, 'kategori bilgisi yok')`,
    month: `LPAD(yr::text, 4, '0') || '-' || LPAD(mo::text, 2, '0')`,
    year: 'yr::text'
};
const GROUP_TITLE = {
    brand: 'Markalara göre', model: 'Modellere göre', province: 'İllere göre', region: 'Bölgelere göre',
    hp_band: 'Beygir gruplarına göre', drive_type: 'Çekişe göre', category: 'Kategoriye göre', month: 'Aylara göre', year: 'Yıllara göre'
};

function makeParams() {
    const values = [];
    return { values, p(v) { values.push(v); return `$${values.length}`; } };
}

// Dönem ve coğrafya süzgeçli taban (CTE). Marka/model/beygir/çekiş gibi özellik süzgeçleri dışarıda uygulanır,
// böylece aynı tabandan hem süzülmüş toplam hem de pazarın tamamı (pay için) tek sorguda çıkar.
function baseCte(f, P, shiftYears = 0) {
    const where = [
        'tv.tescil_yil IS NOT NULL', 'tv.tescil_ay BETWEEN 1 AND 12', 'tv.tescil_yil BETWEEN 1990 AND 2100',
        '(tv.model_yili IS NULL OR tv.tescil_yil = tv.model_yili OR tv.tescil_yil = tv.model_yili + 1)'
    ];
    if (f.from) {
        where.push(`(tv.tescil_yil * 100 + tv.tescil_ay) BETWEEN ${P.p(ym(f.from.y - shiftYears, f.from.m))} AND ${P.p(ym(f.to.y - shiftYears, f.to.m))}`);
    }
    if (f.provinces.length) where.push(`${foldSql('tv.sehir_adi')} LIKE ANY(${P.p(f.provinces.map(x => x.key + '%'))}::text[])`);
    if (f.region) where.push(`${foldSql('p.region')} = ${P.p(foldKey(f.region))}`);
    return `WITH tk AS (
    SELECT ${foldSql(TK_BRAND_NORM)} AS bkey, UPPER(COALESCE(t.tuik_model_adi, '')) AS mkey,
        MAX(NULLIF(t.model, '')) AS model_name,
        AVG(NULLIF(t.motor_gucu_hp, 0)) AS hp,
        MODE() WITHIN GROUP (ORDER BY CASE WHEN UPPER(COALESCE(t.cekis_tipi, '')) LIKE '%4%' THEN '4WD' WHEN UPPER(COALESCE(t.cekis_tipi, '')) LIKE '%2%' THEN '2WD' END) AS drive,
        MODE() WITHIN GROUP (ORDER BY CASE WHEN LOWER(COALESCE(t.kullanim_alani, '')) LIKE '%bah%' THEN 'bahce' ELSE 'tarla' END) AS category,
        MODE() WITHIN GROUP (ORDER BY CASE WHEN LOWER(COALESCE(t.koruma, '')) LIKE '%kabin%' THEN 'kabinli' ELSE 'rollbar' END) AS cabin
    FROM teknik_veri t
    GROUP BY 1, 2
), base AS (
    SELECT ${BRAND_NORM} AS brand, ${foldSql(BRAND_NORM)} AS bkey,
        COALESCE(tk.model_name, tv.tuik_model_adi, '?') AS model,
        ${foldSql("COALESCE(tk.model_name, '')")} || '|' || ${foldSql('tv.tuik_model_adi')} AS mfold,
        COALESCE(p.name, INITCAP(tv.sehir_adi), 'il bilgisi yok') AS province, p.region AS region,
        tk.hp, tk.drive, tk.category, tk.cabin,
        tv.tescil_yil AS yr, tv.tescil_ay AS mo, COALESCE(tv.satis_adet, 0) AS qty
    FROM tuik_veri tv
    LEFT JOIN tk ON tk.bkey = ${foldSql(BRAND_NORM)} AND tk.mkey = UPPER(COALESCE(tv.tuik_model_adi, ''))
    LEFT JOIN provinces p ON p.plate_code = LPAD(COALESCE(tv.sehir_kodu, 0)::text, 2, '0')
    WHERE ${where.join('\n      AND ')}
)`;
}

// Özellik süzgeçleri (base üzerinde). withHp=false: beygir dışındaki süzgeçler (beygir bilgisi olmayanları saymak için).
function attrWhere(f, P, withHp = true) {
    const w = [];
    if (f.brands.length) {
        w.push(`EXISTS (SELECT 1 FROM unnest(${P.p(f.brands.map(b => b.key))}::text[]) AS u(k) WHERE bkey LIKE u.k || '%' OR (length(bkey) >= 4 AND u.k LIKE bkey || '%'))`);
    }
    if (f.model && f.model.key) w.push(`mfold LIKE ${P.p('%' + f.model.key + '%')}`);
    if (withHp && f.hpMin != null) w.push(`ROUND(hp) >= ${P.p(f.hpMin)}`);
    if (withHp && f.hpMax != null) w.push(`ROUND(hp) <= ${P.p(f.hpMax)}`);
    if (f.drive) w.push(`drive = ${P.p(f.drive)}`);
    if (f.category) w.push(`category = ${P.p(f.category)}`);
    if (f.cabin) w.push(`cabin = ${P.p(f.cabin)}`);
    return w.length ? w.join(' AND ') : 'TRUE';
}

function buildSummarySql(f, shiftYears = 0) {
    const P = makeParams();
    const cte = baseCte(f, P, shiftYears);
    const all = attrWhere(f, P, true);
    const hasHp = f.hpMin != null || f.hpMax != null;
    const unknown = hasHp ? `${attrWhere(f, P, false)} AND hp IS NULL` : 'FALSE';
    return {
        text: `/* sales:summary */ ${cte}
SELECT COALESCE(SUM(qty) FILTER (WHERE ${all}), 0)::bigint AS total,
       COALESCE(SUM(qty), 0)::bigint AS market_total,
       COALESCE(SUM(qty) FILTER (WHERE ${unknown}), 0)::bigint AS unknown_hp
FROM base`,
        values: P.values
    };
}

// Sesli cevap ilk f.limit satırı sayar; il haritası için bütün iller alınır.
function sqlLimit(f) {
    return f.group === 'province' ? PROVINCE_ROWS : f.limit;
}

function buildGroupSql(f) {
    const P = makeParams();
    const cte = baseCte(f, P);
    const where = attrWhere(f, P, true);
    const isTime = f.group === 'month' || f.group === 'year';
    const order = isTime ? 'label ASC' : 'units DESC, label ASC';
    return {
        text: `/* sales:group */ ${cte}
SELECT ${GROUP_EXPR[f.group]} AS label, SUM(qty)::bigint AS units
FROM base
WHERE ${where}
GROUP BY 1
HAVING SUM(qty) > 0
ORDER BY ${order}
LIMIT ${P.p(sqlLimit(f))}`,
        values: P.values
    };
}

// ---------- cevap metni ----------
function describeSubject(f) {
    const parts = [];
    if (f.provinces.length) parts.push(`${f.provinces.map(p => p.raw).join(', ')} ilinde`);
    if (f.region) parts.push(`${f.region} bölgesinde`);
    if (f.brands.length) parts.push(f.brands.map(b => b.raw.toLocaleUpperCase('tr-TR')).join(', '));
    if (f.model) parts.push(`${f.model.raw} modeli`);
    if (f.hpMin != null && f.hpMax != null) parts.push(f.hpMin === f.hpMax ? `${fmtHp(f.hpMin)} beygir` : `${fmtHp(f.hpMin)}–${fmtHp(f.hpMax)} beygir`);
    else if (f.hpMin != null) parts.push(`${fmtHp(f.hpMin)} beygir ve üstü`);
    else if (f.hpMax != null) parts.push(`${fmtHp(f.hpMax)} beygire kadar`);
    if (f.drive) parts.push(f.drive === '4WD' ? 'çift çeker (4WD)' : 'tek çeker (2WD)');
    if (f.category) parts.push(f.category === 'bahce' ? 'bahçe' : 'tarla');
    if (f.cabin) parts.push(f.cabin === 'kabinli' ? 'kabinli' : 'rollbarlı');
    return parts.length ? `${parts.join(' ')} traktör satışı` : 'Toplam traktör satışı';
}
const hasAttrFilter = f => !!(f.brands.length || f.model || f.hpMin != null || f.hpMax != null || f.drive || f.category || f.cabin);
const monthLabel = l => { const m = /^(\d{4})-(\d{2})$/.exec(l); return m ? `${MONTHS_TR[Number(m[2]) - 1]} ${m[1]}` : l; };

function formatAnswer({ f, notes, summary, prev, rows, latest, missing }) {
    const lines = [];
    const subject = describeSubject(f);
    const total = Number(summary.total) || 0;
    const market = Number(summary.market_total) || 0;
    const unknown = Number(summary.unknown_hp) || 0;
    const latestTxt = latest && latest.year ? `${MONTHS_TR[(Number(latest.month) || 12) - 1]} ${latest.year}` : null;
    if (!total) {
        lines.push(`VERİ YOK: ${subject}, ${f.periodLabel}: bu süzgeçlerle kayıtlı satış bulunamadı.`);
        for (const m of missing || []) lines.push(m);
        if (latestTxt) lines.push(`Verideki en son ay ${latestTxt}.`);
        if (unknown) lines.push(`Bu süzgeçlere uyan ama beygir bilgisi olmayan ${fmtInt(unknown)} adet satış var.`);
    } else {
        lines.push(`${subject}, ${f.periodLabel}: ${fmtInt(total)} adet.`);
        if (hasAttrFilter(f) && market > total) lines.push(`Pazar payı: %${fmtPct(100 * total / market)} (aynı dönem${f.provinces.length || f.region ? ' ve bölgede' : 'de'} toplam ${fmtInt(market)} adet).`);
        if (prev && prev.label) {
            const p = Number(prev.total) || 0;
            if (p > 0) {
                const ch = 100 * (total - p) / p;
                const dir = Math.abs(ch) < 0.05 ? 'değişim yok' : (ch > 0 ? `%${fmtPct(ch)} artış` : `%${fmtPct(-ch)} düşüş`);
                lines.push(`Bir önceki yılın aynı dönemi (${prev.label}): ${fmtInt(p)} adet, ${dir}.`);
            } else {
                lines.push(`Bir önceki yılın aynı döneminde (${prev.label}) bu süzgeçlerle satış kaydı yok.`);
            }
        }
        if (rows && rows.length && f.group !== 'none') {
            const isTime = f.group === 'month' || f.group === 'year';
            const items = (isTime ? rows : rows.slice(0, f.limit)).map((r, i) => {
                const u = Number(r.units) || 0;
                const label = f.group === 'month' ? monthLabel(r.label) : r.label;
                return isTime ? `${label}: ${fmtInt(u)}` : `${i + 1}) ${label} ${fmtInt(u)} adet (%${fmtPct(100 * u / total)})`;
            });
            lines.push(`${GROUP_TITLE[f.group]}${isTime ? '' : ` ilk ${items.length}`}: ${items.join(isTime ? ', ' : '; ')}.`);
        }
        if (unknown) lines.push(`Not: Beygir bilgisi eşleşmeyen ${fmtInt(unknown)} adet satış bu hesaba girmedi.`);
    }
    for (const n of notes) lines.push(`Not: ${n}`);
    lines.push('Kaynak: TÜİK tescil verisi.');
    return lines.join('\n');
}

// ---------- ekrandaki görsel ----------
// Sorgu sonucundan konuşmanın yanında gösterilecek küçük görselin tarifi (çizim tarayıcıda yapılır).
// Sıralama -> çubuk grafik, aylar/yıllar -> çizgi grafik, iller -> Türkiye il haritası, istenirse tablo.
// Tek bir toplam (sıralama yok, il yok) kendiliğinden gösterilmez; kişi isterse küçük bir özet kartı olur.
const VISUAL_TITLE = {
    brand: 'Markalar', model: 'Modeller', province: 'İller', region: 'Bölgeler', hp_band: 'Beygir grupları',
    drive_type: 'Çekiş', category: 'Kategori', month: 'Aylar', year: 'Yıllar'
};
const capText = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

const VIEW_KIND = { chart: null, table: 'table', map: 'map' }; // chart -> bar ya da line
function salesVisual(result, template, wantedViews) {
    const name = TEMPLATES[template] ? template : 'auto';
    const d = result && result.data;
    if (name === 'none' || !d || result.empty || result.clarify || !(Number(d.total) > 0)) return null;
    const total = Number(d.total) || 0;
    const isTime = d.group === 'month' || d.group === 'year';
    const all = (Array.isArray(d.rows) ? d.rows : []).map(r => {
        const value = Number(r.units) || 0;
        const label = d.group === 'month' ? monthLabel(String(r.label)) : String(r.label);
        return { label: capText(label, 60), value, share: !isTime && total ? Math.round(1000 * value / total) / 10 : null };
    }).filter(r => r.label && r.value > 0);
    // Yalnız istenen kadar: sıralamada sorulan satır sayısı (il kırılımında en az 10), zamanda bütün dönemler.
    const lim = Math.max(1, Number(d.limit) || 5);
    const focus = isTime ? all : all.slice(0, d.group === 'province' ? Math.max(lim, 10) : lim);
    const subject = capText(d.subject, 140);
    const base = {
        template: name,
        title: capText(TEMPLATES[name].title || subject, 80),
        subject: TEMPLATES[name].title ? subject : '',
        period: capText(d.period, 60),
        total,
        share: d.share_of_market && d.market_total > total ? Math.round(1000 * total / d.market_total) / 10 : null,
        prev: d.prev && d.prev.total > 0 ? { total: Number(d.prev.total), label: capText(d.prev.label, 60) } : null,
        group: d.group,
        group_title: VISUAL_TITLE[d.group] || '',
        unit: 'adet',
        source: 'TÜİK tescil verisi'
    };
    const provinces = (d.provinces || []).map(p => capText(p, 40)).filter(Boolean);
    if (name === 'year_over_year') {
        if (!base.prev) return Object.assign(base, { kind: 'stat', views: ['stat'], items: [] });
        return Object.assign(base, { kind: 'bar', views: ['bar'], group: 'none', group_title: '', items: [
            { label: base.prev.label, value: base.prev.total, share: null },
            { label: base.period, value: total, share: null }
        ] });
    }
    // Haritada ne gösterilir: il kırılımında bütün iller (koyuluk satışa göre); il süzgecinde seçilen iller vurgulanır.
    let map = null;
    if (d.group === 'province' && all.length) map = { ranked: true, items: all };
    else if (provinces.length) map = { ranked: false, items: provinces.map(label => ({ label, value: provinces.length === 1 ? total : null, share: null })) };
    // Bu veride gösterilebilen görünümler (varsayılan sıra).
    const chartKind = isTime ? 'line' : 'bar';
    let avail = [];
    if (focus.length >= 2 || (focus.length && name !== 'auto')) {
        avail = d.group === 'province' ? ['map', chartKind, 'table'] : [chartKind, 'table'];
        if (map && d.group !== 'province') avail.push('map');
    } else if (map) {
        avail = ['map'];
    }
    if (!avail.length) return Object.assign(base, { kind: 'stat', views: ['stat'], items: [] });
    if (name === 'table') avail = ['table'].concat(avail.filter(v => v !== 'table'));
    // İstenen görünümler öne alınır (istenmeyenler yine kaydırılarak açılabilir).
    const asked = (Array.isArray(wantedViews) ? wantedViews : [])
        .map(v => (Object.prototype.hasOwnProperty.call(VIEW_KIND, v) ? (VIEW_KIND[v] || chartKind) : null))
        .filter(v => v && avail.includes(v));
    const views = [...new Set(asked.concat(avail))];
    return Object.assign(base, { kind: views[0], views, items: focus, ranked: d.group === 'province', map });
}

// ---------- çalıştırıcı ----------
// Aynı soru (aynı süzgeç ve dönem) kısa süre içinde yeniden sorulursa veritabanına gidilmez: veri ayda bir yüklenir.
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 300;

function createSalesQuery(pool, options) {
    const ttl = options && Number.isFinite(options.cacheMs) ? options.cacheMs : CACHE_TTL_MS;
    const cache = new Map();

    async function existsCheck(f) {
        const q = async (sql, values) => { try { const r = await pool.query(sql, values); return r.rows.length > 0; } catch (_) { return true; } };
        const checks = [];
        for (const b of f.brands) {
            checks.push(q(`/* sales:exists-brand */ SELECT 1 FROM tuik_veri tv WHERE ${foldSql(BRAND_NORM)} LIKE $1 OR (length(${foldSql(BRAND_NORM)}) >= 4 AND $2 LIKE ${foldSql(BRAND_NORM)} || '%') LIMIT 1`, [b.key + '%', b.key])
                .then(ok => (ok ? null : `"${b.raw}" adlı bir marka veride bulunamadı. Adı farklı söylenmiş olabilir.`)));
        }
        for (const pr of f.provinces) {
            checks.push(q(`/* sales:exists-province */ SELECT 1 FROM tuik_veri tv WHERE ${foldSql('tv.sehir_adi')} LIKE $1 LIMIT 1`, [pr.key + '%'])
                .then(ok => (ok ? null : `"${pr.raw}" adlı bir il veride bulunamadı.`)));
        }
        if (f.model) {
            checks.push(q(`/* sales:exists-model */ SELECT 1 FROM tuik_veri tv LEFT JOIN teknik_veri t ON UPPER(t.tuik_model_adi) = UPPER(tv.tuik_model_adi) WHERE ${foldSql('t.model')} || '|' || ${foldSql('tv.tuik_model_adi')} LIKE $1 LIMIT 1`, ['%' + f.model.key + '%'])
                .then(ok => (ok ? null : `"${f.model.raw}" adlı bir model veride bulunamadı.`)));
        }
        return (await Promise.all(checks)).filter(Boolean);
    }

    // Döner: { ok, text, data } ya da { ok:true, clarify:true, text } ya da hata fırlatır.
    async function compute(n, latest) {
        const f = n.filters;
        const latestTxt = latest && latest.year ? `${MONTHS_TR[(Number(latest.month) || 12) - 1]} ${latest.year}` : null;
        if (f.beyond) {
            return {
                ok: true, empty: true,
                text: `VERİ YOK: ${f.periodLabel} için henüz veri yok.${latestTxt ? ` Verideki en son ay ${latestTxt}.` : ''}\nKaynak: TÜİK tescil verisi.`
            };
        }
        // Toplam, sıralama ve geçen yıl karşılaştırması aynı anda sorulur (sırayla değil).
        const s = buildSummarySql(f);
        const g = f.group !== 'none' ? buildGroupSql(f) : null;
        const ps = f.from && f.from.y === f.to.y ? buildSummarySql(f, 1) : null;
        const [sumRes, groupRes, prevRes] = await Promise.all([
            pool.query(s.text, s.values),
            g ? pool.query(g.text, g.values) : null,
            ps ? pool.query(ps.text, ps.values) : null
        ]);
        const summary = (sumRes && sumRes.rows[0]) || {};
        const total = Number(summary.total) || 0;
        let rows = [];
        let prev = null;
        let missing = [];
        if (total > 0) {
            rows = (groupRes && groupRes.rows) || [];
            if (prevRes) {
                const pr = prevRes.rows[0] || {};
                prev = { total: Number(pr.total) || 0, label: periodLabel({ y: f.from.y - 1, m: f.from.m }, { y: f.to.y - 1, m: f.to.m }) };
            }
        } else {
            missing = await existsCheck(f);
        }
        const text = formatAnswer({ f, notes: n.notes, summary, prev, rows, latest, missing });
        return {
            ok: true, empty: total === 0, text,
            data: {
                total, market_total: Number(summary.market_total) || 0, unknown_hp: Number(summary.unknown_hp) || 0, period: f.periodLabel, rows,
                group: f.group, limit: f.limit, subject: describeSubject(f), provinces: f.provinces.map(p => p.raw), share_of_market: hasAttrFilter(f),
                prev: prev ? { total: prev.total, label: prev.label } : null
            }
        };
    }

    async function run(rawArgs, latest) {
        const n = normalizeSalesArgs(rawArgs, latest);
        if (n.clarify) return { ok: true, clarify: true, text: n.clarify };
        if (!ttl) return compute(n, latest);
        const key = JSON.stringify([n, latest && latest.year, latest && latest.month]);
        const hit = cache.get(key);
        if (hit && Date.now() - hit.at < ttl) return hit.value;
        const value = await compute(n, latest);
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
        cache.set(key, { at: Date.now(), value });
        return value;
    }
    return { run, clearCache: () => cache.clear() };
}

// ---------- serbest metinden yakalama (web sohbeti, WhatsApp, temel sesli mod) ----------
const AMBIGUOUS_NUM = new Set(['bir', 'on', 'alti']);
// Sayı kelimelerini rakama çevirir: "doksan ile yüz on beygir" → "90 ile 110 beygir".
function digitizeNumberWords(text) {
    const tokens = String(text).split(/(\s+)/);
    const out = [];
    let run = [];
    const flush = () => {
        if (!run.length) return;
        const words = run.filter(t => t.trim());
        // Tek başına "bir", "on", "altı" (bir traktör, altı = aşağı) sayı sayılmaz; "altı yüz", "on beş" sayılır.
        const v = words.length === 1 && AMBIGUOUS_NUM.has(lowerFold(words[0])) ? null : parseTurkishNumber(words.join(' '));
        out.push(v == null ? run.join('') : String(v));
        run = [];
    };
    for (const t of tokens) {
        if (!t.trim()) { if (run.length) run.push(t); else out.push(t); continue; }
        if (parseTurkishNumber(t) != null) { run.push(t); continue; }
        const trailing = [];
        while (run.length && !run[run.length - 1].trim()) trailing.unshift(run.pop());
        flush();
        out.push(...trailing, t);
    }
    flush();
    return out.join('');
}

// Sorudan beygir aralığını çıkarır. Döner: { hp_min, hp_max } ya da null (beygir sözü yoksa).
function detectHpFilter(text) {
    const t = digitizeNumberWords(String(text || ''))
        .toLowerCase().replace(/['’`]/g, '').replace(/ı/g, 'i').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ç/g, 'c').replace(/ö/g, 'o').replace(/ğ/g, 'g');
    const N = '(\\d{1,4}(?:[.,]\\d{3})?)';
    const U = '\\s*(?:hp|bg|ps|beygir(?:\\s*gucu)?)';
    const SEP = '\\s*(?:-|–|—|~|/|ile|ila|den|dan|ten|tan|to)\\s*';
    let m = new RegExp(`${N}(?:${U})?${SEP}${N}${U}`).exec(t);
    if (m) return { hp_min: toNumber(m[1]), hp_max: toNumber(m[2]) };
    m = new RegExp(`${N}${U}\\s*(?:ve\\s*)?(?:ustu|uzeri|ustunde|uzerinde|fazla|ustundeki|uzerindeki|ve yukari|yukari)`).exec(t);
    if (m) return { hp_min: toNumber(m[1]), hp_max: null };
    m = new RegExp(`${N}${U}\\s*(?:ve\\s*)?(?:alti|altinda|altindaki|kadar|asagi|ve asagi)`).exec(t);
    if (m) return { hp_min: null, hp_max: toNumber(m[1]) };
    m = new RegExp(`(?:^|\\s)${N}${U}(?:lik|luk|lık|lük)?\\b`).exec(t);
    if (m && /\b(satis|satil|adet|kac|pazar|marka|toplam)/.test(t)) {
        const v = toNumber(m[1]);
        return { hp_min: v, hp_max: v };
    }
    return null;
}

// Serbest metin sorusundan araç argümanları kurar (yalnız beygir süzgeci olan satış sorularında).
// helpers: { detectBrands(text) → ['NEW HOLLAND'], detectCity(text) → 'KONYA' | null }
const NOT_SALES = /fiyat|ciro|gelir|teknik|özellik|ozellik|tork|yakıt|yakit|lastik|ağırlık|agirlik/;
function argsFromQuestion(question, helpers = {}) {
    const q = String(question || '').toLocaleLowerCase('tr-TR');
    // Fiyat, ciro ve teknik özellik soruları satış sorgusu değildir: eski motorda kalır.
    if (NOT_SALES.test(q)) return null;
    const hp = detectHpFilter(question);
    if (!hp) return null;
    return filtersFromQuestion(question, helpers, { hp_min: hp.hp_min, hp_max: hp.hp_max });
}

// Görsel için: model satış sorusunu genel veri aracına sorduğunda da ekranda rakamlar açılsın.
// Beygir süzgeci şart değil; satışla ilgisi görünmeyen sorular (fiyat, teknik, sohbet) için null.
const SALES_WORDS = /sat[ıi]ş|satt|satıl|satil|sattı|pazar|pay[ıi]|adet|tescil|en çok|en cok|lider|sıralam|siralam|kaç traktör|kac traktor|gidişat|gidisat|trend|harita|grafik|tablo/;
function visualArgsFromQuestion(question, helpers = {}) {
    const q = String(question || '').toLocaleLowerCase('tr-TR');
    if (!q.trim() || NOT_SALES.test(q) || !SALES_WORDS.test(q)) return null;
    const hp = detectHpFilter(question);
    const args = filtersFromQuestion(question, helpers, hp ? { hp_min: hp.hp_min, hp_max: hp.hp_max } : {});
    if (!args.group_by) {
        if (/\bmarka/.test(q)) args.group_by = 'brand';
        else if (/bölge|bolge/.test(q) && !args.region) args.group_by = 'region';
        else if (/beygir grup|beygir aralı|segment/.test(q)) args.group_by = 'hp_band';
        else if (/çekiş|cekis/.test(q) && !args.drive_type) args.group_by = 'drive_type';
        else if (/harita/.test(q) && !args.provinces) args.group_by = 'province';
    }
    return args;
}

// Soruda istenen görünümler, söylendiği sırayla: "tablo ve grafik, haritada da göster" -> table, chart, map.
function viewsFromQuestion(question) {
    const q = String(question || '').toLocaleLowerCase('tr-TR');
    const hits = [['table', /tablo/], ['chart', /grafik|çubuk|cubuk|çizgi|cizgi/], ['map', /harita/]]
        .map(([v, re]) => ({ v, at: q.search(re) })).filter(x => x.at >= 0).sort((a, b) => a.at - b.at);
    return hits.map(x => x.v);
}

function filtersFromQuestion(question, helpers, base) {
    const q = String(question || '').toLocaleLowerCase('tr-TR');
    const args = Object.assign({}, base);
    const years = (q.match(/\b(19\d{2}|20\d{2})\b/g) || []).map(Number);
    if (years.length) { args.year = years[0]; if (years.length > 1 && years[1] !== years[0]) args.year_to = years[1]; }
    const mi = MONTHS_TR.findIndex(m => q.includes(m.toLocaleLowerCase('tr-TR')));
    if (mi >= 0) args.month = mi + 1;
    if (/geçen ay|son ay/.test(q)) args.period = 'latest_month';
    else if (/son 12 ay|son on iki ay/.test(q)) args.period = 'last_12_months';
    else if (/tüm yıllar|bütün yıllar|tüm zamanlar|toplamda/.test(q) && !years.length) args.period = 'all';
    try { const b = helpers.detectBrands ? helpers.detectBrands(question) : []; if (b && b.length) args.brands = b; } catch (_) { /* yok say */ }
    try { const c = helpers.detectCity ? helpers.detectCity(question) : null; if (c) args.provinces = [c]; } catch (_) { /* yok say */ }
    const region = REGIONS.find(r => q.includes(r.toLocaleLowerCase('tr-TR')));
    if (region && !args.provinces) args.region = region;
    if (/4wd|4x4|çift çeker|cift ceker/.test(q)) args.drive_type = '4WD';
    else if (/2wd|4x2|tek çeker|tek ceker/.test(q)) args.drive_type = '2WD';
    if (/bahçe|bahce/.test(q)) args.category = 'bahce';
    if (/kabinli/.test(q)) args.cabin = 'kabinli';
    if (/\bmodel/.test(q)) args.group_by = 'model';
    else if (/\b(il|iller|şehir|şehirler|illere)\b/.test(q) && !args.provinces) args.group_by = 'province';
    else if (/\baylara|aylık|ay ay\b/.test(q)) args.group_by = 'month';
    else if (/\byıllara|yıllık|yıl yıl\b/.test(q)) args.group_by = 'year';
    const top = q.match(/\b(?:ilk|en çok satan)\s*(\d{1,2})\b/);
    if (top) args.limit = Number(top[1]);
    return args;
}

// Canlı görüşme ayarına aracı ekler (query_app_data'nın yanına).
function addToLiveSetup(setup, tool = SALES_TOOL) {
    const decl = { name: tool.name, description: tool.description, parameters: tool.parameters };
    const holder = (setup.tools || []).find(t => Array.isArray(t.functionDeclarations));
    if (holder) { if (!holder.functionDeclarations.some(d => d.name === tool.name)) holder.functionDeclarations.unshift(decl); }
    else { setup.tools = [{ functionDeclarations: [decl] }].concat(setup.tools || []); }
    return setup;
}

module.exports = {
    SALES_TOOL, REGIONS, MONTHS_TR, HP_PLAUSIBLE_MAX, TEMPLATES, TEMPLATE_NAMES, applyTemplate, salesVisual, sqlLimit,
    createSalesQuery, normalizeSalesArgs, normalizeHp, resolvePeriod, parseTurkishNumber, toNumber, oneDigitDeletions,
    buildSummarySql, buildGroupSql, formatAnswer, foldKey, detectHpFilter, digitizeNumberWords, argsFromQuestion, visualArgsFromQuestion, viewsFromQuestion, addToLiveSetup
};
