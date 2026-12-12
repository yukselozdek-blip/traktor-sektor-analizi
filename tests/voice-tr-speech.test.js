'use strict';
// Sesli asistan: Türkçe okunuş düzeltici, okunuş sözlüğü ve Google Gemini seslendirme (DB ve ağ gerektirmez).
// Hiçbir test gerçek bir sağlayıcıya istek göndermez; fetch sahte bir işlevle değiştirilir.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeTurkishSpeech, compileLexicon, integerToTurkish } = require('../src/lib/tr-speech');
const { createPronunciationStore, validateEntry } = require('../src/lib/pronunciations');
const { speakGemini, pcmToWav, ProviderError } = require('../src/lib/ai-providers');
const { createAiSettingsStore, encrypt, GEMINI_VOICES } = require('../src/lib/ai-settings');

const SEED = [
    { term: 'JOHN DEERE', say: 'Con Dir' }, { term: 'NEW HOLLAND', say: 'Nyu Holland' },
    { term: 'DEUTZ-FAHR', say: 'Doyç Far' }, { term: 'DEUTZ', say: 'Doyç' }, { term: 'MF', say: 'Me Fe' },
    { term: 'HP', say: 'beygir gücü' }, { term: '4WD', say: 'dört çeker' }, { term: 'TÜİK', say: 'Tüik' }
];
const say = (t, lex) => normalizeTurkishSpeech(t, { lang: 'tr', lexicon: lex || [] });

describe('Türkçe okunuş düzeltici', () => {
    it('sayıları Türkçe okur', () => {
        assert.equal(integerToTurkish('0'), 'sıfır');
        assert.equal(integerToTurkish('1000'), 'bin');
        assert.equal(integerToTurkish('1960'), 'bin dokuz yüz altmış');
        assert.equal(integerToTurkish('1250000'), 'bir milyon iki yüz elli bin');
        assert.equal(integerToTurkish('2026'), 'iki bin yirmi altı');
    });

    it('aralıkları "ile" ile okur, "960 bin" demez', () => {
        assert.equal(say('960-1000 HP arası', SEED), 'dokuz yüz altmış ile bin beygir gücü arası');
        assert.equal(say('960-1000 hp'), 'dokuz yüz altmış ile bin beygir gücü');
        assert.equal(say('2020–2025 yılları'), 'iki bin yirmi ile iki bin yirmi beş yılları');
        assert.equal(say('%10-15 pay'), 'yüzde on ile on beş pay');
    });

    it('binlik ve ondalık ayırıcıları, yüzdeyi ve birimleri okur', () => {
        assert.equal(say('12.450 adet ve %18,6 pay'), 'on iki bin dört yüz elli adet ve yüzde on sekiz virgül altı pay');
        assert.equal(say('1.250.000 TL, 120hp, 75 kW'), 'bir milyon iki yüz elli bin lira, yüz yirmi beygir gücü, yetmiş beş kilovat');
        assert.equal(say('1,2 milyon; 0,05'), 'bir virgül iki milyon; sıfır virgül sıfır beş');
        assert.equal(say('540 rpm'), 'beş yüz kırk devir');
        assert.equal(say('12+12 vites'), 'on iki artı on iki vites');
    });

    it('tarih, saat, sıra sayısı ve ek alan sayıları okur', () => {
        assert.equal(say('12.12.2026 saat 14:30'), 'on iki aralık iki bin yirmi altı saat on dört otuz');
        assert.equal(say('1. sırada'), 'birinci sırada');
        assert.equal(say("2025'te 960'tan fazla"), 'iki bin yirmi beşte dokuz yüz altmıştan fazla');
    });

    it('model kodlarını harf harf ve sayı olarak okur; kısaltma + yıl bozulmaz', () => {
        assert.equal(say('TD5.110 ve T6.180'), 'te de beş yüz on ve te altı yüz seksen');
        assert.equal(say('5050E ve 5D'), 'beş bin elli e ve beş de');
        assert.equal(say('TÜİK 2025', SEED), 'Tüik iki bin yirmi beş');
        assert.equal(say('A 2025'), 'A iki bin yirmi beş');
    });

    it('sözlük: en uzun terim önce, Türkçe büyük/küçük harf duyarsız, yalnızca tam kelime', () => {
        assert.equal(say('Deutz-Fahr ve Deutz', SEED), 'Doyç Far ve Doyç');
        assert.equal(say('john deere ve NEW HOLLAND', SEED), 'Con Dir ve Nyu Holland');
        assert.equal(say('MF 240 ve MFX', SEED), 'Me Fe iki yüz kırk ve MFX');
        assert.equal(say('4WD traktör', SEED), 'dört çeker traktör');
        // Noktalı terim düzenli ifade olarak yorumlanmaz.
        const dotted = say('TD5.110 ve TD5X110', [{ term: 'TD5.110', say: 'Te De beş yüz on' }]);
        assert.ok(dotted.startsWith('Te De beş yüz on ve '), dotted);
        assert.ok(!dotted.endsWith('Te De beş yüz on'), dotted);
        const lex = compileLexicon([{ term: 'İŞ', say: 'iş makinesi' }]);
        assert.equal(normalizeTurkishSpeech('iş günü', { lang: 'tr', compiled: lex }), 'iş makinesi günü');
        assert.equal(compileLexicon([]), null);
    });

    it('Türkçe dışındaki dillere dokunmaz', () => {
        assert.equal(normalizeTurkishSpeech('960-1000 HP', { lang: 'en' }), '960-1000 HP');
        assert.equal(normalizeTurkishSpeech('960-1000 HP', { lang: 'zh' }), '960-1000 HP');
    });

    it('etiket ve özel işaretleri temizler', () => {
        assert.equal(say('A & B <b>~5</b>'), 'A ve B b yaklaşık beş /b');
    });
});

