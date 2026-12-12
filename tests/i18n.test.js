'use strict';
// Dil desteği (public/i18n.js + i18n/<dil>.json): sözlük bütünlüğü, sayfa bağlantıları ve çeviri çekirdeği.
// Tarayıcı gerektirmez; i18n.js küçük bir DOM taklidiyle vm içinde çalıştırılır.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { render } = require('../scripts/i18n-build.js');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const LANGS = ['en', 'zh'];
const dicts = Object.fromEntries(LANGS.map(l => [l, JSON.parse(fs.readFileSync(path.join(ROOT, 'i18n', l + '.json'), 'utf8'))]));

const placeholders = s => (s.match(/\{\d\}/g) || []).sort().join(',');

describe('sözlükler', () => {
    for (const l of LANGS) {
        it(`${l}: her çeviri boş değil ve anahtarındaki yer tutucuları aynen taşıyor`, () => {
            const d = dicts[l];
            assert.ok(Object.keys(d).length > 1000);
            for (const [k, v] of Object.entries(d)) {
                assert.equal(typeof v, 'string', k);
                assert.ok(v.trim().length > 0, `${l}: boş çeviri: ${k}`);
                assert.equal(placeholders(v), placeholders(k), `${l}: yer tutucu uyuşmuyor: ${k} -> ${v}`);
            }
        });

        it(`${l}: public/i18n/${l}.js sözlükle güncel (node scripts/i18n-build.js)`, () => {
            const built = fs.readFileSync(path.join(PUBLIC, 'i18n', l + '.js'), 'utf8');
            assert.equal(built, render(l, dicts[l]));
        });
    }
});

it('kullanıcı sayfaları i18n.js yüklüyor (inline-actions.js sonrasında)', () => {
    for (const f of ['index.html', 'landing.html', 'login.html', 'signup.html', 'reset-password.html', 'kurum.html']) {
        const html = fs.readFileSync(path.join(PUBLIC, f), 'utf8');
        const ia = html.indexOf('src="/inline-actions.js');
        const i18n = html.indexOf('src="/i18n.js?v=');
        assert.ok(i18n > ia && ia >= 0, `${f}: i18n.js inline-actions.js'ten sonra yüklenmeli`);
    }
    const index = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
    assert.match(index, /data-i18n-switcher/, 'index.html: dil seçici yeri');
});

function loadI18n(search, stored) {
    const store = new Map(stored ? [['app_lang', stored]] : []);
    const el = () => ({ style: {}, setAttribute() {}, getAttribute() { return null; }, appendChild() {}, addEventListener() {} });
    const root = Object.assign(el(), { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });
    const document = {
        documentElement: root,
        readyState: 'complete',
        head: el(),
        body: null,
        title: '',
        createElement: el,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {}
    };
    const ctx = {
        document,
        location: { search, href: 'https://app.example.test/' + search, reload() {}, replace() {} },
        localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
        URLSearchParams, URL, setTimeout: () => 0, addEventListener() {}, Map, WeakMap
    };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(PUBLIC, 'i18n.js'), 'utf8'), ctx);
    return { I18N: ctx.I18N, root, store, ctx };
}

describe('i18n.js çekirdeği', () => {
    it('varsayılan dil Türkçe ve hiçbir metne dokunmaz', () => {
        const { I18N, root } = loadI18n('', null);
        assert.equal(I18N.lang, 'tr');
        assert.equal(root.attrs.lang, 'tr');
        assert.equal(I18N.t('Pazar Payı'), 'Pazar Payı');
        assert.equal(root.style.visibility, undefined);
    });

    it('?lang= parametresi seçimi saklar; saklanan seçim kullanılır', () => {
        const a = loadI18n('?lang=zh', 'en');
        assert.equal(a.I18N.lang, 'zh');
        assert.equal(a.store.get('app_lang'), 'zh');
        assert.equal(a.root.attrs.lang, 'zh-CN');
        const b = loadI18n('', 'en');
        assert.equal(b.I18N.lang, 'en');
        const c = loadI18n('?lang=xx', null);
        assert.equal(c.I18N.lang, 'tr');
    });

    it('tam eşleşme, kalıp, sondaki noktalama, "Etiket: değer" ve yüzde biçimi', () => {
        const { I18N } = loadI18n('?lang=en', null);
        I18N.register('en', {
            'Pazar Payı': 'Market Share',
            'Yıl': 'Year',
            'Marka': 'Brand',
            '{0} adet': '{0} units',
            '{0} içinde {1} pay': '{1} share within {0}',
            'Toplam': 'Total'
        });
        assert.equal(I18N.t('Pazar Payı'), 'Market Share');
        assert.equal(I18N.t('  Pazar Payı \n'), '  Market Share \n');
        assert.equal(I18N.t('Yıl:'), 'Year:');
        assert.equal(I18N.t('1,234 adet'), '1,234 units');
        assert.equal(I18N.t('Ege içinde %12.5 pay'), '12.5% share within Ege');
        assert.equal(I18N.t('Marka: John Deere'), 'Brand: John Deere');
        assert.equal(I18N.t('Toplam · Marka'), 'Total · Brand');
        assert.equal(I18N.t('%42'), '42%');
        assert.equal(I18N.t('+%3,4'), '+3,4%');
        assert.equal(I18N.t('Bilinmeyen metin'), 'Bilinmeyen metin');
        assert.equal(I18N.t('Konya'), 'Konya');
    });

    it('Türkçe yerel ayarlı sayı/tarih biçimi seçilen dile yönlenir', () => {
        const { ctx } = loadI18n('?lang=en', null);
        assert.equal(vm.runInContext("(1234567.5).toLocaleString('tr-TR')", ctx), '1,234,567.5');
        assert.equal(vm.runInContext("new Intl.NumberFormat('tr-TR').format(1234.5)", ctx), '1,234.5');
        assert.equal(vm.runInContext("(1234.5).toLocaleString('de-DE')", ctx), '1.234,5');
    });
});
