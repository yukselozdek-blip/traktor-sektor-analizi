'use strict';
// Türkçe okunuş düzeltici: cevap metni sese (MiniMax, OpenAI, Gemini veya tarayıcı sesi) gitmeden önce
// sayıları, aralıkları, birimleri, tarihleri ve model kodlarını Türkçe okunacak biçimde yazıya döker.
// Örnek: "960-1000 HP arası" -> "dokuz yüz altmış ile bin beygir gücü arası".
// Marka ve model adları için yönetim panelinden düzenlenen okunuş sözlüğü (ai_pronunciations) en önce uygulanır.
// Bağımlılıksızdır; ekranda görünen cevap değişmez, yalnızca sesli okunan metin değişir.

const ONES = ['', 'bir', 'iki', 'üç', 'dört', 'beş', 'altı', 'yedi', 'sekiz', 'dokuz'];
const TENS = ['', 'on', 'yirmi', 'otuz', 'kırk', 'elli', 'altmış', 'yetmiş', 'seksen', 'doksan'];
const SCALES = ['', 'bin', 'milyon', 'milyar', 'trilyon', 'katrilyon'];
const MONTHS = ['', 'ocak', 'şubat', 'mart', 'nisan', 'mayıs', 'haziran', 'temmuz', 'ağustos', 'eylül', 'ekim', 'kasım', 'aralık'];
const ORDINAL_SUFFIX = {
    bir: 'birinci', iki: 'ikinci', 'üç': 'üçüncü', 'dört': 'dördüncü', 'beş': 'beşinci', 'altı': 'altıncı',
    yedi: 'yedinci', sekiz: 'sekizinci', dokuz: 'dokuzuncu', on: 'onuncu', yirmi: 'yirminci', otuz: 'otuzuncu',
    'kırk': 'kırkıncı', elli: 'ellinci', 'altmış': 'altmışıncı', 'yetmiş': 'yetmişinci', seksen: 'sekseninci',
    doksan: 'doksanıncı', 'yüz': 'yüzüncü', bin: 'bininci', milyon: 'milyonuncu', milyar: 'milyarıncı',
    trilyon: 'trilyonuncu', 'sıfır': 'sıfırıncı'
};
// Model kodlarındaki harflerin Türkçe adları (TD5 -> "te de beş").
const LETTERS = {
    A: 'a', B: 'be', C: 'ce', 'Ç': 'çe', D: 'de', E: 'e', F: 'fe', G: 'ge', 'Ğ': 'yumuşak ge', H: 'he', I: 'ı', 'İ': 'i',
    J: 'je', K: 'ka', L: 'le', M: 'me', N: 'ne', O: 'o', 'Ö': 'ö', P: 'pe', Q: 'kü', R: 're', S: 'se', 'Ş': 'şe', T: 'te',
    U: 'u', 'Ü': 'ü', V: 've', W: 'çift ve', X: 'iks', Y: 'ye', Z: 'ze'
};
// Sayıdan sonra gelen birimler (büyük/küçük harf duyarlı olanlar ayrı).
const UNITS = [
    [/^(hp|bg)$/i, 'beygir gücü'],
    [/^kw$/i, 'kilovat'],
    [/^(km\/sa|km\/h|kmh)$/i, 'kilometre saat'],
    [/^km$/i, 'kilometre'],
    [/^kg$/i, 'kilogram'],
    [/^(lt|l)$/, 'litre'],
    [/^(cc|cm3|cm³)$/i, 'santimetreküp'],
    [/^(rpm|d\/d|dev\/dk)$/i, 'devir'],
    [/^nm$/i, 'Newton metre'],
    [/^mm$/i, 'milimetre'],
    [/^(da|dekar)$/i, 'dekar'],
    [/^(ha)$/i, 'hektar'],
    [/^(tl|try)$/i, 'lira'],
    [/^(usd)$/i, 'dolar'],
    [/^(eur)$/i, 'avro'],
    [/^(mn|mio)$/i, 'milyon'],
    [/^(mlr|mr)$/i, 'milyar'],
    [/^K$/, 'bin']
];
const UNIT_TOKEN = '(?:km\\/sa|km\\/h|kmh|dev\\/dk|d\\/d|cm3|cm³|hp|HP|Hp|BG|bg|kW|KW|kw|km|KM|kg|KG|lt|LT|L|cc|CC|rpm|RPM|Nm|NM|mm|da|ha|TL|tl|TRY|USD|EUR|mn|Mn|mio|mlr|Mlr|K)';
const L = 'A-Za-zÇĞİÖŞÜçğıöşüÂâÎîÛû';
const NOT_WORD_BEFORE = `(?<![${L}0-9])`;
const NOT_WORD_AFTER = `(?![${L}0-9])`;

