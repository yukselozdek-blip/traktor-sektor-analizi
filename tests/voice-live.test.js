'use strict';
// Canlı sesli görüşme (Gemini Live): sunucu ayarı, jeton, rotalar ve tarayıcı yardımcıları.
// Gerçek Google hizmetine bağlanmaz; jeton ve araç çağrıları sahte (DB ve tarayıcı gerektirmez).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const live = require('../src/lib/voice-live');
const VL = require('../public/voice-live.js');

const QUERY_TOOL = { name: 'query_app_data', description: 'd', parameters: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] } };

describe('Canlı görüşme ayarı', () => {
    it('model listesi ortam değişkeniyle öne alınır, geçersiz adlar atılır', () => {
        assert.deepEqual(live.liveModels({}), live.DEFAULT_LIVE_MODELS);
        assert.equal(live.liveModels({ VOICE_LIVE_MODEL: 'gemini-x-live' })[0], 'gemini-x-live');
        assert.equal(live.liveModels({ VOICE_LIVE_MODEL: 'gemini-3.1-flash-live-preview' }).length, 2);
        assert.deepEqual(live.liveModels({ VOICE_LIVE_MODEL: 'kötü ad/../' }), live.DEFAULT_LIVE_MODELS);
    });

    it('yalnızca Gemini anahtarı varken ve kapatılmamışken açıktır', () => {
        const cfg = { configured: true, geminiTts: { key: 'k' } };
        assert.equal(live.liveAvailable(cfg, {}), true);
        assert.equal(live.liveAvailable(cfg, { VOICE_LIVE: 'off' }), false);
        assert.equal(live.liveAvailable({ configured: true, geminiTts: { key: '' } }, {}), false);
        assert.equal(live.liveAvailable({ configured: false, geminiTts: { key: 'k' } }, {}), false);
        assert.equal(live.liveAvailable(null, {}), false);
    });

    it('bağlantı ayarı: kadın sesi, yalnız ses, araç, söze girme ve oturum sürdürme', () => {
        const s = live.buildLiveSetup({ model: 'gemini-3.8-live', lang: 'tr', latest: null, persona: '', voice: 'Sulafat', webSearch: true, queryTool: QUERY_TOOL });
        assert.equal(s.model, 'models/gemini-3.8-live');
        assert.deepEqual(s.generationConfig.responseModalities, ['AUDIO']);
        assert.equal(s.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Sulafat');
        assert.equal(s.tools[0].functionDeclarations[0].name, 'query_app_data');
        assert.ok(s.tools.some(t => t.googleSearch));
        assert.equal(s.realtimeInputConfig.activityHandling, 'START_OF_ACTIVITY_INTERRUPTS');
        assert.equal(s.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 500);
        assert.deepEqual(s.inputAudioTranscription, {});
        assert.deepEqual(s.sessionResumption, {});
        assert.match(s.systemInstruction.parts[0].text, /guide them/);
        assert.match(s.systemInstruction.parts[0].text, /native Turkish accent/);
        assert.match(s.systemInstruction.parts[0].text, /H = he/);
        const r = live.buildLiveSetup({ model: 'm', lang: 'tr', voice: '', webSearch: false, queryTool: QUERY_TOOL, resumeHandle: 'abc' });
        assert.equal(r.sessionResumption.handle, 'abc');
        assert.equal(r.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Sulafat');
        assert.equal(r.tools.length, 1);
    });

    it('jeton: tek kullanımlık, modele kilitli; anahtar hata metnine sızmaz; uç yoksa diğer sürüm denenir', async () => {
        const KEY = 'test-only-gemini-key-LIVE1';
        const calls = [];
        const ok = async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, text: async () => JSON.stringify({ name: 'auth_tokens/xyz' }) }; };
        const t = await live.createLiveToken(KEY, 'gemini-3.8-live', ok, Date.parse('2026-12-12T00:00:00Z'));
        assert.equal(t.token, 'auth_tokens/xyz');
        const body = JSON.parse(calls[0].init.body);
        assert.equal(body.uses, 1);
        assert.equal(body.liveConnectConstraints.model, 'models/gemini-3.8-live');
        assert.equal(calls[0].init.headers['x-goog-api-key'], KEY);
        assert.match(calls[0].url, /v1beta\/auth_tokens$/);

        const seen = [];
        const notFoundThenOk = async url => {
            seen.push(url);
            if (/v1beta/.test(url)) return { ok: false, status: 404, text: async () => 'yok' };
            return { ok: true, status: 200, text: async () => JSON.stringify({ name: 'auth_tokens/alpha' }) };
        };
        assert.equal((await live.createLiveToken(KEY, 'm', notFoundThenOk)).token, 'auth_tokens/alpha');
        assert.equal(seen.length, 2);

        const leak = async () => ({ ok: false, status: 400, text: async () => `bad key ${KEY}` });
        await assert.rejects(live.createLiveToken(KEY, 'm', leak), err => err.status === 400 && !err.detail.includes(KEY) && !err.message.includes(KEY));
    });
});

