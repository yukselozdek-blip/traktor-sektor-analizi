'use strict';
// Yapılandırılmış satış sorgusu: süzgeç çözümleme, sayı/yazım hatası yorumlama, SQL güvenliği, cevap metni,
// sesli asistan rotalarına bağlanma ve (CI'daki gerçek Postgres ile) uçtan uca rakam doğruluğu.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const sq = require('../src/lib/sales-query');

const LATEST = { year: 2026, month: 11 };

describe('Satış sorgusu: sayılar ve beygir aralığı', () => {
    it('Türkçe söylenen sayılar çözülür', () => {
        assert.equal(sq.parseTurkishNumber('doksan'), 90);
        assert.equal(sq.parseTurkishNumber('yüz on'), 110);
        assert.equal(sq.parseTurkishNumber('yüzon'), 110);
        assert.equal(sq.parseTurkishNumber('bin iki yüz elli'), 1250);
        assert.equal(sq.parseTurkishNumber('traktör'), null);
        assert.equal(sq.toNumber('1.110'), 1110);
        assert.equal(sq.toNumber('110 hp'), 110);
        assert.equal(sq.toNumber('yüz on beygir'), 110);
        assert.equal(sq.toNumber(''), null);
    });

    it('90 - 1110 hp yazım hatası 90–110 olarak yorumlanır ve söylenir', () => {
        const r = sq.normalizeHp(90, 1110);
        assert.equal(r.min, 90);
        assert.equal(r.max, 110);
        assert.match(r.notes[0], /1\.110 beygir.*110 beygir kabul ettim/);
    });

    it('ters verilen sınırlar düzeltilir; anlamsız sayı için geri sorulur', () => {
        const r = sq.normalizeHp(110, 90);
        assert.deepEqual([r.min, r.max], [90, 110]);
        assert.match(r.notes[0], /ters/);
        assert.match(sq.normalizeHp(90, 9000).error, /çok yüksek.*Kaç beygire kadar/);
        assert.match(sq.normalizeHp(null, -5).error, /sıfırdan büyük/);
        assert.deepEqual(sq.normalizeHp('doksan', 'yüz on'), { min: 90, max: 110, notes: [] });
        assert.deepEqual(sq.normalizeHp(100, null), { min: 100, max: null, notes: [] });
    });

    it('serbest metinden beygir aralığı yakalanır, yıllar karışmaz', () => {
        assert.deepEqual(sq.detectHpFilter('90 - 1110 hp aralığındaki satışlar'), { hp_min: 90, hp_max: 1110 });
        assert.deepEqual(sq.detectHpFilter('doksan ile yüz on beygir arası satışlar'), { hp_min: 90, hp_max: 110 });
        assert.deepEqual(sq.detectHpFilter("90'dan 110 beygire kadar"), { hp_min: 90, hp_max: 110 });
        assert.deepEqual(sq.detectHpFilter('90 hp ile 110 hp arası'), { hp_min: 90, hp_max: 110 });
        assert.deepEqual(sq.detectHpFilter('90-110hp'), { hp_min: 90, hp_max: 110 });
        assert.deepEqual(sq.detectHpFilter('100 beygir üstü traktörler'), { hp_min: 100, hp_max: null });
        assert.deepEqual(sq.detectHpFilter('50 hp altı satışlar'), { hp_min: null, hp_max: 50 });
        assert.equal(sq.detectHpFilter('2024-2025 satışları'), null);
        assert.equal(sq.detectHpFilter('En çok satan marka hangisi?'), null);
    });

    it('serbest metinden süzgeçler kurulur', () => {
        const a = sq.argsFromQuestion('2025 yılında Konya\'da 90-110 hp New Holland modelleri', {
            detectBrands: () => ['NEW HOLLAND'], detectCity: () => 'KONYA'
        });
        assert.deepEqual(a, { hp_min: 90, hp_max: 110, year: 2025, brands: ['NEW HOLLAND'], provinces: ['KONYA'], group_by: 'model' });
        const b = sq.argsFromQuestion('geçen ay 4wd 100 beygir üstü bahçe traktörü satışları', {});
        assert.equal(b.period, 'latest_month');
        assert.equal(b.drive_type, '4WD');
        assert.equal(b.category, 'bahce');
        assert.equal(sq.argsFromQuestion('en çok satan marka', {}), null);
        assert.equal(sq.argsFromQuestion('100 beygir üstü traktörlerin fiyatları', {}), null);
    });
});