function threeDigits(n) {
    const h = Math.floor(n / 100);
    const t = Math.floor((n % 100) / 10);
    const o = n % 10;
    const out = [];
    if (h) out.push(h === 1 ? 'yüz' : `${ONES[h]} yüz`);
    if (t) out.push(TENS[t]);
    if (o) out.push(ONES[o]);
    return out.join(' ');
}

// Tam sayı (rakam dizisi) -> Türkçe okunuş. "1000" -> "bin", "1001" -> "bin bir", "2025" -> "iki bin yirmi beş".
function integerToTurkish(digits) {
    let s = String(digits).replace(/^0+(?=\d)/, '');
    if (!/^\d+$/.test(s)) return String(digits);
    if (/^0+$/.test(s)) return 'sıfır';
    if (s.length > 18) return s.split('').map(d => (d === '0' ? 'sıfır' : ONES[Number(d)])).join(' ');
    const groups = [];
    while (s.length) { groups.unshift(Number(s.slice(-3))); s = s.slice(0, -3); }
    const words = [];
    groups.forEach((g, i) => {
        const scale = SCALES[groups.length - 1 - i];
        if (!g) return;
        if (scale === 'bin' && g === 1) { words.push('bin'); return; }
        words.push(threeDigits(g) + (scale ? ` ${scale}` : ''));
    });
    return words.join(' ');
}

// Ondalık kısım: baştaki sıfırlar tek tek okunur ("0,05" -> "sıfır virgül sıfır beş").
function fractionToTurkish(digits) {
    const lead = (String(digits).match(/^0+/) || [''])[0];
    const rest = String(digits).slice(lead.length);
    const zeros = lead.split('').map(() => 'sıfır');
    return zeros.concat(rest ? [integerToTurkish(rest)] : []).join(' ');
}

function decimalToTurkish(intPart, fracPart) {
    const i = integerToTurkish(intPart);
    return fracPart ? `${i} virgül ${fractionToTurkish(fracPart)}` : i;
}

function ordinalToTurkish(digits) {
    const words = integerToTurkish(digits).split(' ');
    const last = words.pop();
    return words.concat([ORDINAL_SUFFIX[last] || `${last}inci`]).join(' ');
}

// Sayı biçimini çözer: "1.250.000" (Türkçe binlik), "1,250,000" (İngilizce binlik), "12,5" / "12.5" (ondalık).
function numberTokenToTurkish(tok) {
    const t = String(tok);
    if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) {
        const [int, frac] = t.split(',');
        return decimalToTurkish(int.replace(/\./g, ''), frac);
    }
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) {
        const [int, frac] = t.split('.');
        return decimalToTurkish(int.replace(/,/g, ''), frac);
    }
    if (/^\d+,\d+$/.test(t)) { const [a, b] = t.split(','); return decimalToTurkish(a, b); }
    if (/^\d+\.\d+$/.test(t)) { const [a, b] = t.split('.'); return decimalToTurkish(a, b); }
    if (/^\d+$/.test(t)) return integerToTurkish(t);
    return t;
}
const NUM = '\\d{1,3}(?:\\.\\d{3})+(?:,\\d+)?|\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:[.,]\\d+)?';

const escapeRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Türkçe büyük/küçük harf eşleşmesi (İ/i, I/ı) için her harf bir karakter sınıfına çevrilir.
function turkishCaseInsensitive(term) {
    return Array.from(String(term)).map(ch => {
        const set = new Set([ch, ch.toLocaleLowerCase('tr'), ch.toLocaleUpperCase('tr'), ch.toLowerCase(), ch.toUpperCase()]
            .filter(c => Array.from(c).length === 1));
        if (set.size === 1) return /\s/.test(ch) ? '\\s+' : escapeRe(ch);
        return '[' + Array.from(set).map(c => c.replace(/[\]\\^-]/g, '\\$&')).join('') + ']';
    }).join('');
}

