'use strict';
// Sesli asistan: ayar şifreleme/doğrulama yardımcıları (DB gerektirmez) ve uçların yetki, doğrulama,
// temel mod (anahtarsız) ve yönetim paneli anahtar maskesi davranışı (DB gerektirir).
// Hiçbir test gerçek bir sağlayıcıya istek göndermez: anahtar girilen durumda asistan kapalı tutulur.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, SKIP_DB, SKIP_REASON } = require('./helpers');
const { encrypt, decrypt, validateBaseUrl, redactSecrets, createAiSettingsStore, minimaxOrigin } = require('../src/lib/ai-settings');
const { speakMinimax, ProviderError, runChat, stripThink } = require('../src/lib/ai-providers');
const { toSpeechText, buildSystemPrompt } = require('../src/lib/voice-text');

describe('ai-settings yardımcıları', () => {
    it('şifreleme gidiş-dönüş çalışır, her seferinde farklı çıktı üretir, bozuk veri null döner', () => {
        const a = encrypt('sk-test-1234567890');
        const b = encrypt('sk-test-1234567890');
        assert.notEqual(a, b);
        assert.ok(!a.includes('sk-test'));
        assert.equal(decrypt(a), 'sk-test-1234567890');
        assert.equal(decrypt('bozuk.veri.burada'), null);
        assert.equal(decrypt(a.slice(0, -4) + 'AAAA'), null);
        assert.equal(decrypt(''), null);
    });

    it('uç nokta adresi yalnızca herkese açık https adreslerini kabul eder', () => {
        assert.ok(validateBaseUrl('https://api.example.com/v1'));
        for (const bad of ['http://api.example.com/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://10.0.0.5/v1',
            'https://user:pw@api.example.com', 'https://db.internal/v1', 'ftp://x.com', 'nonsense', '']) {
            assert.equal(validateBaseUrl(bad), null, bad);
        }
    });

    it('hata ayrıntılarında anahtar benzeri metinler gizlenir', () => {
        const out = redactSecrets('Incorrect API key provided: sk-proj-abcdefghijklmnop and Bearer abcdefghijkl');
        assert.ok(!out.includes('abcdefghijklmnop'));
        assert.ok(!out.includes('Bearer abcdefghijkl'));
    });

    it('validatePatch: geçersiz değerleri reddeder, boş anahtar mevcut anahtarı korur', () => {
        const store = createAiSettingsStore({ query: async () => ({ rows: [] }) });
        assert.ok(store.validatePatch({ provider: 'yok' }).error);
        assert.ok(store.validatePatch({ enabled: 'evet' }).error);
        assert.ok(store.validatePatch({ daily_limit: -1 }).error);
        assert.ok(store.validatePatch({ daily_limit: 1.5 }).error);
        assert.ok(store.validatePatch({ model: 'gpt 5; drop' }).error);
        assert.ok(store.validatePatch({ api_key: 'kısa' }).error);
        assert.ok(store.validatePatch({ api_key: 'iki parça anahtar 12345' }).error);
        assert.ok(store.validatePatch({ persona: 'x'.repeat(2001) }).error);
        const ok = store.validatePatch({ enabled: true, provider: 'anthropic', model: 'claude-sonnet-5-5', api_key: '', daily_limit: 0 });
        assert.equal(ok.error, undefined);
        assert.equal(ok.patch.api_key, undefined);
        assert.equal(ok.patch.provider, 'anthropic');
    });
});