describe('okunuş sözlüğü deposu', () => {
    it('validateEntry: boş, uzun ve izin verilmeyen karakterleri reddeder', () => {
        assert.ok(validateEntry({ term: '', say: 'x' }).error);
        assert.ok(validateEntry({ term: 'X', say: '' }).error);
        assert.ok(validateEntry({ term: 'a'.repeat(81), say: 'x' }).error);
        assert.ok(validateEntry({ term: '<script>', say: 'x' }).error);
        assert.ok(validateEntry({ term: 'X', say: 'x<y' }).error);
        assert.ok(validateEntry({ term: 'X', say: 'x', enabled: 'evet' }).error);
        assert.deepEqual(validateEntry({ term: '  Deutz-Fahr  ', say: ' Doyç  Far ' }).entry, { term: 'Deutz-Fahr', say: 'Doyç Far' });
        assert.deepEqual(validateEntry({ say: 'Fent' }, true).entry, { say: 'Fent' });
    });

    it('etkin kayıtları derler, önbellekler ve tablo yokken sözlüksüz çalışır', async () => {
        let calls = 0;
        const pool = { query: async () => { calls++; return { rows: [{ id: 1, term: 'FENDT', say: 'Fent', enabled: true }, { id: 2, term: 'CLAAS', say: 'Klas', enabled: false }] }; } };
        const store = createPronunciationStore(pool);
        const c = await store.compiled();
        assert.equal(normalizeTurkishSpeech('Fendt ve Claas', { lang: 'tr', compiled: c }), 'Fent ve Claas');
        await store.compiled();
        assert.equal(calls, 1);
        const missing = createPronunciationStore({ query: async () => { const e = new Error('yok'); e.code = '42P01'; throw e; } });
        assert.deepEqual(await missing.list(), []);
        assert.equal(await missing.compiled(), null);
    });

    it('aynı terim ikinci kez eklenemez (409 için conflict döner)', async () => {
        const pool = { query: async sql => {
            if (/COUNT/.test(sql)) return { rows: [{ c: 3 }] };
            const e = new Error('dup'); e.code = '23505'; throw e;
        } };
        const r = await createPronunciationStore(pool).create({ term: 'FENDT', say: 'Fent' }, 1);
        assert.equal(r.conflict, true);
    });
});

