// i18n/<dil>.json sözlüklerinden tarayıcının yüklediği public/i18n/<dil>.js dosyalarını üretir.
// Kullanım: node scripts/i18n-build.js   (sözlük değiştikten sonra çalıştırın ve çıktıyı commit edin)
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'i18n');
const OUT = path.join(ROOT, 'public', 'i18n');

function render(code, dict) {
    return '/* Otomatik üretildi: node scripts/i18n-build.js — elle düzenlemeyin, i18n/' + code + '.json dosyasını düzenleyin. */\n' +
        'window.I18N && window.I18N.register(' + JSON.stringify(code) + ', ' + JSON.stringify(dict) + ');\n';
}

function build() {
    fs.mkdirSync(OUT, { recursive: true });
    const langs = fs.readdirSync(SRC).filter(f => f.endsWith('.json')).map(f => f.replace(/\.json$/, ''));
    for (const code of langs) {
        const dict = JSON.parse(fs.readFileSync(path.join(SRC, code + '.json'), 'utf8'));
        fs.writeFileSync(path.join(OUT, code + '.js'), render(code, dict));
        console.log(`${code}: ${Object.keys(dict).length} metin`);
    }
}

if (require.main === module) build();
module.exports = { render };