describe('sesli asistan metin yardımcıları', () => {
    it('sesli okumaya uygun düz metin üretir', () => {
        const s = toSpeechText('## Başlık\n**Kalın** metin [kaynak](https://example.com/x) ve `kod`');
        assert.ok(!/[#*`[\]]/.test(s), s);
        assert.ok(!s.includes('https://'), s);
        assert.ok(s.includes('Kalın'));
    });

    it('sistem talimatı seçilen dili ve operatör notunu içerir', () => {
        assert.match(buildSystemPrompt('en', null, ''), /English/);
        assert.match(buildSystemPrompt('zh', null, ''), /Chinese/);
        assert.match(buildSystemPrompt('tr', null, 'Fiyat tavsiyesi verme'), /Fiyat tavsiyesi verme/);
    });
});

describe('MiniMax seslendirme ayarları', () => {
    const FAKE = 'test-only-minimax-key-ABCD1234';
    const OWN = 'test-only-minimax-own-EFGH5678';
    const storeWith = row => createAiSettingsStore({ query: async () => ({ rows: [row] }) });
    const base = { id: 1, enabled: true, model: 'MiniMax-M3.1-Flash', web_search: false, stt_mode: 'browser', tts_voice: 'alloy', daily_limit: 50, persona: '' };

    it('yalnızca MiniMax alan adlarını MiniMax olarak tanır', () => {
        assert.equal(minimaxOrigin('https://api.minimax.io/v1'), 'https://api.minimax.io');
        assert.equal(minimaxOrigin('https://api-uw.minimax.io/v1'), 'https://api-uw.minimax.io');
        assert.equal(minimaxOrigin('https://api.minimaxi.com/v1'), 'https://api.minimaxi.com');
        for (const bad of ['https://api.minimax.io.evil.com/v1', 'https://evilminimax.io/v1', 'http://api.minimax.io/v1', 'https://api.groq.com/openai/v1', '', null]) {
            assert.equal(minimaxOrigin(bad), null, String(bad));
        }
    });

    it('ana sağlayıcı MiniMax ise ana anahtar ve kayıtlı adresin bölgesi kullanılır', async () => {
        const cfg = await storeWith({ ...base, provider: 'openai_compatible', base_url: 'https://api.minimaxi.com/v1', api_key_enc: encrypt(FAKE), tts_mode: 'minimax', minimax_voice_en: 'English_Graceful_Lady' }).getRuntime();
        assert.equal(cfg.configured, true);
        assert.equal(cfg.ttsMode, 'minimax');
        assert.equal(cfg.minimaxTts.key, FAKE);
        assert.equal(cfg.minimaxTts.host, 'https://api.minimaxi.com');
        assert.equal(cfg.minimaxTts.model, 'speech-2.8-turbo');
        assert.deepEqual(cfg.minimaxTts.voices, { tr: 'Turkish_CalmWoman', en: 'English_Graceful_Lady', zh: 'Chinese (Mandarin)_Mature_Woman' });
    });

    it('ayrı anahtar varsa o ve seçilen bölge kullanılır; anahtar yoksa tarayıcı sesine düşer', async () => {
        const own = await storeWith({ ...base, provider: 'openai', api_key_enc: encrypt(FAKE), tts_mode: 'minimax', minimax_api_key_enc: encrypt(OWN), minimax_region: 'china', minimax_tts_model: 'speech-2.8-hd' }).getRuntime();
        assert.equal(own.ttsMode, 'minimax');
        assert.equal(own.minimaxTts.key, OWN);
        assert.equal(own.minimaxTts.host, 'https://api.minimaxi.com');
        assert.equal(own.minimaxTts.model, 'speech-2.8-hd');
        const none = await storeWith({ ...base, provider: 'openai_compatible', base_url: 'https://api.groq.com/openai/v1', api_key_enc: encrypt(FAKE), tts_mode: 'minimax' }).getRuntime();
        assert.equal(none.ttsMode, 'browser');
        assert.equal(none.minimaxTts.key, null);
    });

    it('yönetim görünümü MiniMax anahtarını yalnızca maskeli gösterir', async () => {
        const view = await storeWith({ ...base, provider: 'openai_compatible', base_url: 'https://api.minimax.io/v1', api_key_enc: encrypt(FAKE), api_key_last4: '1234', tts_mode: 'minimax', minimax_api_key_enc: encrypt(OWN), minimax_api_key_last4: '5678' }).getAdminView();
        assert.ok(!JSON.stringify(view).includes(OWN));
        assert.equal(view.minimax_api_key_masked, '••••5678');
        assert.equal(view.minimax_main_key_usable, true);
    });

    it('OpenAI ses anahtarı ana anahtarla aynıysa ve sağlayıcı OpenAI değilse yönetim görünümü uyarır', async () => {
        const same = await storeWith({ ...base, provider: 'openai_compatible', base_url: 'https://api.minimax.io/v1', api_key_enc: encrypt(FAKE), voice_api_key_enc: encrypt(FAKE), stt_mode: 'openai', tts_mode: 'minimax' }).getAdminView();
        assert.equal(same.voice_key_same_as_main, true);
        assert.ok(!JSON.stringify(same).includes(FAKE));
        const differ = await storeWith({ ...base, provider: 'openai_compatible', base_url: 'https://api.minimax.io/v1', api_key_enc: encrypt(FAKE), voice_api_key_enc: encrypt(OWN), stt_mode: 'openai' }).getAdminView();
        assert.equal(differ.voice_key_same_as_main, false);
        const openaiMain = await storeWith({ ...base, provider: 'openai', api_key_enc: encrypt(FAKE), voice_api_key_enc: encrypt(FAKE), stt_mode: 'openai' }).getAdminView();
        assert.equal(openaiMain.voice_key_same_as_main, false);
    });

    it('validatePatch MiniMax alanlarını doğrular', () => {
        const store = createAiSettingsStore({ query: async () => ({ rows: [] }) });
        assert.ok(store.validatePatch({ tts_mode: 'minimax' }).patch);
        assert.ok(store.validatePatch({ minimax_tts_model: 'speech-9' }).error);
        assert.ok(store.validatePatch({ minimax_region: 'mars' }).error);
        assert.ok(store.validatePatch({ minimax_voice_tr: '<script>' }).error);
        assert.ok(store.validatePatch({ minimax_api_key: 'kısa' }).error);
        const ok = store.validatePatch({ minimax_voice_zh: 'Chinese (Mandarin)_Warm_Girl', minimax_voice_tr: '', minimax_api_key: OWN, minimax_region: 'global' });
        assert.equal(ok.patch.minimax_voice_zh, 'Chinese (Mandarin)_Warm_Girl');
        assert.equal(ok.patch.minimax_voice_tr, 'Turkish_CalmWoman');
        assert.equal(ok.patch.minimax_api_key, OWN);
        assert.equal(store.validatePatch({ clear_minimax_api_key: true }).patch.minimax_api_key, null);
    });

    it('speakMinimax isteği doğru kurar ve hex sesi çözer (sahte sağlayıcı)', async () => {
        let call;
        const fakeFetch = async (url, init) => {
            call = { url, init, body: JSON.parse(init.body) };
            return { ok: true, status: 200, text: async () => JSON.stringify({ data: { audio: Buffer.from('ID3-mp3').toString('hex'), status: 2 }, extra_info: { usage_characters: 9 }, base_resp: { status_code: 0, status_msg: 'success' } }) };
        };
        const r = await speakMinimax({ key: FAKE, host: 'https://api.minimax.io', model: 'speech-2.8-turbo', voiceId: 'Turkish_CalmWoman', lang: 'tr' }, 'Merhaba.', fakeFetch);
        assert.equal(call.url, 'https://api.minimax.io/v1/t2a_v2');
        assert.equal(call.init.headers.Authorization, 'Bearer ' + FAKE);
        assert.equal(call.body.model, 'speech-2.8-turbo');
        assert.equal(call.body.voice_setting.voice_id, 'Turkish_CalmWoman');
        assert.equal(call.body.language_boost, 'Turkish');
        assert.equal(call.body.audio_setting.format, 'mp3');
        assert.equal(call.body.stream, false);
        assert.equal(r.audio.toString(), 'ID3-mp3');
        assert.equal(r.characters, 9);
    });

    it('speakMinimax sağlayıcı hatalarını anahtarı sızdırmadan bildirir', async () => {
        const reply = obj => async () => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) });
        const opts = { key: FAKE, host: 'https://api.minimax.io', model: 'speech-2.8-turbo', voiceId: 'x', lang: 'en' };
        await assert.rejects(speakMinimax(opts, 'hi', reply({ base_resp: { status_code: 1004, status_msg: 'invalid api key ' + FAKE } })),
            err => err instanceof ProviderError && err.status === 401 && !String(err.detail).includes(FAKE));
        await assert.rejects(speakMinimax(opts, 'hi', reply({ base_resp: { status_code: 1002, status_msg: 'rate limit' } })), err => err.status === 429);
        await assert.rejects(speakMinimax(opts, 'hi', reply({ data: null, base_resp: { status_code: 0 } })), err => err.status === 502);
        await assert.rejects(speakMinimax(opts, 'hi', reply({ data: { audio: 'zz-not-hex' }, base_resp: { status_code: 0 } })), err => err.status === 502);
        await assert.rejects(speakMinimax(opts, 'hi', async () => ({ ok: false, status: 401, text: async () => 'unauthorized' })), err => err.status === 401);
    });
});