describe('Canlı görüşmede Türkçe okunuş', () => {
    const { speechHints, compileLexicon } = require('../src/lib/tr-speech');
    const LEX = [{ term: 'NEW HOLLAND', say: 'Nyu Holland' }, { term: 'JOHN DEERE', say: 'Con Dir' }, { term: 'MF', say: 'Me Fe' }];

    it('model İngilizce yazımı hiç görmez: talimat ve araç açıklamalarında adlar Türkçe yazılır', () => {
        const compiled = compileLexicon(LEX.concat([{ term: 'MASSEY FERGUSON', say: 'Masey Ferguson' }, { term: 'HP', say: 'beygir gücü' }]));
        const aliases = new Map();
        const persona = 'Massey Ferguson ve New Holland bayilerine TD5.110 hakkında yardımcı ol.';
        const tool = { name: 'query_sales', description: 'Brands like New Holland. HP range.', parameters: { type: 'object', properties: {
            brands: { type: 'array', items: { type: 'string' }, description: 'e.g. ["New Holland", "Massey Ferguson"]' },
            model: { type: 'string', description: 'e.g. "TD5.110"' },
            drive_type: { type: 'string', enum: ['2WD', '4WD'] }, hp_min: { type: 'number' } } } };
        const s = live.buildLiveSetup({ model: 'm', lang: 'tr', queryTool: tool, persona, compiled, aliases });
        const sys = s.systemInstruction.parts[0].text;
        assert.doesNotMatch(sys, /Massey|MASSEY|New Holland|NEW HOLLAND|TD5/);
        assert.match(sys, /Masey Ferguson ve Nyu Holland bayilerine te de 5 110/);
        assert.match(sys, /query_sales/, 'araç adları değişmez');
        assert.match(sys, /hp_min/, 'parametre adları değişmez');
        assert.match(sys, /Brand names, written the way you say them: .*Nyu Holland.*Con Dir/);
        const decl = s.tools[0].functionDeclarations[0];
        assert.equal(decl.name, 'query_sales');
        assert.deepEqual(decl.parameters.properties.drive_type.enum, ['2WD', '4WD']);
        assert.ok(decl.parameters.properties.hp_min);
        assert.doesNotMatch(JSON.stringify(decl), /Massey|New Holland|TD5/);
        assert.match(decl.parameters.properties.brands.description, /Masey Ferguson/);
        assert.equal(aliases.get('tede5110'), 'TD5.110', 'kodun asıl yazımı geri çevirmek için saklanır');
        // Türkçe dışında metne dokunulmaz
        const en = live.buildLiveSetup({ model: 'm', lang: 'en', queryTool: tool, persona, compiled }).systemInstruction.parts[0].text;
        assert.match(en, /Massey Ferguson/);
        assert.doesNotMatch(en, /Masey/);
        // Sözlük boş ya da bozuksa yalnız genel kural kalır
        assert.match(live.pronunciationGuide(null), /Turkish letter names/);
        assert.doesNotMatch(live.pronunciationGuide(null), /Brand names, written/);
        assert.equal(live.pronunciationGuide(Array(500).fill(0).map((_, i) => ({ term: `Marka${'x'.repeat(i % 50)}a`, say: `Marka ${i}` }))).split(', Marka').length, 200);
    });

    it('Türkçe yazım geri çevrilir: marka, model kodu ve serbest soru', () => {
        const T = require('../src/lib/tr-speech');
        const compiled = compileLexicon(LEX.concat([{ term: 'MASSEY FERGUSON', say: 'Masey Ferguson' }, { term: 'FIAT', say: 'Fiyat' }]));
        const aliases = new Map();
        const out = T.toLiveText('MASSEY FERGUSON 30 adet; New Holland TD5.110 ve T6.180; 5050E; 4 adet; TÜİK 2025; hp_min', { compiled, aliases });
        assert.equal(out, 'Masey Ferguson 30 adet; Nyu Holland te de 5 110 ve te 6 180; 5050 e; 4 adet; TÜİK 2025; hp_min');
        assert.equal(T.fromLiveName('masey ferguson', compiled), 'MASSEY FERGUSON');
        assert.equal(T.fromLiveName('Massey Ferguson', compiled), 'MASSEY FERGUSON', 'model asıl yazımı kullanırsa da tanınır');
        assert.equal(T.fromLiveName('Konya', compiled), 'Konya');
        assert.equal(T.fromLiveModel('te de 5 110', aliases), 'TD5.110');
        assert.equal(T.fromLiveModel('te 6 180', null), 'T6 180');
        assert.equal(T.fromLiveModel('ve 5', null), 've 5', 'gündelik sözcük kod sayılmaz');
        assert.equal(T.fromLiveModel('5050', null), '5050');
        assert.equal(T.fromLiveText('Nyu Holland te de 5 110 fiyatı ne kadar? Masey Ferguson', { compiled, aliases }),
            'NEW HOLLAND TD5.110 fiyatı ne kadar? MASSEY FERGUSON');
        assert.equal(T.toLiveText('MASSEY FERGUSON', { lang: 'en', compiled }), 'MASSEY FERGUSON');
    });

    it('marka adları yazıldığı gibi Türkçe okunur, İngilizce söyleniş taklit edilmez', () => {
        const guide = live.pronunciationGuide([{ term: 'MASSEY FERGUSON', say: 'Masey Ferguson' }]);
        assert.match(guide, /exactly as it is written/);
        assert.match(guide, /never imitate the English pronunciation/);
        assert.match(guide, /Masey Ferguson/);
        assert.doesNotMatch(guide, /Mesi|Fırgısın/);
        const sql = fs.readFileSync(path.join(__dirname, '../database/migrations/018_ai_pronunciation_massey.sql'), 'utf8');
        assert.match(sql, /SET say = 'Masey Ferguson'/);
        assert.match(sql, /is_seed = true/, 'yalnız başlangıç kaydı');
        assert.match(sql, /say = 'Mesi Fırgısın'/, 'panelden değiştirilmiş okunuşa dokunulmaz');
    });

    it('İngilizce söylenişi taklit eden başlangıç okunuşları yazıldığı gibi Türkçe olur', () => {
        const sql = fs.readFileSync(path.join(__dirname, '../database/migrations/019_ai_pronunciation_as_written.sql'), 'utf8');
        for (const [term, oldSay, newSay] of [['NEW HOLLAND', 'Nyu Holland', 'Nev Holland'], ['JOHN DEERE', 'Con Dir', 'Jon Dere'],
            ['CASE IH', 'Keys Ay Eyç', 'Kase ı he'], ['McCORMICK', 'Mek Kormik', 'Mak Kormik'], ['LS TRAKTÖR', 'El Es Traktör', 'Le Se Traktör'], ['IH', 'Ay Eyç', 'ı he']]) {
            assert.ok(sql.includes(`('${term}', '${oldSay}', '${newSay}')`), term);
        }
        assert.match(sql, /p\.is_seed = true/, 'yalnız başlangıç kaydı');
        assert.match(sql, /p\.say = v\.old_say/, 'panelden değiştirilmiş okunuşa dokunulmaz');
        assert.doesNotMatch(sql, /'DEUTZ'|'FENDT'|'MF'/, 'İngilizce taklidi olmayanlar değişmez');
        const { compileLexicon, fromLiveName } = require('../src/lib/tr-speech');
        const compiled = compileLexicon([{ term: 'NEW HOLLAND', say: 'Nev Holland' }, { term: 'JOHN DEERE', say: 'Jon Dere' }]);
        assert.equal(fromLiveName('Nev Holland', compiled), 'NEW HOLLAND');
        assert.equal(fromLiveName('John Deere', compiled), 'JOHN DEERE');
        assert.match(live.pronunciationGuide([{ term: 'NEW HOLLAND', say: 'Nev Holland' }, { term: 'JOHN DEERE', say: 'Jon Dere' }]), /Nev Holland, Jon Dere/);
    });

    it('bekleme sözleri: kısa, Türkçe, iki türde', () => {
        const items = live.fillerTexts('tr');
        assert.ok(items.filter(i => i.kind === 'start').length >= 2);
        assert.ok(items.some(i => i.kind === 'wait'));
        assert.ok(items.every(i => i.text.length < 40));
        assert.ok(live.fillerTexts('xx').length, 'bilinmeyen dilde Türkçe');
    });

    it('veri sonucundaki marka ve model kodlarının okunuşu çıkarılır, metnin kendisi değişmez', () => {
        const text = 'Geçen ay NEW HOLLAND TD5.110 245 adet, New Holland T6.180 ve MF 240 öne çıktı; 5050E de var. TÜİK 2025, 120 HP.';
        const hints = speechHints(text, { compiled: compileLexicon(LEX) });
        const map = Object.fromEntries(hints);
        assert.equal(map['NEW HOLLAND'], 'Nyu Holland');
        assert.equal(map['TD5.110'], 'te de beş yüz on');
        assert.equal(map['T6.180'], 'te altı yüz seksen');
        assert.equal(map['MF'], 'Me Fe');
        assert.equal(map['5050E'], 'beş bin elli e');
        assert.equal(hints.filter(([w]) => /new holland/i.test(w)).length, 1, 'tekrar eklenmez');
        assert.ok(!hints.some(([w]) => /TÜİK|2025|120/.test(w)));
        assert.deepEqual(speechHints(text, { lang: 'en', compiled: compileLexicon(LEX) }), []);
        const out = live.withSpeechHints(text, hints);
        assert.ok(out.startsWith(text));
        assert.match(out, /Sesli okunuş: NEW HOLLAND = "Nyu Holland"/);
        assert.equal(live.withSpeechHints('sade', []), 'sade');
    });
});