// Sözlük: [{ term, say }]. Uzun terimler önce; tek geçişte uygulanır (değiştirilen metin yeniden değiştirilmez).
function compileLexicon(entries) {
    const list = (Array.isArray(entries) ? entries : [])
        .map(e => ({ term: String((e && e.term) || '').trim(), say: String((e && e.say) || '').trim() }))
        .filter(e => e.term && e.say)
        .sort((a, b) => b.term.length - a.term.length);
    if (!list.length) return null;
    const patterns = list.map(e => turkishCaseInsensitive(e.term));
    const re = new RegExp(`${NOT_WORD_BEFORE}(?:${patterns.map(p => `(${p})`).join('|')})${NOT_WORD_AFTER}`, 'gu');
    return { re, list };
}
function applyLexicon(text, compiled) {
    if (!compiled) return text;
    return text.replace(compiled.re, (...m) => {
        const groups = m.slice(1, 1 + compiled.list.length);
        const idx = groups.findIndex(g => g !== undefined);
        return idx >= 0 ? compiled.list[idx].say : m[0];
    });
}

function unitWord(u) {
    for (const [re, word] of UNITS) if (re.test(u)) return word;
    return u;
}

const spellLetters = s => Array.from(s).map(c => LETTERS[c] || LETTERS[c.toLocaleUpperCase('tr')] || c).join(' ');

// Model kodları: harf + rakam ("TD5.110", "T6.180", "MF240", "5050E"). Harfler Türkçe adlarıyla, sayılar Türkçe.
const MODEL_CODE_SRC = `${NOT_WORD_BEFORE}([A-ZÇĞİÖŞÜ]{1,4})([-\\s]?)(\\d+(?:[./]\\d+)*)([A-ZÇĞİÖŞÜ]{0,3})${NOT_WORD_AFTER}`;
const NUM_SUFFIX_SRC = `${NOT_WORD_BEFORE}(\\d{1,5})([A-ZÇĞİÖŞÜ]{1,3})${NOT_WORD_AFTER}`;
function spellModelCodes(input) {
    let t = input;
    t = t.replace(new RegExp(MODEL_CODE_SRC, 'gu'), (m, pre, sep, num, post) => {
        // Birim kısaltması, boşlukla ayrılmış uzun büyük harfli sözcük ("TÜİK 2025") ya da tek harf + sade sayı ("A 2025"): dokunma.
        if (UNITS.some(([re]) => re.test(pre))) return m;
        if (/\s/.test(sep) && (pre.length > 3 || (pre.length === 1 && !/[./]/.test(num) && !post))) return m;
        const nums = num.split(/[./]/).map(integerToTurkish).join(' ');
        return `${spellLetters(pre)} ${nums}${post ? ' ' + spellLetters(post) : ''}`;
    });
    t = t.replace(new RegExp(NUM_SUFFIX_SRC, 'gu'), (m, num, post) =>
        (UNITS.some(([re]) => re.test(post)) ? m : `${integerToTurkish(num)} ${spellLetters(post)}`));
    return t;
}

