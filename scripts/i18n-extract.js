// Arayüzdeki Türkçe metin parçalarını (HTML ve JS şablonları) çıkarır ve sözlükte karşılığı olmayanları listeler.
// Kullanım:
//   node scripts/i18n-extract.js            -> i18n/en.json ve i18n/zh.json içinde olmayan metinleri yazdırır
//   node scripts/i18n-extract.js --all      -> çıkarılan tüm metinleri JSON olarak yazdırır
// Yeni metinleri i18n/<dil>.json dosyalarına ekleyip `node scripts/i18n-build.js` çalıştırın.
// ${...} ifadeleri {0}, {1} ... yer tutucularına dönüşür; çeviride yer tutucuların sırası değişebilir.
'use strict';
const fs = require('fs');
const path = require('path');
const PUBLIC = path.join(__dirname, '..', 'public');
const DEFAULT_FILES = ['index.html', 'app_v3.js', 'api_v3.js', 'brand_experience.js', 'report_registry.js', 'landing.html', 'landing.js',
    'login.html', 'login.js', 'signup.html', 'signup.js', 'reset-password.html', 'reset-password.js', 'kurum.html', 'kurum.js', 'a11y.js'];
const ARGS = process.argv.slice(2);
const files = (ARGS.filter(a => !a.startsWith('--')).length ? ARGS.filter(a => !a.startsWith('--')) : DEFAULT_FILES.map(f => path.join(PUBLIC, f)));
const out = new Map(); // key -> {count, files:Set}