describe('Satış sorgusu: dönem', () => {
    it('dönem belirtilmezse son yılın başından son aya kadar', () => {
        assert.equal(sq.resolvePeriod({}, LATEST).label, '2026 Ocak–Kasım');
    });
    it('yıl, ay, son 12 ay, tüm yıllar ve veri olmayan dönem', () => {
        assert.equal(sq.resolvePeriod({ year: 2025 }, LATEST).label, '2025 yılı');
        const cur = sq.resolvePeriod({ year: 2026 }, LATEST);
        assert.equal(cur.label, '2026 Ocak–Kasım');
        assert.match(cur.notes[0], /Kasım 2026/);
        assert.equal(sq.resolvePeriod({ month: 12 }, LATEST).label, 'Aralık 2025');
        assert.equal(sq.resolvePeriod({ period: 'latest_month' }, LATEST).label, 'Kasım 2026');
        assert.equal(sq.resolvePeriod({ period: 'last_12_months' }, LATEST).label, 'Aralık 2025 – Kasım 2026');
        assert.equal(sq.resolvePeriod({ period: 'all' }, LATEST).label, 'tüm yıllar');
        assert.equal(sq.resolvePeriod({ year: 2022, year_to: 2024 }, LATEST).label, '2022–2024 yılları');
        assert.equal(sq.resolvePeriod({ year: 25 }, LATEST).label, '2025 yılı');
        assert.equal(sq.resolvePeriod({ year: 2027 }, LATEST).beyond, true);
    });
});

describe('Satış sorgusu: SQL güvenliği', () => {
    it('kullanıcı değerleri SQL metnine yazılmaz, yalnız parametre olur', () => {
        const evil = "x'); DROP TABLE users; --";
        const n = sq.normalizeSalesArgs({ hp_min: 90, hp_max: 110, brands: [evil], provinces: [evil], model: evil, region: evil, group_by: 'brand' }, LATEST);
        const s = sq.buildSummarySql(n.filters);
        const g = sq.buildGroupSql(n.filters);
        for (const q of [s, g]) {
            assert.ok(!q.text.includes('DROP'), q.text);
            assert.ok(!/users/i.test(q.text));
            assert.ok(q.values.some(v => Array.isArray(v) || typeof v === 'string'));
        }
        assert.match(n.notes.join(' '), /bölge yok/);
    });
    it('bilinmeyen gruplama ve sınırsız sıralama kabul edilmez', () => {
        const n = sq.normalizeSalesArgs({ group_by: 'password_hash', limit: 5000 }, LATEST);
        assert.equal(n.filters.group, 'brand');
        assert.equal(n.filters.limit, 20);
        const g = sq.buildGroupSql(n.filters);
        assert.ok(!g.text.includes('password_hash'));
    });
});

// Sahte havuz: sorgunun türüne göre satır döner, çağrıları kaydeder.
function fakePool(handler) {
    const calls = [];
    return { calls, query: async (text, values) => { calls.push({ text, values }); return { rows: handler(text, values) || [] }; } };
}