// Ana işlev. lang 'tr' değilse metin olduğu gibi (yalnızca sözlük uygulanmadan) döner.
function normalizeTurkishSpeech(input, options) {
    const opts = options || {};
    let t = String(input == null ? '' : input);
    if ((opts.lang || 'tr') !== 'tr') return t;
    const compiled = opts.compiled || compileLexicon(opts.lexicon);

    // 1) Okunuş sözlüğü (marka, model, kısaltma).
    t = applyLexicon(t, compiled);

    // 2) Tarih ve saat.
    t = t.replace(new RegExp(`${NOT_WORD_BEFORE}(\\d{1,2})[./](\\d{1,2})[./](\\d{4})${NOT_WORD_AFTER}`, 'g'), (m, d, mo, y) => {
        const month = MONTHS[Number(mo)];
        if (!month || Number(d) < 1 || Number(d) > 31) return m;
        return `${integerToTurkish(d)} ${month} ${integerToTurkish(y)}`;
    });
    t = t.replace(new RegExp(`${NOT_WORD_BEFORE}([01]?\\d|2[0-3]):([0-5]\\d)${NOT_WORD_AFTER}`, 'g'), (m, h, mi) =>
        `${integerToTurkish(h)}${Number(mi) ? ' ' + integerToTurkish(mi) : ''}`);

    // 3) Para birimi simgeleri sayının önündeyse sona alınır: "$1.200" -> "1.200 dolar".
    t = t.replace(new RegExp(`([$€₺£])\\s?(${NUM})`, 'g'), (m, sym, n) => `${n} ${{ $: 'dolar', '€': 'avro', '₺': 'lira', '£': 'sterlin' }[sym]}`);
    t = t.replace(new RegExp(`(${NUM})\\s?([$€₺£])`, 'g'), (m, n, sym) => `${n} ${{ $: 'dolar', '€': 'avro', '₺': 'lira', '£': 'sterlin' }[sym]}`);

    // 4) Yüzde: "%12,5", "12,5%" ve aralıklar "%10-15".
    t = t.replace(new RegExp(`%\\s?(${NUM})(?:\\s*[-–—]\\s*%?\\s?(${NUM}))?`, 'g'), (m, a, b) =>
        `yüzde ${numberTokenToTurkish(a)}${b ? ' ile ' + numberTokenToTurkish(b) : ''}`);
    t = t.replace(new RegExp(`(${NUM})\\s?%`, 'g'), (m, a) => `yüzde ${numberTokenToTurkish(a)}`);

    // 5) Model kodları: harf + rakam ("TD5.110", "T6.180", "MF240", "5050E"). Harfler Türkçe adlarıyla, sayılar Türkçe.
    t = spellModelCodes(t);

    // 6) Aralıklar: "960-1000" -> "960 ile 1000" (sayılar 9. adımda okunur). İlk sayının birimi tekrar okunmaz.
    t = t.replace(new RegExp(`${NOT_WORD_BEFORE}(${NUM})\\s?${UNIT_TOKEN}?\\s*[-–—]\\s*(${NUM})(?![0-9])`, 'g'), (m, a, b) => `${a} ile ${b}`);

    // 7) Sayı + birim: "120 HP", "75kW", "1,2 mn".
    t = t.replace(new RegExp(`(\\d)\\s?(${UNIT_TOKEN})(?=$|[^${L}0-9])`, 'gu'), (m, prev, u) => `${prev} ${unitWord(u)}`);

    // 8) Artı işareti iki sayı arasında: vites düzeni "12+12" -> "on iki artı on iki".
    t = t.replace(new RegExp(`(${NUM})\\s?\\+\\s?(${NUM})`, 'g'), (m, a, b) => `${numberTokenToTurkish(a)} artı ${numberTokenToTurkish(b)}`);

    // 9) Sıra sayıları: "1. sırada" -> "birinci sırada". Kesme işaretli ekler: "2025'te" -> "iki bin yirmi beşte".
    t = t.replace(new RegExp(`${NOT_WORD_BEFORE}(\\d+)\\.(?=\\s+[a-zçğıöşü])`, 'g'), (m, n) => ordinalToTurkish(n));
    t = t.replace(new RegExp(`${NOT_WORD_BEFORE}(${NUM})(?![0-9])`, 'g'), m => numberTokenToTurkish(m));
    t = t.replace(new RegExp(`([${L}])['’]([a-zçğıöşü]+)`, 'g'), '$1$2');

    // 10) Kalan işaretler.
    t = t.replace(/\s&\s/g, ' ve ').replace(/[~≈]\s?/g, 'yaklaşık ').replace(/[<>]/g, ' ');
    return t.replace(/[ \t]+/g, ' ').replace(/ +([,.;:!?])/g, '$1').trim();
}