describe('Canlı görüşme rotaları (sahte jeton, DB gerektirmez)', () => {
    const registerVoiceAssistant = require('../src/routes/voice-assistant');
    const routes = {};
    const fakeApp = {};
    for (const m of ['get', 'post', 'put', 'delete']) fakeApp[m] = (p, ...h) => { routes[`${m.toUpperCase()} ${p}`] = h[h.length - 1]; };
    const noop = (req, res, next) => next();
    let runtime;
    const tokens = [];
    const usage = [];
    const asked = [];
    const salesCalls = [];
    const ttsCalls = [];
    let ttsFail = false;
    let latestCalls = 0;
    let tokenImpl = async (key, model) => { tokens.push({ key, model }); return { token: 'auth_tokens/t1', expiresAt: 'x' }; };
    registerVoiceAssistant(fakeApp, {
        pool: { query: async () => ({ rows: [] }) },
        authMiddleware: noop, requireFeature: () => noop, requireAiQuota: () => noop,
        recordAiUsage: async (uid, feature, model) => { usage.push({ uid, feature, model }); },
        resolveAssistantQuestion: async (q, sid) => { asked.push({ q, sid }); return { ok: true, answer: q.includes('marka') ? 'NEW HOLLAND TD5.110 öne çıktı.' : 'Geçen ay 1.234 adet.' }; },
        getLatestSalesPeriod: async () => { latestCalls++; return { maxYear: 2026, maxMonth: 11 }; }, legacyEngineKeySet: false,
        salesQuery: { run: async (args, latest) => { salesCalls.push({ args, latest }); return { text: 'MASSEY FERGUSON TD5.110 30 adet.' }; } },
        speakGemini: async (o, text) => { ttsCalls.push({ voice: o.voice, text }); if (ttsFail) throw new Error('tts yok'); return { audio: Buffer.from('RIFF' + text), mime: 'audio/wav' }; },
        aiSettingsStore: { getRuntime: async () => runtime, getAdminView: async () => ({}), validatePatch: () => ({ patch: {} }), save: async () => [] },
        pronunciationStore: { compiled: async () => require('../src/lib/tr-speech').compileLexicon([{ term: 'NEW HOLLAND', say: 'Nyu Holland' }, { term: 'MASSEY FERGUSON', say: 'Masey Ferguson' }]) },
        createLiveToken: (key, model) => tokenImpl(key, model),
        env: {}
    });
    const call = async (key, req) => {
        const res = { statusCode: 200, body: undefined,
            status(c) { this.statusCode = c; return this; }, set() { return this; },
            json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
        await routes[key]({ ip: '127.0.0.1', body: {}, query: {}, ...req }, res);
        return res;
    };
    const KEY = 'test-only-gemini-key-ROUTE';
    const base = () => ({
        configured: true, enabled: true, provider: 'gemini', model: 'gemini-2.5-flash', apiKey: KEY, webSearch: false,
        sttMode: 'browser', ttsMode: 'gemini', ttsVoice: 'alloy', dailyLimit: 0, persona: '',
        geminiTts: { key: KEY, model: 'm', voice: 'Sulafat', pace: 'normal', style: '' }
    });

    it('ayarlar canlı görüşmenin açık olduğunu bildirir, anahtarı göstermez', async () => {
        runtime = base();
        const cfg = await call('GET /api/voice/config', { user: { id: 3 } });
        assert.equal(cfg.body.live, true);
        assert.ok(!JSON.stringify(cfg.body).includes(KEY));
        runtime = { ...base(), geminiTts: { key: '' } };
        assert.equal((await call('GET /api/voice/config', { user: { id: 3 } })).body.live, false);
    });

    it('Gemini anahtarı yoksa oturum 409 döner (istemci eski yönteme geçer)', async () => {
        runtime = { ...base(), geminiTts: { key: '' } };
        const r = await call('POST /api/voice/live/session', { user: { id: 3 }, body: { lang: 'tr' } });
        assert.equal(r.statusCode, 409);
    });

    it('oturum jeton ve ayar döner; anahtar istemciye gitmez; ikinci model istenebilir', async () => {
        runtime = base();
        const r = await call('POST /api/voice/live/session', { user: { id: 3 }, body: { lang: 'tr' } });
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
        assert.equal(r.body.token, 'auth_tokens/t1');
        assert.match(r.body.ws_url, /^wss:\/\/generativelanguage\.googleapis\.com\//);
        assert.equal(r.body.setup.model, `models/${live.DEFAULT_LIVE_MODELS[0]}`);
        assert.equal(r.body.has_fallback, true);
        assert.ok(r.body.greeting && r.body.silence_note);
        assert.ok(!JSON.stringify(r.body).includes(KEY));
        assert.equal(tokens[tokens.length - 1].key, KEY);
        assert.equal(usage[usage.length - 1].feature, 'voice_assistant');

        const second = await call('POST /api/voice/live/session', { user: { id: 3 }, body: { lang: 'tr', model_index: 1 } });
        assert.equal(second.body.model, live.DEFAULT_LIVE_MODELS[1]);
        assert.equal(second.body.has_fallback, false);

        // Oturum sürdürmede kullanım yeniden sayılmaz; tuhaf tanıtıcı yok sayılır.
        const n = usage.length;
        const resumed = await call('POST /api/voice/live/session', { user: { id: 3 }, body: { lang: 'tr', resume_handle: 'h-123' } });
        assert.equal(resumed.body.setup.sessionResumption.handle, 'h-123');
        assert.equal(usage.length, n);
        const odd = await call('POST /api/voice/live/session', { user: { id: 3 }, body: { lang: 'tr', resume_handle: 'a b<script>' } });
        assert.deepEqual(odd.body.setup.sessionResumption, {});
    });

    it('jeton alınamazsa 502 ve sade mesaj; yöneticiye Google durumu da gösterilir', async () => {
        runtime = base();
        tokenImpl = async () => { const e = new Error('x'); e.status = 403; e.detail = 'denied'; throw e; };
        const r = await call('POST /api/voice/live/session', { user: { id: 3, role: 'user' }, body: {} });
        assert.equal(r.statusCode, 502);
        assert.equal(r.body.error, 'Canlı görüşme şu an başlatılamadı.');
        const a = await call('POST /api/voice/live/session', { user: { id: 1, role: 'admin' }, body: {} });
        assert.match(a.body.error, /Google 403/);
        tokenImpl = async (key, model) => { tokens.push({ key, model }); return { token: 'auth_tokens/t1', expiresAt: 'x' }; };
    });

    it('veri aracı kullanıcının kendi oturumunda sorgu yapar; bilinmeyen araç reddedilir', async () => {
        runtime = base();
        const r = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_app_data', args: { question: '  Geçen ay   kaç traktör satıldı? ' } } });
        assert.equal(r.statusCode, 200);
        assert.equal(r.body.result, 'Geçen ay 1.234 adet.');
        assert.deepEqual(asked[asked.length - 1], { q: 'Geçen ay kaç traktör satıldı?', sid: 'voice:9' });
        // Sonuçtaki marka ve model adları Türkçe yazımla gider (model İngilizce yazımı görmez)
        const named = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_app_data', args: { question: 'En çok satan marka' }, lang: 'tr' } });
        assert.equal(named.body.result, 'Nyu Holland te de 5 110 öne çıktı.');
        // Model bu yazımla geri sorarsa asıl adlarla sorulur
        await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_app_data', args: { question: 'Nyu Holland te de 5 110 kaç adet' }, lang: 'tr' } });
        assert.equal(asked[asked.length - 1].q, 'NEW HOLLAND TD5.110 kaç adet');
        const enRes = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_app_data', args: { question: 'En çok satan marka' }, lang: 'en' } });
        assert.equal(enRes.body.result, 'NEW HOLLAND TD5.110 öne çıktı.');
        const sess = await call('POST /api/voice/live/session', { user: { id: 9 }, body: { lang: 'tr' } });
        const sys = sess.body.setup.systemInstruction.parts[0].text;
        assert.match(sys, /Nyu Holland/);
        const sales = sess.body.setup.tools[0].functionDeclarations.find(d => d.name === 'query_sales');
        assert.ok(sales, 'satış aracı ayarda');
        assert.doesNotMatch(JSON.stringify(sess.body.setup), /Massey|MASSEY|New Holland|NEW HOLLAND/);
        const bad = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'rm_rf', args: {} } });
        assert.equal(bad.statusCode, 400);
    });

    it('satış aracı: Türkçe yazımlı marka/model asıl ada çevrilir, sonuç Türkçe yazımla döner, dönem önbellekte', async () => {
        runtime = base();
        const before = latestCalls;
        const r = await call('POST /api/voice/live/tool', { user: { id: 12 }, body: { name: 'query_sales', lang: 'tr',
            args: { brands: ['Masey Ferguson', 'Nyu Holland'], model: 'te de 5 110', hp_min: 90, hp_max: 110 } } });
        assert.equal(r.statusCode, 200);
        assert.equal(r.body.result, 'Masey Ferguson te de 5 110 30 adet.');
        assert.ok(Number.isFinite(r.body.elapsed_ms));
        const last = salesCalls[salesCalls.length - 1];
        assert.deepEqual(last.args.brands, ['MASSEY FERGUSON', 'NEW HOLLAND']);
        assert.equal(last.args.model, 'TD5 110', 'harf adları koda çevrilir (veritabanı noktayı yok sayar)');
        assert.equal(last.args.hp_min, 90);
        // Bu kullanıcıya bir kez "TD5.110" gönderildi: artık aynen geri çevrilir
        await call('POST /api/voice/live/tool', { user: { id: 12 }, body: { name: 'query_sales', lang: 'tr', args: { model: 'te de 5 110' } } });
        assert.equal(salesCalls[salesCalls.length - 1].args.model, 'TD5.110');
        assert.deepEqual(last.latest, { year: 2026, month: 11 }, 'sunucunun iki dönem biçimi de okunur');
        await call('POST /api/voice/live/tool', { user: { id: 12 }, body: { name: 'query_sales', lang: 'tr', args: {} } });
        assert.ok(latestCalls - before <= 1, 'en son dönem her soruda yeniden sorgulanmaz');
    });

    it('bekleme sözleri modelle aynı sesle bir kez üretilir; hata olursa boş liste döner', async () => {
        runtime = base();
        const n = ttsCalls.length;
        const r = await call('GET /api/voice/live/fillers', { user: { id: 3 }, query: { lang: 'tr' } });
        assert.equal(r.statusCode, 200);
        assert.ok(r.body.items.length >= 3);
        assert.ok(r.body.items.every(i => (i.kind === 'start' || i.kind === 'wait') && i.audio && i.mime === 'audio/wav'));
        assert.ok(ttsCalls.slice(n).every(c => c.voice === 'Sulafat'));
        const made = ttsCalls.length;
        await call('GET /api/voice/live/fillers', { user: { id: 4 }, query: { lang: 'tr' } });
        assert.equal(ttsCalls.length, made, 'ikinci istekte yeniden seslendirilmez');
        ttsFail = true;
        const bad = await call('GET /api/voice/live/fillers', { user: { id: 3 }, query: { lang: 'en' } });
        assert.deepEqual(bad.body.items, []);
        ttsFail = false;
        runtime = { ...base(), geminiTts: { key: '' } };
        assert.deepEqual((await call('GET /api/voice/live/fillers', { user: { id: 3 }, query: {} })).body.items, []);
    });
});

