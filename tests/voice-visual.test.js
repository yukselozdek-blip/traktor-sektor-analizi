'use strict';
// Sesli görüşmede tam ekran görsel: rapor şablonları, sonucun görsel tarifi, rota cevabı ve
// tarayıcı tarafındaki saf çizim yardımcıları (il haritası gerçek tr-cities.json ile).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sq = require('../src/lib/sales-query');
const VV = require('../public/voice-visual.js');

const LATEST = { year: 2026, month: 11 };

describe('Görsel: rapor şablonları', () => {
    it('şablon kırılımı belirler; satır sayısı ve dönem verilmediyse varsayılanı koyar', () => {
        assert.deepEqual(sq.applyTemplate({ template: 'market_share' }), { template: 'market_share', group_by: 'brand', limit: 10 });
        assert.equal(sq.applyTemplate({ template: 'market_share', limit: 3 }).limit, 3, 'istenen satır sayısı korunur');
        assert.equal(sq.applyTemplate({ template: 'top_models', group_by: 'brand' }).group_by, 'model', 'şablon kırılımı geçerli');
        assert.equal(sq.applyTemplate({ template: 'monthly_trend' }).period, 'last_12_months');
        assert.equal(sq.applyTemplate({ template: 'monthly_trend', year: 2025 }).period, undefined, 'yıl verildiyse dönem eklenmez');
        assert.equal(sq.applyTemplate({ template: 'yearly_trend' }).period, 'all');
        assert.equal(sq.applyTemplate({ template: 'brand_comparison', brands: ['New Holland', 'Tümosan', 'Erkunt'] }).limit, 3);
        assert.equal(sq.applyTemplate({ template: 'province_map' }).group_by, 'province');
        assert.deepEqual(sq.applyTemplate({ template: 'table', group_by: 'region' }), { template: 'table', group_by: 'region' });
        assert.deepEqual(sq.applyTemplate({ template: 'uydurma', group_by: 'region' }), { template: 'uydurma', group_by: 'region' });
        const n = sq.normalizeSalesArgs({ template: 'hp_segments' }, LATEST);
        assert.equal(n.filters.group, 'hp_band');
        assert.equal(n.filters.limit, 20);
    });

    it('her şablonun aracın şemasında adı var; il haritası için bütün iller sorgulanır', () => {
        assert.deepEqual(sq.SALES_TOOL.parameters.properties.template.enum, sq.TEMPLATE_NAMES);
        assert.equal(sq.SALES_TOOL.parameters.properties.visual, undefined);
        assert.equal(sq.sqlLimit({ group: 'province', limit: 5 }), 81);
        assert.equal(sq.sqlLimit({ group: 'brand', limit: 5 }), 5, 'sıralamada yalnız istenen kadar');
    });
});

function result(over) {
    const data = Object.assign({
        total: 12345, market_total: 43456, period: '2026 Ocak–Kasım', group: 'brand', limit: 3, subject: '90–110 beygir traktör',
        provinces: [], share_of_market: true, prev: { total: 10000, label: '2025 Ocak–Kasım' },
        rows: [{ label: 'NEW HOLLAND', units: 3210 }, { label: 'MASSEY FERGUSON', units: 2100 }, { label: 'TÜMOSAN', units: 1500 }, { label: 'ERKUNT', units: 900 }]
    }, over || {});
    return { ok: true, empty: false, data };
}