// Canlı görüşme için okunuş ipuçları: metinde geçen sözlük terimleri ve model kodlarının Türkçe okunuşu.
// Metin değiştirilmez (veri sorgusu asıl adlarla çalışsın); model söylerken ipuçlarını kullanır.
// Dönen dizi: [[yazılış, okunuş], ...] (tekrarsız, en çok max kadar).
function speechHints(input, options) {
    const opts = options || {};
    const max = opts.max || 30;
    const text = String(input == null ? '' : input);
    if ((opts.lang || 'tr') !== 'tr' || !text) return [];
    const compiled = opts.compiled || compileLexicon(opts.lexicon);
    const out = new Map();
    const add = (written, say) => {
        const w = written.trim();
        if (!w || !say || w === say || out.has(w.toLocaleUpperCase('tr')) || out.size >= max) return;
        out.set(w.toLocaleUpperCase('tr'), [w, say]);
    };
    if (compiled) {
        for (const m of text.matchAll(compiled.re)) {
            const idx = m.slice(1, 1 + compiled.list.length).findIndex(g => g !== undefined);
            if (idx >= 0) add(m[0], compiled.list[idx].say);
        }
    }
    const rest = compiled ? applyLexicon(text, compiled) : text;
    for (const re of [MODEL_CODE_SRC, NUM_SUFFIX_SRC]) {
        for (const m of rest.matchAll(new RegExp(re, 'gu'))) add(m[0], spellModelCodes(m[0]));
    }
    return Array.from(out.values());
}

// ---------- canlı görüşme metni ----------
// Canlı (doğal sesli) model, okuduğu metindeki İngilizce yazımı İngilizce aksanla söylüyor; talimat tek başına yetmiyor.
// Bu yüzden modelin gördüğü her metinde (talimat, araç açıklaması, araç sonucu) marka adları sözlükteki Türkçe
// okunuşla, model kodlarının harfleri Türkçe harf adlarıyla yazılır: "MASSEY FERGUSON" -> "Masey Ferguson",
// "TD5.110" -> "te de 5 110" (rakamlar rakam kalır; model "beş yüz on" diye doğal okur).
// Model araç çağırırken bu yazımları kullanır; fromLive* işlevleri onları veritabanındaki asıl adlara geri çevirir.
const LETTER_BY_NAME = new Map(Object.entries(LETTERS).filter(([k]) => k !== 'Ğ').map(([k, v]) => [v, k]));
const COMMON_WORDS = new Set(['a', 'e', 'ı', 'i', 'o', 'ö', 'u', 'ü', 'de', 've']);
const IDENT_RE = /[A-Za-z0-9]*_[A-Za-z0-9_]*/g;
const liveKey = s => String(s || '').toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, '');

function spellCodesForLive(input, aliases) {
    const record = (orig, spelled) => {
        if (aliases && aliases.size < 500) aliases.set(liveKey(spelled), orig);
        return spelled;
    };
    let t = input.replace(new RegExp(MODEL_CODE_SRC, 'gu'), (m, pre, sep, num, post) => {
        if (UNITS.some(([re]) => re.test(pre))) return m;
        if (/\s/.test(sep) && (pre.length > 3 || (pre.length === 1 && !/[./]/.test(num) && !post))) return m;
        return record(m, `${spellLetters(pre)} ${num.split(/[./]/).join(' ')}${post ? ' ' + spellLetters(post) : ''}`);
    });
    t = t.replace(new RegExp(NUM_SUFFIX_SRC, 'gu'), (m, num, post) =>
        (UNITS.some(([re]) => re.test(post)) ? m : record(m, `${num} ${spellLetters(post)}`)));
    return t;
}

// Modelin göreceği metin. options.compiled: derlenmiş sözlük; options.aliases: Map (yazılış -> asıl kod) doldurulur.
function toLiveText(input, options) {
    const opts = options || {};
    const text = String(input == null ? '' : input);
    if ((opts.lang || 'tr') !== 'tr' || !text) return text;
    const keep = [];
    // query_sales, hp_min gibi tanımlayıcılar olduğu gibi kalsın.
    let t = text.replace(IDENT_RE, m => (m.includes('_') ? `\u0001${keep.push(m) - 1}\u0002` : m));
    t = applyLexicon(t, opts.compiled || null);
    t = spellCodesForLive(t, opts.aliases);
    return t.replace(/\u0001(\d+)\u0002/g, (m, i) => keep[Number(i)]);
}