describe('MiniMax sohbet çağrısı (sahte yanıtlar, ağ yok)', () => {
    const FAKE = 'test-only-minimax-chat-key-QRST9876';
    const cfg = { provider: 'openai_compatible', model: 'MiniMax-M3.1-Flash', baseUrl: 'https://api.minimax.io/v1', apiKey: FAKE };
    const ok = json => ({ ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) });
    const recorder = replies => {
        const bodies = [];
        const impl = async (url, init) => { bodies.push({ url, body: JSON.parse(init.body), headers: init.headers }); return replies.shift(); };
        return { bodies, impl };
    };

    it('MiniMax için düşünce derinliği düşük, sınır geniş ve düşünce ayrı alanda istenir; düşünce sese gitmez', async () => {
        const { bodies, impl } = recorder([ok({ model: 'MiniMax-M3.1-Flash', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '<think>kullanıcı selam veriyor</think>Merhaba, nasıl yardımcı olabilirim?' } }], usage: { prompt_tokens: 5, completion_tokens: 9 }, base_resp: { status_code: 0, status_msg: '' } })]);
        const r = await runChat(cfg, { system: 's', userText: 'Selam' }, impl);
        assert.equal(r.text, 'Merhaba, nasıl yardımcı olabilirim?');
        assert.equal(bodies[0].url, 'https://api.minimax.io/v1/chat/completions');
        assert.equal(bodies[0].body.reasoning_effort, 'low');
        assert.equal(bodies[0].body.reasoning_split, true);
        assert.ok(bodies[0].body.max_completion_tokens >= 4000);
        assert.equal(bodies[0].body.max_tokens, undefined);
    });

    it('araç turunda asistan mesajı düşünce alanlarıyla birlikte geri gönderilir', async () => {
        const call = { id: 'call_1', type: 'function', function: { name: 'query_app_data', arguments: '{"question":"2025 en çok satan marka"}' } };
        const { bodies, impl } = recorder([
            ok({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: '', reasoning_content: 'veriye bakmalıyım', reasoning_details: [{ type: 'reasoning.text', text: 'veriye bakmalıyım' }], tool_calls: [call] } }], base_resp: { status_code: 0 } }),
            ok({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '2025 yılında en çok satan marka New Holland oldu.', reasoning_content: 'cevap hazır' } }], base_resp: { status_code: 0 } })
        ]);
        const asked = [];
        const tools = [{ name: 'query_app_data', description: 'd', parameters: { type: 'object', properties: { question: { type: 'string' } } }, run: async a => { asked.push(a.question); return 'New Holland 1. sırada'; } }];
        const r = await runChat(cfg, { system: 's', userText: 'En çok satan marka?', tools }, impl);
        assert.equal(r.text, '2025 yılında en çok satan marka New Holland oldu.');
        assert.deepEqual(asked, ['2025 en çok satan marka']);
        assert.ok(r.toolsUsed.has('query_app_data'));
        assert.equal(bodies[0].body.tools[0].function.name, 'query_app_data');
        const second = bodies[1].body.messages;
        const assistant = second[second.length - 2];
        assert.equal(assistant.role, 'assistant');
        assert.equal(assistant.reasoning_content, 'veriye bakmalıyım');
        assert.deepEqual(assistant.reasoning_details, [{ type: 'reasoning.text', text: 'veriye bakmalıyım' }]);
        assert.deepEqual(assistant.tool_calls, [call]);
        assert.deepEqual(second[second.length - 1], { role: 'tool', tool_call_id: 'call_1', content: 'New Holland 1. sırada' });
    });

    it('HTTP 200 ile gelen MiniMax hata kodu sağlayıcı hatasına çevrilir ve anahtar sızmaz', async () => {
        const { impl } = recorder([ok({ id: 'x', choices: null, base_resp: { status_code: 1004, status_msg: 'authorization failed ' + FAKE } })]);
        await assert.rejects(runChat(cfg, { system: 's', userText: 'Selam' }, impl), err => {
            assert.ok(err instanceof ProviderError);
            assert.equal(err.status, 401);
            assert.match(err.detail, /MiniMax 1004: authorization failed/);
            assert.ok(!err.detail.includes(FAKE));
            return true;
        });
        const bal = recorder([ok({ base_resp: { status_code: 1008, status_msg: 'insufficient balance' } })]);
        await assert.rejects(runChat(cfg, { system: 's', userText: 'Selam' }, bal.impl), err => err.status === 402 && /insufficient balance/.test(err.detail));
    });

    it('model yalnızca düşünüp sınıra takılırsa nedeni açıkça bildirilir', async () => {
        const { impl } = recorder([ok({ choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '<think>uzun uzun düşünüyorum', reasoning_content: '...' } }], base_resp: { status_code: 0 } })]);
        await assert.rejects(runChat(cfg, { system: 's', userText: 'Selam' }, impl), err => err.status === 502 && /finish_reason=length/.test(err.detail));
    });

    it('sağlayıcı hata gövdesindeki anahtar gizlenir; MiniMax dışı uyumlu sağlayıcılara MiniMax parametreleri gönderilmez', async () => {
        const bad = async () => ({ ok: false, status: 400, text: async () => '{"error":{"message":"invalid param, key ' + FAKE + '"}}' });
        await assert.rejects(runChat(cfg, { system: 's', userText: 'Selam' }, bad), err => err.status === 400 && /invalid param/.test(err.detail) && !err.detail.includes(FAKE));
        const { bodies, impl } = recorder([ok({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Tamam' } }] })]);
        await runChat({ ...cfg, baseUrl: 'https://api.groq.com/openai/v1', model: 'llama' }, { system: 's', userText: 'Selam' }, impl);
        assert.equal(bodies[0].body.reasoning_effort, undefined);
        assert.equal(bodies[0].body.reasoning_split, undefined);
        assert.ok(bodies[0].body.max_tokens >= 1500);
    });

    it('düşünce etiketleri yalnızca konuşulacak metinden çıkarılır', () => {
        assert.equal(stripThink('<think>a</think>Cevap'), 'Cevap');
        assert.equal(stripThink('düşünce sonu</think>Cevap'), 'Cevap');
        assert.equal(stripThink('Cevap<think>yarım kaldı'), 'Cevap');
        assert.equal(stripThink('<think>sadece düşünce'), '');
        assert.equal(stripThink('Düz cevap'), 'Düz cevap');
    });
});

describe('MiniMax seslendirme rotaları (sahte sağlayıcı, DB gerektirmez)', () => {
    const FAKE = 'test-only-minimax-key-ABCD1234';
    const registerVoiceAssistant = require('../src/routes/voice-assistant');
    const routes = {};
    const fakeApp = {};
    for (const m of ['get', 'post', 'put', 'delete']) fakeApp[m] = (path, ...handlers) => { routes[`${m.toUpperCase()} ${path}`] = handlers[handlers.length - 1]; };
    const noop = (req, res, next) => next();
    let runtime;
    const spoken = [];
    const heard = [];
    let speakImpl = async (opts, text) => { spoken.push({ opts, text }); return { audio: Buffer.from('ID3-fake'), characters: text.length }; };
    const chatOk = async () => ({ text: 'Merhaba, size yardımcı olabilirim.', model: 'MiniMax-M3.1-Flash', usage: { input: 1, output: 1 }, toolsUsed: new Set(), refused: false });
    let chatImpl = chatOk;
    registerVoiceAssistant(fakeApp, {
        pool: { query: async () => ({ rows: [] }) },
        authMiddleware: noop, requireFeature: () => noop, requireAiQuota: () => noop,
        recordAiUsage: async () => {}, resolveAssistantQuestion: async () => ({ ok: true, answer: 'veri' }),
        getLatestSalesPeriod: async () => null, legacyEngineKeySet: false,
        aiSettingsStore: { getRuntime: async () => runtime, getAdminView: async () => ({}), validatePatch: () => ({ patch: {} }), save: async () => [] },
        runChat: (cfg, params) => chatImpl(cfg, params),
        speakMinimax: (opts, text) => speakImpl(opts, text),
        transcribeGemini: async (opts, audio, mime, lang) => { heard.push({ opts, audio: audio.toString(), mime, lang }); return 'Kim önde?'; }
    });
    const call = async (key, req) => {
        const res = { statusCode: 200, headers: {}, body: undefined,
            status(c) { this.statusCode = c; return this; },
            set(k, v) { this.headers[k.toLowerCase()] = v; return this; },
            json(b) { this.body = b; return this; },
            send(b) { this.body = b; return this; } };
        await routes[key]({ ip: '127.0.0.1', body: {}, ...req }, res);
        return res;
    };
    const mmRuntime = () => ({
        configured: true, enabled: true, provider: 'openai_compatible', model: 'MiniMax-M3.1-Flash', baseUrl: 'https://api.minimax.io/v1',
        apiKey: FAKE, webSearch: false, sttMode: 'browser', ttsMode: 'minimax', ttsVoice: 'alloy', dailyLimit: 0, persona: '',
        minimaxTts: { key: FAKE, host: 'https://api.minimax.io', model: 'speech-2.8-turbo', voices: { tr: 'Turkish_CalmWoman', en: 'English_CalmWoman', zh: 'Chinese (Mandarin)_Mature_Woman' } }
    });

    it('MiniMax seçiliyken istemciye sunucu sesi bildirilir ve cevap cevabın dilindeki sesle okunur', async () => {
        runtime = mmRuntime();
        const cfg = await call('GET /api/voice/config', { user: { id: 7 } });
        assert.equal(cfg.body.tts, 'server');
        assert.ok(!JSON.stringify(cfg.body).includes(FAKE));
        const ask = await call('POST /api/voice/ask', { user: { id: 7 }, voiceText: 'Hello', voiceLang: 'en' });
        assert.equal(ask.statusCode, 200, JSON.stringify(ask.body));
        const id = ask.body.answer_id;
        const sp = await call('POST /api/voice/speak', { user: { id: 7 }, body: { answer_id: id } });
        assert.equal(sp.statusCode, 200);
        assert.equal(sp.headers['content-type'], 'audio/mpeg');
        assert.equal(sp.body.toString(), 'ID3-fake');
        const last = spoken[spoken.length - 1];
        assert.equal(last.opts.voiceId, 'English_CalmWoman');
        assert.equal(last.opts.lang, 'en');
        assert.equal(last.opts.host, 'https://api.minimax.io');
        assert.equal(last.text, 'Merhaba, size yardımcı olabilirim.');
        // Başka kullanıcı bu cevabı seslendiremez.
        assert.equal((await call('POST /api/voice/speak', { user: { id: 8 }, body: { answer_id: id } })).statusCode, 404);
    });

    it('OpenAI ses anahtarı yokken Gemini anahtarı varsa konuşma sunucuda Gemini ile yazıya çevrilir', async () => {
        runtime = { ...mmRuntime(), geminiTts: { key: 'test-only-gemini-key-QRST', model: 'm', voice: 'Sulafat', pace: 'normal', style: '' } };
        const cfg = await call('GET /api/voice/config', { user: { id: 7 } });
        assert.equal(cfg.body.stt, 'server');
        assert.ok(!JSON.stringify(cfg.body).includes('test-only-gemini-key'));
        const tr = await call('POST /api/voice/transcribe', { user: { id: 7 }, voiceAudio: Buffer.from('ses'), voiceMime: 'audio/ogg', voiceLang: 'tr' });
        assert.equal(tr.statusCode, 200, JSON.stringify(tr.body));
        assert.equal(tr.body.text, 'Kim önde?');
        const last = heard[heard.length - 1];
        assert.equal(last.opts.key, 'test-only-gemini-key-QRST');
        assert.equal(last.audio, 'ses');
        assert.equal(last.mime, 'audio/ogg');
        // Ne OpenAI ne Gemini anahtarı varsa sunucu tanıması kapalıdır.
        runtime = mmRuntime();
        assert.equal((await call('GET /api/voice/config', { user: { id: 7 } })).body.stt, 'browser');
        assert.equal((await call('POST /api/voice/transcribe', { user: { id: 7 }, voiceAudio: Buffer.from('ses'), voiceMime: 'audio/ogg', voiceLang: 'tr' })).statusCode, 409);
    });

    it('cevap parçalara bölünür, ilk parça cevapla birlikte hazırlanır ve parça parça seslendirilir', async () => {
        runtime = mmRuntime();
        const long = 'Geçen ay en çok satan marka New Holland oldu. Toplam bin iki yüz adet satıldı. İkinci sırada Türk Fiat var. İsterseniz il bazında da bakabilirim.';
        chatImpl = async () => ({ text: long, model: 'm', usage: { input: 1, output: 1 }, toolsUsed: new Set(), refused: false });
        const before = spoken.length;
        const ask = await call('POST /api/voice/ask', { user: { id: 11 }, voiceText: 'Kim önde?', voiceLang: 'en', body: { speak: true } });
        chatImpl = chatOk;
        assert.equal(ask.statusCode, 200, JSON.stringify(ask.body));
        const parts = ask.body.speech_parts;
        assert.ok(Array.isArray(parts) && parts.length === 2, JSON.stringify(parts));
        assert.equal(parts[0], 'Geçen ay en çok satan marka New Holland oldu.');
        assert.equal(parts.join(' '), long);
        assert.equal(spoken.length, before + 1); // ilk parça hemen hazırlanmaya başladı
        const id = ask.body.answer_id;
        const p0 = await call('POST /api/voice/speak', { user: { id: 11 }, body: { answer_id: id, part: 0 } });
        assert.equal(p0.statusCode, 200);
        assert.equal(spoken.length, before + 1); // hazırlanan ses kullanıldı, ikinci çağrı yok
        const p1 = await call('POST /api/voice/speak', { user: { id: 11 }, body: { answer_id: id, part: 1 } });
        assert.equal(p1.statusCode, 200);
        assert.equal(spoken[spoken.length - 1].text, parts[1]);
        assert.equal((await call('POST /api/voice/speak', { user: { id: 11 }, body: { answer_id: id, part: 2 } })).statusCode, 400);
        assert.equal((await call('POST /api/voice/speak', { user: { id: 11 }, body: { answer_id: id, part: 'x' } })).statusCode, 400);
        assert.equal((await call('POST /api/voice/speak', { user: { id: 12 }, body: { answer_id: id, part: 1 } })).statusCode, 404);
        // speak bayrağı yoksa önceden seslendirme yapılmaz
        const n = spoken.length;
        await call('POST /api/voice/ask', { user: { id: 11 }, voiceText: 'Selam', voiceLang: 'tr' });
        assert.equal(spoken.length, n);
    });

    it('MiniMax hata verirse 502 döner (istemci tarayıcı sesine geçer) ve anahtar yanıtta yer almaz', async () => {
        runtime = mmRuntime();
        const ask = await call('POST /api/voice/ask', { user: { id: 9 }, voiceText: 'Selam', voiceLang: 'tr' });
        speakImpl = async () => { throw new ProviderError(401, 'invalid key ' + FAKE); };
        const sp = await call('POST /api/voice/speak', { user: { id: 9 }, body: { answer_id: ask.body.answer_id } });
        assert.equal(sp.statusCode, 502);
        assert.ok(!JSON.stringify(sp.body).includes(FAKE));
        speakImpl = async (opts, text) => { spoken.push({ opts, text }); return { audio: Buffer.from('ID3-fake'), characters: text.length }; };
    });

    it('yönetim ses denemesi: anahtar yoksa 400, varsa seçilen dilde örnek cümle seslendirilir', async () => {
        runtime = { ...mmRuntime(), minimaxTts: { key: null, host: null, model: 'speech-2.8-turbo', voices: {} } };
        assert.equal((await call('POST /api/admin/console/ai-settings/test-voice', { user: { id: 1 }, body: { lang: 'tr' } })).statusCode, 400);
        runtime = mmRuntime();
        const r = await call('POST /api/admin/console/ai-settings/test-voice', { user: { id: 1 }, body: { lang: 'zh' } });
        assert.equal(r.statusCode, 200);
        assert.equal(r.headers['content-type'], 'audio/mpeg');
        assert.equal(spoken[spoken.length - 1].opts.voiceId, 'Chinese (Mandarin)_Mature_Woman');
        assert.equal(spoken[spoken.length - 1].opts.lang, 'zh');
    });

    it('sağlayıcı hatasında müşteri genel mesajı, yönetici sağlayıcının asıl hatasını görür; anahtar hiçbirinde yok', async () => {
        runtime = mmRuntime();
        chatImpl = async () => { throw new ProviderError(400, 'invalid params, tool schema rejected ' + FAKE); };
        const cust = await call('POST /api/voice/ask', { user: { id: 21, role: 'user' }, voiceText: 'Selam', voiceLang: 'tr' });
        assert.equal(cust.statusCode, 502);
        assert.equal(cust.body.error, 'Asistan şu an yanıt veremiyor. Lütfen biraz sonra tekrar deneyin.');
        const adm = await call('POST /api/voice/ask', { user: { id: 22, role: 'admin' }, voiceText: 'Selam', voiceLang: 'tr' });
        assert.equal(adm.statusCode, 502);
        assert.match(adm.body.error, /Yönetici bilgisi: sağlayıcı 400: invalid params, tool schema rejected/);
        assert.ok(!JSON.stringify(adm.body).includes(FAKE));
        chatImpl = chatOk;
    });

    it('bağlantı denemesi araç tanımını da gönderir, boş yanıtı ve sağlayıcı hatasını açıkça bildirir', async () => {
        runtime = mmRuntime();
        let seen;
        chatImpl = async (cfg, params) => { seen = params; return { text: 'OK', model: 'MiniMax-M3.1-Flash', usage: {}, toolsUsed: new Set() }; };
        const good = await call('POST /api/admin/console/ai-settings/test', { user: { id: 1, role: 'admin' } });
        assert.equal(good.body.ok, true);
        assert.equal(seen.tools[0].name, 'query_app_data');
        chatImpl = async () => ({ text: '', model: 'MiniMax-M3.1-Flash', usage: {}, toolsUsed: new Set() });
        const empty = await call('POST /api/admin/console/ai-settings/test', { user: { id: 1, role: 'admin' } });
        assert.equal(empty.body.ok, false);
        assert.match(empty.body.error, /boş yanıt/);
        chatImpl = async () => { throw new ProviderError(401, 'MiniMax 1004: authorization failed ' + FAKE); };
        const bad = await call('POST /api/admin/console/ai-settings/test', { user: { id: 1, role: 'admin' } });
        assert.equal(bad.body.ok, false);
        assert.match(bad.body.error, /Sağlayıcı 401 döndü: MiniMax 1004: authorization failed/);
        assert.ok(!JSON.stringify(bad.body).includes(FAKE));
        chatImpl = chatOk;
    });
});

describe('sesli asistan uçları', { skip: SKIP_DB && SKIP_REASON }, () => {
    let s, planAi, planTextAi, planNo, admin, viewer;
    const FAKE_KEY = 'test-only-not-a-real-key-WXYZ9876';

    before(async () => {
        s = await startServer();
        const mk = async (slug, feats) => (await s.pool.query(
            `INSERT INTO subscription_plans (name, slug, price_monthly, plan_limits, feature_keys) VALUES ($1,$1,0,$2::jsonb,$3::jsonb) RETURNING id`,
            [slug, JSON.stringify({ ai_queries_monthly: 5 }), JSON.stringify(feats)])).rows[0].id;
        planAi = await mk('va-ai', ['ai_insights', 'voice_assistant']);
        planTextAi = await mk('va-text-ai', ['ai_insights', 'ai_insights_limited']);
        planNo = await mk('va-none', ['dashboard']);
        admin = await s.createUserWithToken({ role: 'admin' });
        viewer = await s.createUserWithToken({ role: 'admin' });
        await s.pool.query("UPDATE users SET staff_role = 'viewer' WHERE id = $1", [viewer.id]);
    });
    after(async () => { if (s) await s.stop(); });

    async function userOn(pid) {
        const u = await s.createUser({ role: 'brand_user' });
        await s.pool.query(`INSERT INTO subscriptions (user_id, plan_id, status, provider, current_period_start, current_period_end)
                            VALUES ($1,$2,'active','test',NOW(),NOW() + INTERVAL '30 days')`, [u.id, pid]);
        const res = await s.api('POST', '/api/auth/login', { body: { email: u.email, password: u.password } });
        return { ...u, token: res.json.token };
    }
    const ask = (u, body) => s.api('POST', '/api/voice/ask', { token: u.token, body });

    it('oturumsuz 401; AI özelliği olmayan pakette 402/403', async () => {
        assert.equal((await s.api('POST', '/api/voice/ask', { body: { text: 'merhaba' } })).status, 401);
        assert.equal((await s.api('GET', '/api/voice/config')).status, 401);
        const u = await userOn(planNo);
        const r = await ask(u, { text: 'merhaba' });
        assert.ok([402, 403].includes(r.status), String(r.status));
    });

    it('sesli sohbet yalnızca Enterprise: yazılı AI olan ama voice_assistant olmayan pakette 402', async () => {
        const u = await userOn(planTextAi);
        assert.equal((await ask(u, { text: 'merhaba' })).status, 402);
        assert.equal((await s.api('GET', '/api/voice/config', { token: u.token })).status, 402);
        assert.equal((await s.api('POST', '/api/voice/live/session', { token: u.token, body: {} })).status, 402);
    });

    it('doğrulama: metin olmayan / boş / çok uzun soru 400', async () => {
        const u = await userOn(planAi);
        for (const t of [undefined, 123, {}, '', '   ', 'a'.repeat(601)]) {
            assert.equal((await ask(u, { text: t })).status, 400, JSON.stringify(t));
        }
    });

    it('anahtar yokken temel modda çalışır ve mevcut veri asistanıyla cevap verir', async () => {
        const u = await userOn(planAi);
        const cfg = await s.api('GET', '/api/voice/config', { token: u.token });
        assert.equal(cfg.status, 200, cfg.text);
        assert.equal(cfg.json.mode, 'basic');
        assert.equal(cfg.json.stt, 'browser');
        assert.equal(cfg.json.tts, 'browser');
        const r = await ask(u, { text: '2024 yılında en çok satan marka hangisi?', lang: 'tr' });
        assert.equal(r.status, 200, r.text);
        assert.equal(typeof r.json.answer, 'string');
        assert.ok(r.json.answer.length > 0);
    });

    it('sunucu ses uçları kapalıyken 409, bilinmeyen cevap 404; hatalı ses 400', async () => {
        const u = await userOn(planAi);
        const tr = await s.api('POST', '/api/voice/transcribe', { token: u.token, body: { audio: 'AAAA', mime: 'audio/webm' } });
        assert.equal(tr.status, 409, tr.text);
        const bad = await s.api('POST', '/api/voice/transcribe', { token: u.token, body: { audio: '<script>', mime: 'audio/webm' } });
        assert.equal(bad.status, 400);
        const badMime = await s.api('POST', '/api/voice/transcribe', { token: u.token, body: { audio: 'AAAA', mime: 'text/html' } });
        assert.equal(badMime.status, 400);
        const sp = await s.api('POST', '/api/voice/speak', { token: u.token, body: { answer_id: 'a'.repeat(24) } });
        assert.equal(sp.status, 404);
        assert.equal((await s.api('DELETE', '/api/voice/history', { token: u.token })).status, 200);
    });

    it('yönetim paneli: yetkisiz 403; anahtar kaydedilir ama asla geri gösterilmez', async () => {
        const u = await userOn(planAi);
        assert.equal((await s.api('GET', '/api/admin/console/ai-settings', { token: u.token })).status, 403);
        assert.equal((await s.api('GET', '/api/admin/console/ai-settings', { token: viewer.token })).status, 403);
        assert.equal((await s.api('PUT', '/api/admin/console/ai-settings', { token: viewer.token, body: { enabled: true } })).status, 403);

        const g = await s.api('GET', '/api/admin/console/ai-settings', { token: admin.token });
        assert.equal(g.status, 200, g.text);
        assert.equal(g.json.settings.api_key_set, false);
        assert.ok(Array.isArray(g.json.catalog.providers));

        const bad = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { provider: 'yok' } });
        assert.equal(bad.status, 400);
        const noUrl = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { enabled: true, provider: 'openai_compatible', model: 'm1', base_url: '' } });
        assert.equal(noUrl.status, 400);

        // Asistan kapalı tutulur: test hiçbir sağlayıcıya istek göndermez.
        const put = await s.api('PUT', '/api/admin/console/ai-settings', {
            token: admin.token,
            body: { enabled: false, provider: 'openai', model: 'gpt-5-mini', api_key: FAKE_KEY, daily_limit: 7, persona: 'Kısa cevap ver' }
        });
        assert.equal(put.status, 200, put.text);
        assert.ok(!put.text.includes(FAKE_KEY));
        assert.equal(put.json.settings.api_key_set, true);
        assert.equal(put.json.settings.api_key_masked, '••••9876');
        assert.equal(put.json.settings.daily_limit, 7);

        const g2 = await s.api('GET', '/api/admin/console/ai-settings', { token: admin.token });
        assert.ok(!g2.text.includes(FAKE_KEY));
        const row = (await s.pool.query('SELECT api_key_enc FROM ai_settings WHERE id = 1')).rows[0];
        assert.ok(row.api_key_enc && !row.api_key_enc.includes(FAKE_KEY));

        const audit = await s.api('GET', '/api/admin/console/audit?action=ai_settings.update', { token: admin.token });
        assert.equal(audit.status, 200, audit.text);
        assert.ok(!audit.text.includes(FAKE_KEY));

        // Kapalıyken müşteriler temel modda kalır.
        const cfg = await s.api('GET', '/api/voice/config', { token: u.token });
        assert.equal(cfg.json.mode, 'basic');

        // Boş anahtar alanı mevcut anahtarı korur; silme seçeneği temizler.
        const keep = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { api_key: '', model: 'gpt-5' } });
        assert.equal(keep.json.settings.api_key_set, true);
        const clear = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { clear_api_key: true } });
        assert.equal(clear.json.settings.api_key_set, false);
        // MiniMax sesi: geçersiz değer 400; ayrı anahtar maskeli; ses denemesi yetki ister.
        assert.equal((await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { minimax_tts_model: 'speech-9' } })).status, 400);
        const mm = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { tts_mode: 'minimax', minimax_api_key: FAKE_KEY, minimax_voice_tr: 'Turkish_Trustworthyman' } });
        assert.equal(mm.status, 200, mm.text);
        assert.ok(!mm.text.includes(FAKE_KEY));
        assert.equal(mm.json.settings.minimax_api_key_masked, '••••9876');
        assert.equal(mm.json.settings.minimax_voice_tr, 'Turkish_Trustworthyman');
        const gm = await s.api('GET', '/api/admin/console/ai-settings', { token: admin.token });
        assert.ok(Array.isArray(gm.json.catalog.minimax_tts_models));
        assert.ok(!gm.text.includes(FAKE_KEY));
        assert.equal((await s.api('POST', '/api/admin/console/ai-settings/test-voice', { token: viewer.token, body: { lang: 'tr' } })).status, 403);
        const mmClear = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { clear_minimax_api_key: true, tts_mode: 'browser' } });
        assert.equal(mmClear.json.settings.minimax_api_key_set, false);

        // Google Gemini sesi: geçersiz değer 400; ayrı Google anahtarı maskeli ve asla geri gösterilmez.
        assert.equal((await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { gemini_voice: 'Yok' } })).status, 400);
        assert.equal((await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { gemini_pace: 'turbo' } })).status, 400);
        const gem = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { tts_mode: 'gemini', gemini_api_key: FAKE_KEY, gemini_voice: 'Kore', gemini_pace: 'slow', gemini_style: 'Sakin konuş' } });
        assert.equal(gem.status, 200, gem.text);
        assert.ok(!gem.text.includes(FAKE_KEY));
        assert.equal(gem.json.settings.gemini_api_key_masked, '••••9876');
        assert.equal(gem.json.settings.gemini_voice, 'Kore');
        assert.equal(gem.json.settings.gemini_pace, 'slow');
        const gcat = await s.api('GET', '/api/admin/console/ai-settings', { token: admin.token });
        assert.ok(gcat.json.catalog.gemini_voices.includes('Kore'));
        assert.ok(!gcat.text.includes(FAKE_KEY));
        const gClear = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { clear_gemini_api_key: true, tts_mode: 'browser' } });
        assert.equal(gClear.json.settings.gemini_api_key_set, false);
    });

    it('okunuş sözlüğü: başlangıç kayıtları var, yetki ister, ekle/çakışma/düzenle/sil ve önizleme çalışır', async () => {
        const u = await userOn(planAi);
        const P = '/api/admin/console/ai-pronunciations';
        assert.equal((await s.api('GET', P, { token: u.token })).status, 403);
        assert.equal((await s.api('POST', P, { token: viewer.token, body: { term: 'X', say: 'y' } })).status, 403);
        const list = await s.api('GET', P, { token: admin.token });
        assert.equal(list.status, 200, list.text);
        assert.ok(list.json.items.some(i => i.term === 'JOHN DEERE' && i.is_seed));
        assert.equal((await s.api('POST', P, { token: admin.token, body: { term: '', say: 'x' } })).status, 400);
        assert.equal((await s.api('POST', P, { token: admin.token, body: { term: '<b>', say: 'x' } })).status, 400);
        assert.equal((await s.api('POST', P, { token: admin.token, body: { term: 'john deere', say: 'x' } })).status, 409);
        const add = await s.api('POST', P, { token: admin.token, body: { term: 'TD5.110', say: 'Te De beş yüz on' } });
        assert.equal(add.status, 201, add.text);
        const id = add.json.item.id;
        const pv = await s.api('POST', P + '/preview', { token: admin.token, body: { text: 'TD5.110 ve 960-1000 HP' } });
        assert.equal(pv.status, 200, pv.text);
        assert.equal(pv.json.speech, 'Te De beş yüz on ve dokuz yüz altmış ile bin beygir gücü');
        const upd = await s.api('PUT', `${P}/${id}`, { token: admin.token, body: { say: 'Te De beş yüz on', enabled: false } });
        assert.equal(upd.status, 200, upd.text);
        assert.equal(upd.json.item.enabled, false);
        assert.equal((await s.api('PUT', `${P}/abc`, { token: admin.token, body: { say: 'x' } })).status, 400);
        assert.equal((await s.api('DELETE', `${P}/${id}`, { token: admin.token })).status, 200);
        assert.equal((await s.api('DELETE', `${P}/${id}`, { token: admin.token })).status, 404);
        const sug = await s.api('GET', P + '/suggestions', { token: admin.token });
        assert.equal(sug.status, 200, sug.text);
        assert.ok(Array.isArray(sug.json.items));
    });
});