describe('Satış sorgusu: cevap', () => {
    it('toplam, pay, geçen yıl, sıralama ve yazım hatası notu', async () => {
        const pool = fakePool((text, values) => {
            if (text.includes('sales:summary')) {
                const prev = values[0] === 202501;
                return [{ total: prev ? 10000 : 12345, market_total: 43456, unknown_hp: 120 }];
            }
            if (text.includes('sales:group')) return [{ label: 'NEW HOLLAND', units: 3210 }, { label: 'MASSEY FERGUSON', units: 2100 }];
            return [];
        });
        const r = await sq.createSalesQuery(pool).run({ hp_min: 90, hp_max: 1110 }, LATEST);
        assert.equal(r.ok, true);
        assert.equal(r.empty, false);
        assert.match(r.text, /90–110 beygir traktör satışı, 2026 Ocak–Kasım: 12\.345 adet\./);
        assert.match(r.text, /Pazar payı: %28,4 \(aynı dönemde toplam 43\.456 adet\)/);
        assert.match(r.text, /2025 Ocak–Kasım\): 10\.000 adet, %23,5 artış/);
        assert.match(r.text, /Markalara göre ilk 2: 1\) NEW HOLLAND 3\.210 adet \(%26\)/);
        assert.match(r.text, /Beygir bilgisi eşleşmeyen 120 adet/);
        assert.match(r.text, /110 beygir kabul ettim/);
        assert.equal(r.data.total, 12345);
        assert.equal(pool.calls.length, 3);
    });

    it('veri yoksa açıkça "VERİ YOK" der ve bulunamayan markayı söyler', async () => {
        const pool = fakePool(text => {
            if (text.includes('sales:summary')) return [{ total: 0, market_total: 5000, unknown_hp: 0 }];
            if (text.includes('sales:exists-brand')) return [];
            return [{ '?column?': 1 }];
        });
        const r = await sq.createSalesQuery(pool).run({ brands: ['Zorba'], hp_min: 90, hp_max: 110 }, LATEST);
        assert.equal(r.empty, true);
        assert.match(r.text, /^VERİ YOK: ZORBA 90–110 beygir traktör satışı, 2026 Ocak–Kasım/);
        assert.match(r.text, /"Zorba" adlı bir marka veride bulunamadı/);
        assert.match(r.text, /Verideki en son ay Kasım 2026/);
    });

    it('anlamsız beygirde veritabanına gitmeden geri sorar; gelecek dönem için veri yok der', async () => {
        const pool = fakePool(() => []);
        const q = sq.createSalesQuery(pool);
        const c = await q.run({ hp_min: 90, hp_max: 9000 }, LATEST);
        assert.equal(c.clarify, true);
        assert.match(c.text, /Kaç beygire kadar/);
        const f = await q.run({ year: 2027 }, LATEST);
        assert.match(f.text, /^VERİ YOK: 2027 yılı için henüz veri yok/);
        assert.equal(pool.calls.length, 0);
    });
});