// Araç açıklamalarındaki ve parametre açıklamalarındaki metin de aynı biçime getirilir (adlar ve enum değerleri değişmez).
function toLiveDeclaration(decl, options) {
    const walk = node => {
        if (Array.isArray(node)) return node.map(walk);
        if (!node || typeof node !== 'object') return node;
        const out = {};
        for (const [k, v] of Object.entries(node)) {
            out[k] = k === 'description' && typeof v === 'string' ? toLiveText(v, options) : (k === 'enum' || k === 'name' ? v : walk(v));
        }
        return out;
    };
    return walk(decl);
}

// Tek bir marka adı: sözlükteki okunuşla ya da asıl yazımla aynıysa asıl yazımı döner
// ("Masey Ferguson" ve "Massey Ferguson" -> "MASSEY FERGUSON").
function fromLiveName(value, compiled) {
    const v = String(value == null ? '' : value).trim();
    if (!v || !compiled) return v;
    const k = liveKey(v);
    const hit = compiled.list.find(e => liveKey(e.say) === k || liveKey(e.term) === k);
    return hit ? hit.term : v;
}

// Model adı: önce bu görüşmede gönderilen yazılışlar, sonra harf adları ("te de 5 110" -> "TD 5 110").
function fromLiveModel(value, aliases) {
    const v = String(value == null ? '' : value).trim();
    if (!v) return v;
    if (aliases && aliases.has(liveKey(v))) return aliases.get(liveKey(v));
    const words = v.toLocaleLowerCase('tr').replace(/çift\s+ve/g, 'w').split(/[\s.\-/]+/).filter(Boolean);
    let letters = 0;
    let digits = 0;
    let plain = 0; // "ve", "de" gibi gündelik sözcük olmayan harf adı sayısı
    const out = [];
    for (const w of words) {
        if (/^\d+$/.test(w)) { digits++; out.push(w); continue; }
        const L1 = w === 'w' ? 'W' : LETTER_BY_NAME.get(w);
        if (!L1) return v;
        letters++;
        if (!COMMON_WORDS.has(w)) plain++;
        out.push(L1);
    }
    if (!letters || !digits || !plain) return v;
    return out.reduce((acc, x) => (acc && /\d$/.test(acc) && /^\d/.test(x) ? `${acc} ${x}` : acc + x), '');
}

// Serbest metin (veri sorusu): bu görüşmede gönderilen kod yazılışları ve büyük harfle başlayan marka okunuşları
// asıl adlara çevrilir. "fiyat" gibi gündelik sözcükler çevrilmez.
function fromLiveText(input, options) {
    const opts = options || {};
    let t = String(input == null ? '' : input);
    if (!t) return t;
    const aliases = opts.aliases;
    if (aliases && aliases.size) {
        for (const [, orig] of Array.from(aliases.entries()).sort((a, b) => b[0].length - a[0].length)) {
            const spelled = spellCodesForLive(orig, null);
            if (spelled === orig) continue;
            const re = new RegExp(`${NOT_WORD_BEFORE}${spelled.split(/\s+/).map(escapeRe).join('\\s+')}${NOT_WORD_AFTER}`, 'giu');
            t = t.replace(re, orig);
        }
    }
    const compiled = opts.compiled;
    if (compiled) {
        const entries = compiled.list
            .filter(e => /^\p{Lu}/u.test(e.say) && !['fiyat', 'klas'].includes(e.say.toLocaleLowerCase('tr')) && liveKey(e.say) !== liveKey(e.term))
            .sort((a, b) => b.say.length - a.say.length);
        for (const e of entries) {
            const re = new RegExp(`${NOT_WORD_BEFORE}${e.say.split(/\s+/).map(escapeRe).join('\\s+')}${NOT_WORD_AFTER}`, 'gu');
            t = t.replace(re, e.term);
        }
    }
    return t;
}

module.exports = { normalizeTurkishSpeech, speechHints, spellModelCodes, compileLexicon, integerToTurkish, numberTokenToTurkish, ordinalToTurkish, toLiveText, toLiveDeclaration, fromLiveName, fromLiveModel, fromLiveText };