function add(s, file) {
  // split on HTML tags
  for (let frag of s.split(/<[^>]*>/)) {
    for (let part of frag.split(/\n/)) {
      let t = decode(part).replace(/\s+/g, ' ').trim();
      if (!keep(t)) continue;
      const e = out.get(t) || { count: 0, files: new Set() };
      e.count++; e.files.add(file); out.set(t, e);
    }
  }
  // attributes inside tags
  for (const m of s.matchAll(/\b(title|placeholder|aria-label|alt|data-tooltip|label)="([^"$<>]*)"/g)) {
    const t = decode(m[2]).replace(/\s+/g, ' ').trim();
    if (!keep(t)) continue;
    const e = out.get(t) || { count: 0, files: new Set() };
    e.count++; e.files.add(file); out.set(t, e);
  }
}
function addTemplates(s, file) {
  for (let seg of s.split(/<[^>]*>/)) {
    if (!seg.includes('{{EXPR}}')) continue;
    for (let line of seg.split(/\n/)) {
      if (!line.includes('{{EXPR}}')) continue;
      let t = decode(line).replace(/\s+/g, ' ').trim();
      let k = 0; t = t.replace(/\{\{EXPR\}\}/g, () => '{' + (k++) + '}');
      if (k > 6) continue;
      // strip leading/trailing placeholders-only? keep as-is but require real words
      const stat = t.replace(/\{\d\}/g, ' ').replace(/\s+/g, ' ').trim();
      if (stat.length < 3 || !keep(stat)) continue;
      if (/^\{\d\}$/.test(t)) continue;
      const e = out.get(t) || { count: 0, files: new Set() };
      e.count++; e.files.add(file); out.set(t, e);
    }
  }
}
function decode(s) { return s.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\\n/g, ' ').replace(/\\'/g, "'").replace(/\\"/g, '"'); }
const TR = /[çğıöşüÇĞİÖŞÜ]/;
const WORDS = /\b(ve|ile|için|bir|bu|yok|veri|marka|satış|toplam|yıl|ay|pazar|model|il|bölge|adet|seçin|yükleniyor|hata|kayıt|giriş|şifre|kullanıcı|analiz|rapor|payı|lider|segment|değişim|son|ilk|tüm|hiç|daha|en|göre|olarak|var|değil|oldu|olan|lütfen|dönem|haftalık|aylık|yıllık|karşılaştır)\b/i;
function keep(t) {
  if (t.length < 2 || t.length > 600) return false;
  if (!/[A-Za-zçğıöşüÇĞİÖŞÜ]{2}/.test(t)) return false;
  if (/^[\w-]+$/.test(t) && !TR.test(t) && !/^[A-ZÇĞİÖŞÜ][a-zçğıöşü]+$/.test(t)) return false; // identifiers/classes
  if (/^[#.]?[a-z][\w-]*(\s+[#.]?[a-z][\w-]*)*$/.test(t) && !TR.test(t) && !WORDS.test(t)) return false; // class lists
  if (/^(https?:|\/|\.\/|data:|#[0-9a-f]{3})/i.test(t)) return false;
  if (/^[a-z-]+\s*:\s*[^;]+;?(\s*[a-z-]+\s*:\s*[^;]+;?)*$/i.test(t) && !TR.test(t)) return false; // css
  if (/\b(SELECT|FROM|WHERE|JOIN)\b/.test(t)) return false;
  if (/[=;]|\{(?!\d\})|(?<!\{\d)\}|=>|\(\)|\bfunction\b|\breturn\b|\bconst\b/.test(t)) return false;
  if (/^(rgba?|hsla?|var)\(/.test(t)) return false;
  if (/^[a-z]+[A-Z]\w*$/.test(t)) return false; // camelCase
  if (!(TR.test(t) || WORDS.test(t) || /\s/.test(t) || /^[A-ZÇĞİÖŞÜ]/.test(t))) return false;
  return true;
}

function tokenizeJS(src, file) {
  let i = 0, n = src.length, lastSig = '';
  const strings = [];
  function readTemplate() { // at backtick
    i++; let buf = '';
    while (i < n) {
      const c = src[i];
      if (c === '\\') { buf += src.substr(i, 2); i += 2; continue; }
      if (c === '`') { i++; break; }
      if (c === '$' && src[i + 1] === '{') {
        buf += '{{EXPR}}'; i += 2; let depth = 1;
        while (i < n && depth) {
          const d = src[i];
          if (d === '`') { readTemplate(); continue; }
          if (d === '"' || d === "'") { readStr(d); continue; }
          if (d === '{') depth++; else if (d === '}') depth--;
          i++;
        }
        continue;
      }
      buf += c; i++;
    }
    strings.push(buf);
  }
  function readStr(q) {
    i++; let buf = '';
    while (i < n && src[i] !== q) { if (src[i] === '\\') { buf += src.substr(i, 2); i += 2; continue; } if (src[i] === '\n') break; buf += src[i++]; }
    i++; strings.push(buf);
  }
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2); i = i < 0 ? n : i + 2; continue; }
    if (c === '"' || c === "'") { readStr(c); lastSig = 'str'; continue; }
    if (c === '`') { readTemplate(); lastSig = 'str'; continue; }
    if (c === '/') {
      const prevWord = src.slice(Math.max(0, i - 12), i).match(/(\w+)\s*$/);
      if (/[(,=:[!&|?{};+\-*%<>~^]$/.test(lastSig) || lastSig === '' || (prevWord && /^(return|typeof|case|in|of)$/.test(prevWord[1]))) {
        i++; let inClass = false;
        while (i < n) { const d = src[i]; if (d === '\\') { i += 2; continue; } if (d === '[') inClass = true; else if (d === ']') inClass = false; else if (d === '/' && !inClass) break; else if (d === '\n') break; i++; }
        i++; while (/[a-z]/.test(src[i])) i++; lastSig = 're'; continue;
      }
    }
    if (!/\s/.test(c)) lastSig = /\w/.test(c) ? 'w' : c;
    i++;
  }
  for (const s of strings) {
    for (const piece of s.split('{{EXPR}}')) add(piece, file);
    if (s.includes('{{EXPR}}')) addTemplates(s, file);
  }
}

for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const base = f.split('/').pop();
  if (f.endsWith('.html')) {
    add(src.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<!--[\s\S]*?-->/g, ''), base);
    const t = src.match(/<title>([^<]*)<\/title>/); if (t) add(t[1], base);
    for (const m of src.matchAll(/<meta[^>]*content="([^"]+)"/g)) add(m[1], base);
  } else tokenizeJS(src, base);
}
const arr = [...out.entries()].map(([k, v]) => ({ k, c: v.count, f: [...v.files].join(',') }));
if (ARGS.includes('--all')) {
    process.stdout.write(JSON.stringify(arr, null, 1) + '\n');
} else {
    const dir = path.join(__dirname, '..', 'i18n');
    const dicts = fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => [f, JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))]);
    const missing = arr.filter(x => dicts.some(([, d]) => !(x.k in d)));
    for (const x of missing) console.log(JSON.stringify(x.k) + '  (' + x.f + ', eksik: ' + dicts.filter(([, d]) => !(x.k in d)).map(([f]) => f).join(', ') + ')');
    console.error(`${arr.length} metin, ${missing.length} metnin en az bir dilde karşılığı yok (özel adlar ve kod parçaları bilerek çevrilmez).`);
}