describe('Satış sorgusu: sesli asistana bağlanma', () => {
    const registerVoiceAssistant = require('../src/routes/voice-assistant');
    const routes = {};
    const fakeApp = {};
    for (const m of ['get', 'post', 'put', 'delete']) fakeApp[m] = (p, ...h) => { routes[`${m.toUpperCase()} ${p}`] = h[h.length - 1]; };
    const noop = (req, res, next) => next();
    const salesCalls = [];
    let chatSeen = null;
    const KEY = 'test-only-gemini-key-SALES';
    const runtime = {
        configured: true, enabled: true, provider: 'gemini', model: 'gemini-2.5-flash', apiKey: KEY, webSearch: false,
        sttMode: 'browser', ttsMode: 'browser', ttsVoice: 'alloy', dailyLimit: 0, persona: '',
        geminiTts: { key: KEY, model: 'm', voice: 'Sulafat', pace: 'normal', style: '' }
    };
    registerVoiceAssistant(fakeApp, {
        pool: { query: async () => ({ rows: [] }) },
        authMiddleware: noop, requireFeature: () => noop, requireAiQuota: () => noop,
        recordAiUsage: async () => {},
        resolveAssistantQuestion: async () => ({ ok: true, answer: 'eski motor' }),
        getLatestSalesPeriod: async () => LATEST, legacyEngineKeySet: false,
        aiSettingsStore: { getRuntime: async () => runtime, getAdminView: async () => ({}), validatePatch: () => ({ patch: {} }), save: async () => [] },
        createLiveToken: async () => ({ token: 'auth_tokens/t1', expiresAt: 'x' }),
        salesQuery: { run: async (args, latest) => { salesCalls.push({ args, latest }); if (args.boom) throw new Error('db down'); return { ok: true, text: '90–110 beygir: 12.345 adet.' }; } },
        runChat: async (cfg, p) => {
            chatSeen = p;
            const tool = p.tools.find(t => t.name === 'query_sales');
            const text = await tool.run({ hp_min: 90, hp_max: 1110 });
            return { text: `Sonuç: ${text}`, model: cfg.model, usage: { input: 1, output: 1 }, toolsUsed: new Set(['query_sales']) };
        },
        env: {}
    });
    const call = async (key, req) => {
        const res = { statusCode: 200, body: undefined,
            status(c) { this.statusCode = c; return this; }, set() { return this; },
            json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
        await routes[key]({ ip: '127.0.0.1', body: {}, ...req }, res);
        return res;
    };

    it('canlı görüşme ayarında query_sales, hide_visual ve send_visual araçları var, query_app_data da kalıyor', async () => {
        const r = await call('POST /api/voice/live/session', { user: { id: 3 }, body: { lang: 'tr' } });
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
        const names = r.body.setup.tools[0].functionDeclarations.map(d => d.name);
        assert.deepEqual(names, ['query_sales', 'hide_visual', 'send_visual', 'query_app_data']);
        const hide = r.body.setup.tools[0].functionDeclarations[1];
        assert.deepEqual(Object.keys(hide.parameters.properties), ['reason'], 'boş şema gönderilmez');
        assert.equal(hide.parameters.required, undefined);
        assert.match(r.body.setup.systemInstruction.parts[0].text, /hide_visual/);
        assert.match(r.body.setup.systemInstruction.parts[0].text, /query_sales/);
        assert.match(r.body.setup.systemInstruction.parts[0].text, /VERİ YOK/);
    });

    it('canlı görüşmede query_sales çağrısı son veri dönemiyle çalışır; hata olursa söylenebilir cümle döner', async () => {
        const r = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_sales', args: { hp_min: 90, hp_max: 1110 } } });
        assert.equal(r.statusCode, 200);
        assert.equal(r.body.result, '90–110 beygir: 12.345 adet.');
        assert.deepEqual(salesCalls[salesCalls.length - 1], { args: { hp_min: 90, hp_max: 1110 }, latest: LATEST });
        const bad = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_sales', args: { boom: true } } });
        assert.equal(bad.statusCode, 200);
        assert.match(bad.body.result, /şu an çalışmadı; rakam veremiyorum/);
        const arr = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_sales', args: [1, 2] } });
        assert.deepEqual(salesCalls[salesCalls.length - 1].args, {});
        assert.equal(arr.statusCode, 200);
    });

    it('yazılı/sesli sohbette model query_sales aracını kullanabilir', async () => {
        const r = await call('POST /api/voice/ask', { user: { id: 4 }, voiceText: '90 - 1110 hp satışları', voiceLang: 'tr', body: {} });
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
        assert.match(r.body.answer, /12\.345 adet/);
        assert.equal(r.body.used.app_data, true);
        assert.deepEqual(chatSeen.tools.map(t => t.name), ['query_sales', 'query_app_data']);
        assert.match(chatSeen.system, /query_sales/);
    });
});

// Gerçek Postgres (CI): küçük bir tablo kümesi kurulur, rakamlar elle hesaplananla karşılaştırılır.
const { createDatabase, SKIP_DB, SKIP_REASON } = require('./helpers');
describe('Satış sorgusu: gerçek veritabanıyla rakamlar', { skip: SKIP_DB ? SKIP_REASON : false }, () => {
    let db;
    let pool;
    let q;
    before(async () => {
        const { Pool } = require('pg');
        db = await createDatabase('test_sales');
        pool = new Pool({ connectionString: db.url, max: 2 });
        await pool.query(`
            CREATE TABLE provinces (id SERIAL PRIMARY KEY, name VARCHAR(100), plate_code VARCHAR(3), region VARCHAR(100));
            CREATE TABLE tuik_veri (id SERIAL PRIMARY KEY, marka VARCHAR(200), tuik_model_adi VARCHAR(200), tescil_yil INT, tescil_ay INT,
                sehir_kodu INT, sehir_adi VARCHAR(200), model_yili INT, satis_adet INT);
            CREATE TABLE teknik_veri (id SERIAL PRIMARY KEY, marka VARCHAR(200), model VARCHAR(200), tuik_model_adi VARCHAR(200),
                cekis_tipi VARCHAR(100), koruma VARCHAR(100), kullanim_alani VARCHAR(100), motor_gucu_hp DECIMAL(10,2));
            INSERT INTO provinces (name, plate_code, region) VALUES ('Konya', '42', 'İç Anadolu'), ('İzmir', '35', 'Ege');
            INSERT INTO teknik_veri (marka, model, tuik_model_adi, cekis_tipi, koruma, kullanim_alani, motor_gucu_hp) VALUES
                ('NEW HOLLAND', 'TD5.110', 'TD5.110', '4WD', 'Kabin', 'Tarla', 106),
                ('NEW HOLLAND', 'TD5.110', 'TD5.110', '4WD', 'Kabin', 'Tarla', 108),
                ('MASSEY FERGUSON', '5710', 'MF 5710', '4WD', 'Rollbar', 'Tarla', 95),
                ('TÜMOSAN', '8085', '8085', '2WD', 'Rollbar', 'Bahçe', 85),
                ('CASE IH', 'Farmall 120C', 'FARMALL 120C', '4WD', 'Kabin', 'Tarla', 117);
            INSERT INTO tuik_veri (marka, tuik_model_adi, tescil_yil, tescil_ay, sehir_kodu, sehir_adi, model_yili, satis_adet) VALUES
                ('NEW HOLLAND', 'TD5.110', 2026, 3, 42, 'KONYA', 2026, 40),
                ('NEW HOLLAND', 'TD5.110', 2026, 5, 35, 'İZMİR', 2025, 10),
                ('MASSEY FERGUSON', 'MF 5710', 2026, 4, 42, 'KONYA', 2026, 30),
                ('TÜMOSAN', '8085', 2026, 4, 35, 'İZMİR', 2026, 25),
                ('CASE', 'FARMALL 120C', 2026, 6, 42, 'KONYA', 2026, 15),
                ('BİLİNMEYEN', 'XYZ', 2026, 6, 42, 'KONYA', 2026, 5),
                ('NEW HOLLAND', 'TD5.110', 2025, 3, 42, 'KONYA', 2025, 20),
                ('NEW HOLLAND', 'TD5.110', 2026, 2, 42, 'KONYA', 2023, 999),
                ('NEW HOLLAND', 'TD5.110', 2026, 12, 42, 'KONYA', 2026, 777);
        `);
        q = sq.createSalesQuery(pool);
    });
    after(async () => { if (pool) await pool.end(); if (db) await db.drop(); });

    it('90–1110 beygir: 90–110 olarak hesaplanır, pay ve geçen yıl doğru', async () => {
        const r = await q.run({ hp_min: 90, hp_max: 1110 }, LATEST);
        // NH TD5.110 (ort. 107 hp): 40 + 10, MF 5710 (95 hp): 30. Model yılı penceresi dışı (2023) ve Aralık hariç.
        assert.equal(r.data.total, 80, r.text);
        assert.equal(r.data.market_total, 125, r.text);
        assert.equal(r.data.unknown_hp, 5, r.text);
        assert.deepEqual(r.data.rows.map(x => [x.label, Number(x.units)]), [['NEW HOLLAND', 50], ['MASSEY FERGUSON', 30]]);
        assert.match(r.text, /Bir önceki yılın aynı dönemi \(2025 Ocak–Kasım\): 20 adet, %300 artış/);
        assert.match(r.text, /110 beygir kabul ettim/);
    });

    it('il, bölge, marka kısaltması, çekiş ve kategori süzgeçleri', async () => {
        assert.equal((await q.run({ provinces: ["Konya'da"] }, LATEST)).data.total, 90);
        assert.equal((await q.run({ region: 'Ege' }, LATEST)).data.total, 35);
        assert.equal((await q.run({ brands: ['MF'] }, LATEST)).data.total, 30);
        assert.equal((await q.run({ brands: ['Case IH'] }, LATEST)).data.total, 15);
        assert.equal((await q.run({ brands: ['tumosan'] }, LATEST)).data.total, 25);
        assert.equal((await q.run({ drive_type: '2WD' }, LATEST)).data.total, 25);
        assert.equal((await q.run({ category: 'bahce' }, LATEST)).data.total, 25);
        assert.equal((await q.run({ cabin: 'kabinli', hp_min: 110 }, LATEST)).data.total, 15);
        assert.equal((await q.run({ model: 'td5 110' }, LATEST)).data.total, 50);
        const byProv = await q.run({ group_by: 'province', hp_min: 90, hp_max: 110 }, LATEST);
        assert.deepEqual(byProv.data.rows.map(x => [x.label, Number(x.units)]), [['Konya', 70], ['İzmir', 10]]);
        const byMonth = await q.run({ group_by: 'month' }, LATEST);
        assert.equal(byMonth.data.rows[0].label, '2026-03');
    });

    it('veri yoksa ve marka yoksa açıkça söyler', async () => {
        const r = await q.run({ brands: ['Zorba'] }, LATEST);
        assert.equal(r.empty, true);
        assert.match(r.text, /^VERİ YOK/);
        assert.match(r.text, /"Zorba" adlı bir marka veride bulunamadı/);
        const r2 = await q.run({ hp_min: 300, hp_max: 350 }, LATEST);
        assert.equal(r2.empty, true);
        assert.ok(!/marka veride bulunamadı/.test(r2.text));
    });
});