describe('Canlı görüşme tarayıcı yardımcıları', () => {
    it('48 kHz sesi 16 kHz 16 bit parçalara indirir', () => {
        const down = VL.createDownsampler(48000, 16000);
        const out = down(new Float32Array(480).fill(0.5));
        assert.equal(out.length, 160);
        assert.ok(Math.abs(out[0] - Math.round(0.5 * 0x7fff)) <= 1);
        // Kesirli oran (44,1 kHz) parçalar arasında kaymadan sürer
        const d2 = VL.createDownsampler(44100, 16000);
        let total = 0;
        for (let i = 0; i < 10; i++) total += d2(new Float32Array(441)).length;
        assert.ok(Math.abs(total - 1600) <= 1, String(total));
        // Taşma kırpılır
        assert.equal(VL.createDownsampler(16000, 16000)(new Float32Array([2, -2]))[1], -32768);
    });

    it('PCM base64 gidiş-dönüş küçük sonlu ve doğru ölçekte', () => {
        const pcm = new Int16Array([0, 16384, -16384, 32767, -32768]);
        const b64 = VL.int16ToBase64(pcm);
        assert.equal(Buffer.from(b64, 'base64').readInt16LE(2), 16384);
        const f = VL.base64ToFloat32(b64);
        assert.equal(f.length, 5);
        assert.equal(f[1], 0.5);
        assert.equal(f[4], -1);
        assert.ok(VL.rmsOfInt16(pcm) > 0.5);
    });

    it('sunucu iletisini sıralı olaylara çevirir (metin ya da ikili çerçeve)', () => {
        const msg = {
            serverContent: {
                interrupted: true,
                inputTranscription: { text: 'merhaba' },
                modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAA=' } }, { text: 'düşünce' }] },
                outputTranscription: { text: 'Selam' },
                turnComplete: true
            }
        };
        const ev = VL.parseServerMessage(JSON.stringify(msg));
        assert.deepEqual(ev.map(e => e.type), ['interrupted', 'inputText', 'audio', 'outputText', 'turnComplete']);
        assert.equal(ev[2].rate, 24000);
        const bin = new TextEncoder().encode(JSON.stringify({ setupComplete: {} })).buffer;
        assert.deepEqual(VL.parseServerMessage(bin), [{ type: 'setup' }]);
        const tc = VL.parseServerMessage({ toolCall: { functionCalls: [{ id: '1', name: 'query_app_data', args: { question: 'q' } }, { name: 'eksik' }] } });
        assert.equal(tc[0].calls.length, 1);
        assert.deepEqual(VL.parseServerMessage({ sessionResumptionUpdate: { newHandle: 'h', resumable: true } }), [{ type: 'resume', handle: 'h' }]);
        assert.deepEqual(VL.parseServerMessage({ sessionResumptionUpdate: { newHandle: 'h', resumable: false } }), []);
        assert.deepEqual(VL.parseServerMessage('bozuk{'), []);
    });

    it('istemci iletileri canlı API biçiminde', () => {
        const a = JSON.parse(VL.audioMessage(new Int16Array([1, 2])));
        assert.equal(a.realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
        assert.equal(JSON.parse(VL.textMessage('x')).realtimeInput.text, 'x');
        const t = JSON.parse(VL.toolResponseMessage([{ id: '1', name: 'query_app_data', response: { result: 'r' } }]));
        assert.equal(t.toolResponse.functionResponses[0].response.result, 'r');
    });
});

describe('Canlı görüşme sayfası', () => {
    const PUBLIC = path.join(__dirname, '..', 'public');
    const read = f => fs.readFileSync(path.join(PUBLIC, f), 'utf8');
    it('betikler uygulamadan önce yüklenir, ses akışı izinli adrese gider', () => {
        const html = read('index.html');
        assert.ok(html.indexOf('voice-live.js') > 0 && html.indexOf('voice-live.js') < html.indexOf('app_v3.js'));
        assert.match(read('voice-live-worklet.js'), /registerProcessor\('pcm-capture'/);
        const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
        assert.match(server, /connectSrc:[^\n]*wss:\/\/generativelanguage\.googleapis\.com/);
    });
    it('görüşme ekranında büyük "Görüşmeyi bitir" düğmesi ve kısa, büyük durum yazıları var', () => {
        const app = read('app_v3.js');
        assert.match(app, /voice-call__hangup[^\n]*Görüşmeyi bitir/);
        const block = app.slice(app.indexOf('const VOICE_LIVE_TEXT'), app.indexOf('function voiceLiveUi'));
        const texts = Array.from(block.matchAll(/\['\w+', '([^']+)'\]/g)).map(m => m[1]);
        assert.ok(texts.includes('Dinliyorum') && texts.includes('Düşünüyorum') && texts.includes('Konuşuyorum'));
        for (const t of texts) assert.ok(t.length <= 14, `durum yazısı kısa olmalı: ${t}`);
        assert.match(app, /idle: 'Dokunun ve konuşun'/);
        assert.match(app, />Mikrofon açık</);
        // Telefonda okunacak büyüklük: en az 26 piksel
        const css = read('style.css');
        const rule = css.slice(css.lastIndexOf('.is-call .voice-call__status {'));
        assert.match(rule, /font-size: clamp\(2[6-9]px|font-size: clamp\([3-9]\dpx/);
    });
});

// Tarayıcı olmadan görüşme akışı: sahte WebSocket ve ses bağlamıyla baştan sona.
describe('Canlı görüşme akışı (sahte tarayıcı)', () => {
    function fakeEnv() {
        const sockets = [];
        class FakeWS {
            constructor(url) { this.url = url; this.readyState = 0; this.sent = []; sockets.push(this); setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 0); }
            send(s) { this.sent.push(JSON.parse(s)); }
            close() { if (this.readyState === 3) return; this.readyState = 3; this.closedByClient = true; setTimeout(() => this.onclose && this.onclose({}), 0); }
            serverSends(obj) { this.onmessage({ data: JSON.stringify(obj) }); }
            drop() { this.readyState = 3; this.onclose({}); }
        }
        const sources = [];
        const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } });
        class FakeCtx {
            constructor() { this.sampleRate = 48000; this.currentTime = 0; this.state = 'running'; this.destination = {}; this.closed = false; }
            resume() { return Promise.resolve(); }
            close() { this.closed = true; return Promise.resolve(); }
            createGain() { return node(); }
            createAnalyser() { return { ...node(), fftSize: 0, getByteTimeDomainData(a) { a.fill(128); } }; }
            createMediaStreamSource() { return node(); }
            createScriptProcessor() { const p = node(); this.proc = p; return p; }
            createBuffer(ch, len, rate) { const d = new Float32Array(len); return { duration: len / rate, getChannelData: () => d }; }
            createBufferSource() { const s = { ...node(), started: false, stopped: false, start(at) { this.started = true; this.at = at; }, stop() { this.stopped = true; } }; sources.push(s); return s; }
            decodeAudioData(buf) { return Promise.resolve({ duration: 1.2, filler: Buffer.from(buf).toString('latin1') }); }
        }
        const track = { stopped: false, stop() { this.stopped = true; } };
        const saved = { window: global.window, navigator: global.navigator, WebSocket: global.WebSocket };
        global.window = { AudioContext: FakeCtx };
        Object.defineProperty(global, 'navigator', { value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } }, configurable: true, writable: true });
        global.WebSocket = FakeWS;
        const restore = () => {
            global.window = saved.window;
            Object.defineProperty(global, 'navigator', { value: saved.navigator, configurable: true, writable: true });
            global.WebSocket = saved.WebSocket;
        };
        return { sockets, sources, track, restore };
    }
    const tick = () => new Promise(r => setTimeout(r, 5));

    it('karşılar, konuşur, dinler, veri sorar, koparsa sürdürür, bitince her şeyi kapatır', async () => {
        const env = fakeEnv();
        try {
            const states = [];
            const reqs = [];
            const tools = [];
            let ended = null;
            const sess = VL.createLiveSession({
                requestSession: async (idx, handle) => {
                    reqs.push({ idx, handle });
                    return { token: 'auth_tokens/a', ws_url: 'wss://example.invalid/ws', setup: { model: 'models/m' }, has_fallback: true, greeting: 'G', silence_note: 'S' };
                },
                runTool: async (name, args) => { tools.push({ name, args }); return 'sonuç'; },
                onState: st => states.push(st),
                onEnd: r => { ended = r; }
            });
            await sess.start();
            await tick();
            const ws = env.sockets[0];
            assert.match(ws.url, /\?access_token=auth_tokens%2Fa$/);
            assert.deepEqual(ws.sent[0], { setup: { model: 'models/m' } });
            ws.serverSends({ setupComplete: {} });
            assert.equal(ws.sent[1].realtimeInput.text, 'G', 'açılışta karşılama istenir');
            assert.equal(sess.state, 'thinking');
            // Mikrofon sesi akar
            env.sources.length = 0;
            ws.serverSends({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: VL.int16ToBase64(new Int16Array(2400)) } }] } } });
            assert.equal(sess.state, 'speaking');
            assert.equal(env.sources.length, 1);
            ws.serverSends({ serverContent: { turnComplete: true } });
            assert.equal(sess.state, 'speaking', 'ses bitene kadar konuşuyor');
            env.sources[0].onended();
            assert.equal(sess.state, 'listening');
            // Söze girme: çalan ses durur
            ws.serverSends({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: VL.int16ToBase64(new Int16Array(2400)) } }] } } });
            ws.serverSends({ serverContent: { interrupted: true } });
            assert.equal(env.sources[1].stopped, true);
            assert.equal(sess.state, 'hearing');
            // Veri aracı
            ws.serverSends({ toolCall: { functionCalls: [{ id: 'c1', name: 'query_app_data', args: { question: 'q' } }] } });
            assert.equal(sess.state, 'tool');
            await tick();
            const resp = ws.sent.find(m => m.toolResponse);
            assert.equal(resp.toolResponse.functionResponses[0].id, 'c1');
            assert.equal(resp.toolResponse.functionResponses[0].response.result, 'sonuç');
            assert.deepEqual(tools[0], { name: 'query_app_data', args: { question: 'q' } });
            // Bağlantı koparsa tanıtıcıyla sürdürülür, karşılama tekrarlanmaz
            ws.serverSends({ sessionResumptionUpdate: { newHandle: 'H1', resumable: true } });
            ws.drop();
            assert.equal(sess.state, 'reconnecting');
            await tick();
            assert.deepEqual(reqs[1], { idx: 0, handle: 'H1' });
            const ws2 = env.sockets[1];
            ws2.serverSends({ setupComplete: {} });
            assert.equal(sess.state, 'listening');
            assert.ok(!ws2.sent.some(m => m.realtimeInput && m.realtimeInput.text === 'G'));
            // Bitir
            sess.stop();
            assert.equal(sess.state, 'ended');
            assert.equal(env.track.stopped, true);
            assert.ok(ws2.sent.some(m => m.realtimeInput && m.realtimeInput.audioStreamEnd));
            assert.equal(ws2.closedByClient, true);
            await tick();
            assert.equal(ended, null, 'kullanıcı bitirince hata bildirilmez');
        } finally { env.restore(); }
    });

    it('model veri beklerken sessiz kalmaz: araç çağrılınca bekleme sözü çalar, cevap arkasından gelir', async () => {
        const env = fakeEnv();
        try {
            const metrics = [];
            let release = () => {};
            var sess = VL.createLiveSession({
                requestSession: async () => ({ token: 't', ws_url: 'wss://x.invalid', setup: {}, has_fallback: false }),
                loadFillers: async () => [
                    { kind: 'start', audio: Buffer.from('A1').toString('base64') },
                    { kind: 'start', audio: Buffer.from('A2').toString('base64') },
                    { kind: 'wait', audio: Buffer.from('W1').toString('base64') },
                    { kind: 'kötü', audio: 'x' }
                ],
                runTool: () => new Promise(r => { release = r; }),
                onMetrics: m => metrics.push(m)
            });
            await sess.start();
            await tick();
            const ws = env.sockets[0];
            ws.serverSends({ setupComplete: {} });
            assert.equal(sess.state, 'listening');
            // Kullanıcı soruyor (modelin duyduğu metin gelir), model hemen araç çağırıyor
            ws.serverSends({ serverContent: { inputTranscription: { text: '90 ile 110 beygir arası satışlar' } } });
            assert.equal(sess.state, 'hearing');
            env.sources.length = 0;
            ws.serverSends({ toolCall: { functionCalls: [{ id: 'c1', name: 'query_sales', args: {} }] } });
            assert.equal(sess.state, 'tool');
            assert.equal(env.sources.length, 1, 'bekleme sözü hemen çalar');
            assert.match(env.sources[0].buffer.filler, /^A[12]$/);
            // Cevap gelince modelin sesi sözün arkasına sıralanır (üst üste binmez)
            release('sonuç');
            await tick();
            ws.serverSends({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: VL.int16ToBase64(new Int16Array(2400)) } }] } } });
            assert.equal(env.sources.length, 2);
            assert.ok(env.sources[1].at >= env.sources[0].at + 1.2 - 1e-9);
            assert.equal(metrics.length, 1);
            assert.equal(metrics[0].filler, true);
            // Model önce kendisi konuştuysa ikinci bir söz eklenmez
            ws.serverSends({ serverContent: { turnComplete: true } });
            env.sources.forEach(x => x.onended && x.onended());
            ws.serverSends({ serverContent: { inputTranscription: { text: 'Konya?' } } });
            ws.serverSends({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: VL.int16ToBase64(new Int16Array(240)) } }] } } });
            const n = env.sources.length;
            ws.serverSends({ toolCall: { functionCalls: [{ id: 'c2', name: 'query_sales', args: {} }] } });
            assert.equal(env.sources.length, n);
            release('x');
        } finally { sess.stop(); env.restore(); }
    });

    it('görseli kapatmak gibi anında biten araçta bekleme sözü çalmaz', async () => {
        const env = fakeEnv();
        try {
            const ran = [];
            var sess = VL.createLiveSession({
                requestSession: async () => ({ token: 't', ws_url: 'wss://x.invalid', setup: {}, has_fallback: false }),
                loadFillers: async () => [{ kind: 'start', audio: Buffer.from('A1').toString('base64') }, { kind: 'wait', audio: Buffer.from('W1').toString('base64') }],
                runTool: async name => { ran.push(name); return 'Görsel kapatıldı.'; },
                isQuickTool: name => name === 'hide_visual'
            });
            await sess.start();
            await tick();
            const ws = env.sockets[0];
            ws.serverSends({ setupComplete: {} });
            ws.serverSends({ serverContent: { inputTranscription: { text: 'kapat şunu' } } });
            env.sources.length = 0;
            ws.serverSends({ toolCall: { functionCalls: [{ id: 'h1', name: 'hide_visual', args: {} }] } });
            assert.equal(env.sources.length, 0, 'bekleme sözü yok');
            await tick();
            assert.deepEqual(ran, ['hide_visual']);
            const resp = ws.sent.find(m => m.toolResponse);
            assert.equal(resp.toolResponse.functionResponses[0].response.result, 'Görsel kapatıldı.');
            ws.serverSends({ toolCall: { functionCalls: [{ id: 'q1', name: 'query_sales', args: {} }] } });
            assert.equal(env.sources.length, 1, 'veri sorgusunda söz yine çalar');
        } finally { sess.stop(); env.restore(); }
    });

    it('ilk model bağlanmazsa ikinci model denenir; o da olmazsa eski yönteme dönmek için bildirir', async () => {
        const env = fakeEnv();
        try {
            const reqs = [];
            let ended = null;
            const sess = VL.createLiveSession({
                requestSession: async idx => { reqs.push(idx); return { token: 't', ws_url: 'wss://x.invalid', setup: {}, has_fallback: idx === 0 }; },
                runTool: async () => '',
                onEnd: r => { ended = r; }
            });
            await sess.start();
            await tick();
            env.sockets[0].drop();
            await tick();
            assert.deepEqual(reqs, [0, 1]);
            env.sockets[1].drop();
            await tick();
            assert.equal(ended, 'connect');
            assert.equal(env.track.stopped, true);
        } finally { env.restore(); }
    });

    it('mikrofon izni yoksa nedenini bildirir', async () => {
        const env = fakeEnv();
        try {
            global.navigator.mediaDevices.getUserMedia = async () => { const e = new Error('no'); e.name = 'NotAllowedError'; throw e; };
            let ended = null;
            const sess = VL.createLiveSession({ requestSession: async () => null, runTool: async () => '', onEnd: (r, e) => { ended = { r, name: e && e.name }; } });
            await sess.start();
            assert.deepEqual(ended, { r: 'mic', name: 'NotAllowedError' });
        } finally { env.restore(); }
    });
});
