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
        assert.ok(s.realtimeInputConfig.automaticActivityDetection.silenceDurationMs >= 500);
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

    it('okunuş sözlüğü sistem talimatına girer; Türkçe dışı dillerde eklenmez', () => {
        const tr = live.buildLiveSetup({ model: 'm', lang: 'tr', queryTool: QUERY_TOOL, lexicon: LEX }).systemInstruction.parts[0].text;
        assert.match(tr, /NEW HOLLAND = "Nyu Holland"/);
        assert.match(tr, /JOHN DEERE = "Con Dir"/);
        assert.match(tr, /TD5 = "te de beş"/);
        const en = live.buildLiveSetup({ model: 'm', lang: 'en', queryTool: QUERY_TOOL, lexicon: LEX }).systemInstruction.parts[0].text;
        assert.doesNotMatch(en, /Nyu Holland/);
        // Sözlük boş ya da bozuksa yalnız genel kural kalır
        assert.match(live.pronunciationGuide(null), /Turkish letter names/);
        assert.equal(live.pronunciationGuide(Array(500).fill({ term: 'X1', say: 'iks bir' })).split('X1 =').length - 1, 200);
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
    let tokenImpl = async (key, model) => { tokens.push({ key, model }); return { token: 'auth_tokens/t1', expiresAt: 'x' }; };
    registerVoiceAssistant(fakeApp, {
        pool: { query: async () => ({ rows: [] }) },
        authMiddleware: noop, requireFeature: () => noop, requireAiQuota: () => noop,
        recordAiUsage: async (uid, feature, model) => { usage.push({ uid, feature, model }); },
        resolveAssistantQuestion: async (q, sid) => { asked.push({ q, sid }); return { ok: true, answer: q.includes('marka') ? 'NEW HOLLAND TD5.110 öne çıktı.' : 'Geçen ay 1.234 adet.' }; },
        getLatestSalesPeriod: async () => null, legacyEngineKeySet: false,
        aiSettingsStore: { getRuntime: async () => runtime, getAdminView: async () => ({}), validatePatch: () => ({ patch: {} }), save: async () => [] },
        pronunciationStore: { compiled: async () => require('../src/lib/tr-speech').compileLexicon([{ term: 'NEW HOLLAND', say: 'Nyu Holland' }]) },
        createLiveToken: (key, model) => tokenImpl(key, model),
        env: {}
    });
    const call = async (key, req) => {
        const res = { statusCode: 200, body: undefined,
            status(c) { this.statusCode = c; return this; }, set() { return this; },
            json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } };
        await routes[key]({ ip: '127.0.0.1', body: {}, ...req }, res);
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
        // Marka ve model adı geçen sonuca okunuş satırı eklenir; adların kendisi kalır
        const named = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_app_data', args: { question: 'En çok satan marka' }, lang: 'tr' } });
        assert.match(named.body.result, /^NEW HOLLAND TD5\.110 öne çıktı\./);
        assert.match(named.body.result, /Sesli okunuş: NEW HOLLAND = "Nyu Holland"; TD5\.110 = "te de beş yüz on"/);
        const enRes = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'query_app_data', args: { question: 'En çok satan marka' }, lang: 'en' } });
        assert.doesNotMatch(enRes.body.result, /Sesli okunuş/);
        const sess = await call('POST /api/voice/live/session', { user: { id: 9 }, body: { lang: 'tr' } });
        assert.match(sess.body.setup.systemInstruction.parts[0].text, /NEW HOLLAND = "Nyu Holland"/);
        const bad = await call('POST /api/voice/live/tool', { user: { id: 9 }, body: { name: 'rm_rf', args: {} } });
        assert.equal(bad.statusCode, 400);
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
            createBufferSource() { const s = { ...node(), started: false, stopped: false, start() { this.started = true; }, stop() { this.stopped = true; } }; sources.push(s); return s; }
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