describe('Görsel: sonucun tarifi', () => {
    it('pazar payı: yalnız istenen satır kadar çubuk, başlıkta şablon adı ve konu', () => {
        const v = sq.salesVisual(result(), 'market_share');
        assert.equal(v.kind, 'bar');
        assert.equal(v.template, 'market_share');
        assert.equal(v.title, 'Pazar payı');
        assert.equal(v.subject, '90–110 beygir traktör');
        assert.deepEqual(v.items.map(i => i.label), ['NEW HOLLAND', 'MASSEY FERGUSON', 'TÜMOSAN']);
        assert.equal(v.items[0].share, 26);
        assert.equal(v.share, 28.4);
        assert.deepEqual(v.prev, { total: 10000, label: '2025 Ocak–Kasım' });
    });

    it('il haritası bütün illeri, aylık gidişat çizgiyi, tablo şablonu tabloyu verir', () => {
        const prov = sq.salesVisual(result({ group: 'province', rows: [{ label: 'KONYA', units: 900 }, { label: 'ADANA', units: 500 }, { label: 'İZMİR', units: 300 }, { label: 'BURSA', units: 100 }] }), 'province_map');
        assert.equal(prov.kind, 'map');
        assert.equal(prov.ranked, true);
        assert.equal(prov.items.length, 4);
        const line = sq.salesVisual(result({ group: 'month', rows: [{ label: '2026-01', units: 100 }, { label: '2026-02', units: 120 }] }), 'monthly_trend');
        assert.equal(line.kind, 'line');
        assert.deepEqual(line.items.map(i => i.label), ['Ocak 2026', 'Şubat 2026']);
        assert.equal(line.items[0].share, null);
        assert.equal(sq.salesVisual(result(), 'table').kind, 'table');
    });

    it('geçen yılla karşılaştırma iki çubuk; tek toplam yalnız şablon istenince gösterilir', () => {
        const yoy = sq.salesVisual(result({ group: 'none', rows: [] }), 'year_over_year');
        assert.equal(yoy.kind, 'bar');
        assert.deepEqual(yoy.items.map(i => i.value), [10000, 12345]);
        assert.equal(sq.salesVisual(result({ group: 'none', rows: [] }), 'auto'), null, 'kendiliğinden tek rakam için ekran açılmaz');
        assert.equal(sq.salesVisual(result({ group: 'none', rows: [] }), 'market_share').kind, 'stat');
        assert.equal(sq.salesVisual(result({ group: 'none', rows: [], provinces: ['Konya'] }), 'auto').kind, 'map', 'il süzgecinde il vurgulanır');
    });

    it('none, boş ya da netleştirme isteyen sonuçta görsel yok', () => {
        assert.equal(sq.salesVisual(result(), 'none'), null);
        assert.equal(sq.salesVisual({ ok: true, empty: true, data: { total: 0 } }, 'market_share'), null);
        assert.equal(sq.salesVisual({ ok: true, clarify: true, text: 'Kaç beygir?' }, 'auto'), null);
        assert.equal(sq.salesVisual(null, 'auto'), null);
    });
});

describe('Görsel: canlı görüşme rotası', () => {
    const registerVoiceAssistant = require('../src/routes/voice-assistant');
    const routes = {};
    const fakeApp = {};
    for (const m of ['get', 'post', 'put', 'delete']) fakeApp[m] = (p, ...h) => { routes[`${m.toUpperCase()} ${p}`] = h[h.length - 1]; };
    const noop = (req, res, next) => next();
    const seen = [];
    const KEY = 'test-only-gemini-key-VISUAL';
    const runtime = {
        configured: true, enabled: true, provider: 'gemini', model: 'gemini-2.5-flash', apiKey: KEY, webSearch: false,
        sttMode: 'browser', ttsMode: 'browser', ttsVoice: 'alloy', dailyLimit: 0, persona: '',
        geminiTts: { key: KEY, model: 'm', voice: 'Sulafat', pace: 'normal', style: '' }
    };
    registerVoiceAssistant(fakeApp, {
        pool: { query: async () => ({ rows: [] }) },
        authMiddleware: noop, requireFeature: () => noop, requireAiQuota: () => noop,
        recordAiUsage: async () => {},
        resolveAssistantQuestion: async () => ({ ok: true, answer: 'x' }),
        getLatestSalesPeriod: async () => LATEST, legacyEngineKeySet: false,
        aiSettingsStore: { getRuntime: async () => runtime, getAdminView: async () => ({}), validatePatch: () => ({ patch: {} }), save: async () => [] },
        createLiveToken: async () => ({ token: 'auth_tokens/t1', expiresAt: 'x' }),
        salesQuery: { run: async args => { seen.push(args); return Object.assign(result(), { text: 'Markalara göre ilk 3.' }); } },
        runChat: async () => ({ text: '', model: 'm', usage: {}, toolsUsed: new Set() }),
        env: {}
    });
    const call = async (key, req) => {
        const res = { statusCode: 200, body: undefined,
            status(c) { this.statusCode = c; return this; }, set() { return this; },
            json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
        await routes[key]({ ip: '127.0.0.1', body: {}, ...req }, res);
        return res;
    };

    it('query_sales cevabıyla seçilen şablonun görsel tarifi döner; söylenecek metin ayrı', async () => {
        const r = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_sales', args: { template: 'market_share', limit: 3 } } });
        assert.equal(r.statusCode, 200);
        assert.equal(typeof r.body.result, 'string');
        assert.equal(r.body.visual.kind, 'bar');
        assert.equal(r.body.visual.template, 'market_share');
        assert.equal(r.body.visual.items.length, 3);
        assert.equal(seen[seen.length - 1].template, 'market_share');
        const none = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_sales', args: { template: 'none' } } });
        assert.equal(none.body.visual, null);
    });

    it('hide_visual parametresiz bildirilir ve sunucuda çalıştırılmaz', async () => {
        const live = require('../src/lib/voice-live');
        assert.equal(live.HIDE_VISUAL_TOOL.name, 'hide_visual');
        assert.equal(live.HIDE_VISUAL_TOOL.parameters, undefined);
        const r = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'hide_visual', args: {} } });
        assert.equal(r.statusCode, 400, 'görseli kapatmak tarayıcıda olur');
    });
});