describe('Google Gemini seslendirme (sahte fetch)', () => {
    const FAKE = 'test-only-gemini-key-QRST5678';
    const wav = pcmToWav(Buffer.alloc(480), 24000);
    const okFetch = (seen, payload) => async (url, init) => {
        seen.push({ url, init, body: JSON.parse(init.body) });
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
    };

    it('doğru uç noktaya, başlıkta anahtarla, seçilen ses ve tarzla istek gönderir', async () => {
        const seen = [];
        const r = await speakGemini({ key: FAKE, model: 'gemini-3.8-flash-tts', voice: 'Kore', pace: 'slow', style: 'Sakin <konuş>' }, 'dokuz yüz altmış ile bin <short pause>',
            okFetch(seen, { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/wav', data: wav.toString('base64') } }] } }] }));
        assert.equal(seen[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-tts:generateContent');
        assert.equal(seen[0].init.headers['x-goog-api-key'], FAKE);
        assert.ok(!seen[0].url.includes(FAKE));
        const b = seen[0].body;
        assert.deepEqual(b.generationConfig.responseModalities, ['AUDIO']);
        assert.equal(b.generationConfig.speechConfig.voiceConfig.voice, 'Kore');
        const part = b.contents[0].parts[0];
        assert.ok(!/[<>]/.test(part.text));
        assert.match(part.speech_metadata.style, /slowly/);
        assert.match(part.speech_metadata.style, /Sakin/);
        assert.ok(!/[<>]/.test(part.speech_metadata.style));
        assert.equal(r.mime, 'audio/wav');
        assert.equal(r.audio.slice(0, 4).toString(), 'RIFF');
    });

    it('ham L16 PCM gelirse WAV başlığı ekler (örnekleme hızı mimeType\'tan)', async () => {
        const pcm = Buffer.alloc(100, 1);
        const r = await speakGemini({ key: FAKE, model: 'gemini-3.8-flash-tts', voice: 'Sulafat', pace: 'normal', style: '' }, 'merhaba',
            okFetch([], { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;codec=pcm;rate=16000', data: pcm.toString('base64') } }] } }] }));
        assert.equal(r.audio.slice(0, 4).toString(), 'RIFF');
        assert.equal(r.audio.readUInt32LE(24), 16000);
        assert.equal(r.audio.length, 144);
    });

    it('ses verisi yoksa nedeniyle ProviderError; HTTP hatasında anahtar ayrıntıda görünmez', async () => {
        await assert.rejects(speakGemini({ key: FAKE, model: 'm', voice: 'Kore' }, 'merhaba',
            okFetch([], { candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] })),
        e => e instanceof ProviderError && /SAFETY/.test(e.detail));
        await assert.rejects(speakGemini({ key: FAKE, model: 'm', voice: 'Kore' }, 'merhaba',
            async () => ({ ok: false, status: 400, text: async () => `API key not valid: ${FAKE}` })),
        e => e instanceof ProviderError && e.status === 400 && !String(e.detail).includes(FAKE));
        await assert.rejects(speakGemini({ key: FAKE, model: 'm', voice: 'Kore' }, '  ', okFetch([], {})), e => e.status === 400);
    });

    it('ayarlar: ana sağlayıcı Gemini ise aynı Google anahtarı sesi de karşılar; ayrı anahtar önceliklidir', async () => {
        const base = { enabled: true, model: 'gemini-2.5-flash', tts_mode: 'gemini', gemini_tts_model: 'gemini-3.8-flash-tts', gemini_voice: 'Kore', gemini_pace: 'fast', gemini_style: '' };
        const rt = async row => createAiSettingsStore({ query: async () => ({ rows: [row] }) }).getRuntime();
        const a = await rt({ ...base, provider: 'gemini', api_key_enc: encrypt('main-google-key-1234') });
        assert.equal(a.ttsMode, 'gemini');
        assert.equal(a.geminiTts.key, 'main-google-key-1234');
        assert.equal(a.geminiTts.voice, 'Kore');
        assert.equal(a.geminiTts.pace, 'fast');
        const b = await rt({ ...base, provider: 'openai', api_key_enc: encrypt('sk-openai-key-1234'), gemini_api_key_enc: encrypt('own-google-key-5678') });
        assert.equal(b.ttsMode, 'gemini');
        assert.equal(b.geminiTts.key, 'own-google-key-5678');
        const c = await rt({ ...base, provider: 'openai', api_key_enc: encrypt('sk-openai-key-1234') });
        assert.equal(c.ttsMode, 'browser');
        const d = await rt({ ...base, provider: 'gemini', api_key_enc: encrypt('main-google-key-1234'), gemini_voice: 'Bilinmeyen' });
        assert.equal(d.geminiTts.voice, GEMINI_VOICES[0]);
    });

    it('validatePatch: Gemini alanlarını doğrular, tarzdaki işaretleri temizler', () => {
        const store = createAiSettingsStore({ query: async () => ({ rows: [] }) });
        assert.ok(store.validatePatch({ tts_mode: 'gemini' }).patch);
        assert.ok(store.validatePatch({ gemini_voice: 'Yok' }).error);
        assert.ok(store.validatePatch({ gemini_tts_model: 'gemini-9' }).error);
        assert.ok(store.validatePatch({ gemini_pace: 'turbo' }).error);
        assert.ok(store.validatePatch({ gemini_style: 'x'.repeat(301) }).error);
        assert.equal(store.validatePatch({ gemini_style: ' Sakin <b>konuş</b> ' }).patch.gemini_style, 'Sakin b konuş /b');
        assert.equal(store.validatePatch({ gemini_api_key: 'AIza-test-only-key-9999' }).patch.gemini_api_key, 'AIza-test-only-key-9999');
        assert.equal(store.validatePatch({ clear_gemini_api_key: true }).patch.gemini_api_key, null);
    });
});

describe('ses rotaları: okunuş metni ve Gemini (sahte sağlayıcı, DB gerektirmez)', () => {
    const FAKE = 'test-only-gemini-key-QRST5678';
    const registerVoiceAssistant = require('../src/routes/voice-assistant');
    const routes = {};
    const fakeApp = {};
    for (const m of ['get', 'post', 'put', 'delete']) fakeApp[m] = (path, ...handlers) => { routes[`${m.toUpperCase()} ${path}`] = handlers[handlers.length - 1]; };
    const noop = (req, res, next) => next();
    let runtime;
    const spoken = [];
    let geminiImpl = async (opts, text) => { spoken.push({ opts, text }); return { audio: Buffer.from('RIFF-fake'), mime: 'audio/wav', characters: text.length }; };
    const lexRows = [{ id: 1, term: 'JOHN DEERE', say: 'Con Dir', enabled: true, is_seed: true }, { id: 2, term: 'HP', say: 'beygir gücü', enabled: true, is_seed: true }];
    const pool = { query: async sql => {
        if (/FROM ai_pronunciations/.test(sql)) return { rows: lexRows };
        if (/FROM tractor_models/.test(sql)) return { rows: [{ brand: 'John Deere', model: '6120M', qty: '50' }, { brand: 'Fendt', model: 'Vario', qty: '10' }, { brand: 'X', model: 'JOHN DEERE 5', qty: '1' }] };
        return { rows: [] };
    } };
    registerVoiceAssistant(fakeApp, {
        pool,
        authMiddleware: noop, requireFeature: () => noop, requireAiQuota: () => noop,
        recordAiUsage: async () => {}, resolveAssistantQuestion: async () => ({ ok: true, answer: 'veri' }),
        getLatestSalesPeriod: async () => null, legacyEngineKeySet: false,
        aiSettingsStore: { getRuntime: async () => runtime, getAdminView: async () => ({}), validatePatch: () => ({ patch: {} }), save: async () => [] },
        runChat: async () => ({ text: 'John Deere 960-1000 HP aralığında %18,6 pay aldı.', model: 'gemini-2.5-flash', usage: {}, toolsUsed: new Set(), refused: false }),
        speakMinimax: async () => { throw new Error('MiniMax çağrılmamalı'); },
        speakGemini: (opts, text) => geminiImpl(opts, text)
    });
    const call = async (key, req) => {
        const res = { statusCode: 200, headers: {}, body: undefined,
            status(c) { this.statusCode = c; return this; },
            set(k, v) { this.headers[k.toLowerCase()] = v; return this; },
            json(b) { this.body = b; return this; },
            send(b) { this.body = b; return this; } };
        await routes[key]({ ip: '127.0.0.1', body: {}, params: {}, ...req }, res);
        return res;
    };
    const gmRuntime = (over) => Object.assign({
        configured: true, enabled: true, provider: 'gemini', model: 'gemini-2.5-flash', baseUrl: '', apiKey: FAKE, voiceKey: null,
        webSearch: true, sttMode: 'browser', ttsMode: 'gemini', ttsVoice: 'alloy', dailyLimit: 0, persona: '',
        minimaxTts: { key: null, host: null, model: 'speech-2.8-turbo', voices: {} },
        geminiTts: { key: FAKE, model: 'gemini-3.8-flash-tts', voice: 'Sulafat', pace: 'normal', style: '' }
    }, over || {});

    it('cevapla birlikte düzeltilmiş okunuş metni döner; ekrandaki cevap değişmez', async () => {
        runtime = gmRuntime();
        const r = await call('POST /api/voice/ask', { user: { id: 31 }, voiceText: 'Selam', voiceLang: 'tr' });
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
        assert.equal(r.body.answer, 'John Deere 960-1000 HP aralığında %18,6 pay aldı.');
        assert.equal(r.body.speech, 'Con Dir dokuz yüz altmış ile bin beygir gücü aralığında yüzde on sekiz virgül altı pay aldı.');
        const en = await call('POST /api/voice/ask', { user: { id: 31 }, voiceText: 'Hi', voiceLang: 'en' });
        assert.equal(en.body.speech, en.body.answer);
    });

    it('Gemini seçiliyken sunucu sesi bildirilir; düzeltilmiş metin WAV olarak seslendirilir', async () => {
        runtime = gmRuntime();
        const cfg = await call('GET /api/voice/config', { user: { id: 32 } });
        assert.equal(cfg.body.tts, 'server');
        assert.ok(!JSON.stringify(cfg.body).includes(FAKE));
        const ask = await call('POST /api/voice/ask', { user: { id: 32 }, voiceText: 'Selam', voiceLang: 'tr' });
        const sp = await call('POST /api/voice/speak', { user: { id: 32 }, body: { answer_id: ask.body.answer_id } });
        assert.equal(sp.statusCode, 200);
        assert.equal(sp.headers['content-type'], 'audio/wav');
        const last = spoken[spoken.length - 1];
        assert.equal(last.text, ask.body.speech);
        assert.equal(last.opts.voice, 'Sulafat');
        assert.equal(last.opts.key, FAKE);
    });

    it('Gemini hata verirse 502 döner ve anahtar yanıtta yer almaz', async () => {
        runtime = gmRuntime();
        const ask = await call('POST /api/voice/ask', { user: { id: 33 }, voiceText: 'Selam', voiceLang: 'tr' });
        const saved = geminiImpl;
        geminiImpl = async () => { throw new ProviderError(403, 'permission denied ' + FAKE); };
        const sp = await call('POST /api/voice/speak', { user: { id: 33 }, body: { answer_id: ask.body.answer_id } });
        assert.equal(sp.statusCode, 502);
        assert.ok(!JSON.stringify(sp.body).includes(FAKE));
        const tv = await call('POST /api/admin/console/ai-settings/test-voice', { user: { id: 1 }, body: { lang: 'tr', provider: 'gemini' } });
        assert.equal(tv.statusCode, 502);
        assert.match(tv.body.error, /^Google Gemini 403 döndü/);
        assert.ok(!JSON.stringify(tv.body).includes(FAKE));
        geminiImpl = saved;
    });

    it('yönetim ses denemesi: Gemini anahtarı yoksa 400, varsa örnek cümle Gemini ile seslendirilir', async () => {
        runtime = gmRuntime({ ttsMode: 'browser', geminiTts: { key: null, model: 'gemini-3.8-flash-tts', voice: 'Kore', pace: 'normal', style: '' } });
        const no = await call('POST /api/admin/console/ai-settings/test-voice', { user: { id: 1 }, body: { lang: 'tr', provider: 'gemini' } });
        assert.equal(no.statusCode, 400);
        assert.match(no.body.error, /Google/);
        runtime = gmRuntime({ ttsMode: 'browser' });
        const ok = await call('POST /api/admin/console/ai-settings/test-voice', { user: { id: 1 }, body: { lang: 'tr', provider: 'gemini' } });
        assert.equal(ok.statusCode, 200);
        assert.equal(ok.headers['content-type'], 'audio/wav');
    });

    it('okunuş önizlemesi sağlayıcı çağırmadan çalışır; öneriler sözlükte olmayan modelleri otomatik okunuşla listeler', async () => {
        const before = spoken.length;
        const pv = await call('POST /api/admin/console/ai-pronunciations/preview', { user: { id: 1 }, body: { text: 'John Deere 120 HP' } });
        assert.equal(pv.statusCode, 200);
        assert.equal(pv.body.speech, 'Con Dir yüz yirmi beygir gücü');
        assert.equal(spoken.length, before);
        assert.equal((await call('POST /api/admin/console/ai-pronunciations/preview', { user: { id: 1 }, body: { text: '' } })).statusCode, 400);
        const sg = await call('GET /api/admin/console/ai-pronunciations/suggestions', { user: { id: 1 } });
        assert.equal(sg.statusCode, 200);
        assert.deepEqual(sg.body.items.map(i => [i.model, i.auto]), [['6120M', 'altı bin yüz yirmi me'], ['JOHN DEERE 5', 'Con Dir beş']]);
    });

    it('sözlük uçları doğrulama yapar: geçersiz kimlik ve gövde 400', async () => {
        assert.equal((await call('PUT /api/admin/console/ai-pronunciations/:id', { user: { id: 1 }, params: { id: 'x1' }, body: { say: 'a' } })).statusCode, 400);
        assert.equal((await call('POST /api/admin/console/ai-pronunciations', { user: { id: 1 }, body: { term: 'A', say: '' } })).statusCode, 400);
        assert.equal((await call('DELETE /api/admin/console/ai-pronunciations/:id', { user: { id: 1 }, params: { id: '../1' } })).statusCode, 400);
    });
});