describe('Görsel: tarayıcıdaki çizim yardımcıları', () => {
    const geo = JSON.parse(fs.readFileSync(path.join(__dirname, '../public/tr-cities.json'), 'utf8'));

    it('il adları Türkçe harflerden ve eski yazımlardan bağımsız eşleşir', () => {
        assert.equal(VV.provinceKey('İZMİR'), VV.provinceKey('izmir'));
        assert.equal(VV.provinceKey('Şanlıurfa'), 'SANLIURFA');
        assert.equal(VV.provinceKey('Afyon'), 'AFYONKARAHISAR');
        assert.equal(VV.provinceKey('İçel'), 'MERSIN');
    });

    it('haritada 81 il çizilir; sıralı veride renk koyuluğu satışa göre, adlar ilk 3 il için', () => {
        const p = VV.projectProvinces(geo);
        assert.equal(p.provinces.length, 81);
        assert.equal(p.width, VV.MAP_W);
        const svg = VV.mapSvg(p, { ranked: true, title: 'İllere göre', items: [{ label: 'KONYA', value: 900 }, { label: 'ADANA', value: 100 }, { label: 'İZMİR', value: 30 }, { label: 'BURSA', value: 5 }] });
        assert.equal((svg.match(/<path /g) || []).length, 81);
        assert.equal((svg.match(/data-level="5"/g) || []).length, 1);
        assert.equal((svg.match(/class="vv-prov-label"/g) || []).length, 3);
        const one = VV.mapSvg(p, { ranked: false, items: [{ label: 'Konya', value: null }] });
        assert.equal((one.match(/data-level="5"/g) || []).length, 1, 'seçilen il vurgulanır');
    });

    it('tarif doğrulanır, metinler kaçışlanır, tek rakam büyük yazılır', () => {
        assert.equal(VV.normalizeSpec({ kind: 'script', items: [{ label: 'a', value: 1 }] }), null);
        assert.equal(VV.normalizeSpec({ kind: 'bar', items: [] }), null);
        assert.ok(VV.normalizeSpec({ kind: 'stat', total: 5, items: [] }));
        const html = VV.tableHtml({ group_title: 'Markalara göre', items: [{ label: '<b>X</b>', value: 1234, share: 12.5 }] });
        assert.ok(!html.includes('<b>X</b>'));
        assert.match(html, /1\.234/);
        assert.match(html, /%12,5/);
        assert.match(VV.statHtml({ total: 12345 }), /12\.345/);
        const head = VV.headerHtml({ kind: 'bar', title: 'Pazar payı', subject: '90–110 beygir', period: '2026', total: 12345, share: 28.4, prev: { total: 10000, label: '2025' } });
        assert.match(head, /Pazar payı/);
        assert.match(head, /vv-subject/);
        assert.match(head, /%23,5 artış/);
    });
});
