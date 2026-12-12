'use strict';
// Sesli yapay zekâ asistanı (/api/voice/*) ve yönetim ayarları (/api/admin/console/ai-settings*).
//
// Müşteri akışı: tarayıcı konuşmayı yazıya çevirir (ya da ses kaydını /api/voice/transcribe'a yollar),
// /api/voice/ask yöneticinin seçtiği modeli çağırır; model uygulama verisi için mevcut asistan motorunu
// (resolveAssistantQuestion) "query_app_data" aracı olarak, dünya bilgisi için web aramasını kullanır.
// Cevap tarayıcıda sesli okunur (ya da /api/voice/speak ile sunucuda OpenAI veya MiniMax sesiyle; hata olursa tarayıcı sesi).
// Yönetici modeli/anahtarı girmediyse asistan mevcut motorla (yalnızca uygulama verisi) çalışmaya devam eder.
//
// Güvenlik: oturum + paket özelliği + AI kotası + dakikalık hız sınırı + günlük limit. Anahtarlar istemciye
// gitmez; sesli okuma yalnızca sunucunun bu kullanıcıya ürettiği cevaplar için yapılır (serbest metin kabul edilmez).
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { logRouteError } = require('../lib/log-error');
const { logAdminAudit } = require('../lib/admin-audit');
const { requirePermission } = require('../middleware/permissions');
const { createAiSettingsStore, PROVIDERS, TTS_VOICES, MINIMAX_TTS_MODELS, MINIMAX_VOICES, MINIMAX_REGIONS, redactSecrets } = require('../lib/ai-settings');

// Sağlayıcı hata ayrıntısını kayda/yöneticiye göstermeden önce temizler: kayıtlı anahtarlar her zaman gizlenir.
function safeDetail(detail, cfg) {
    let out = String(redactSecrets(detail) == null ? '' : redactSecrets(detail));
    const keys = cfg ? [cfg.apiKey, cfg.voiceKey, cfg.minimaxTts && cfg.minimaxTts.key] : [];
    for (const k of keys) if (k && String(k).length >= 8) out = out.split(String(k)).join('***');
    return out.replace(/\s+/g, ' ').trim().slice(0, 300);
}

// Asistanın uygulama verisine eriştiği araç (şema). Çalıştırma işlevi çağrı yerinde eklenir.
const QUERY_TOOL = {
    name: 'query_app_data',
    description: 'Queries the Traktör Sektör Analizi database: Turkish tractor registrations (TÜİK) by brand, model, province, region, HP segment, drive type and year; market share; trends; revenue estimates; technical specifications. Input one precise data question in Turkish. Returns a Turkish answer with figures.',
    parameters: {
        type: 'object',
        properties: { question: { type: 'string', description: 'One precise data question in Turkish, e.g. "2025 yılında en çok satan 5 marka"' } },
        required: ['question']
    }
};
const providers = require('../lib/ai-providers');
const { toSpeechText, buildSystemPrompt, LANGS } = require('../lib/voice-text');

const MAX_TEXT_CHARS = 600;
const MAX_AUDIO_B64 = 900 * 1024; // ~650 KB ses (yaklaşık 1 dakika)
const HISTORY_TURNS = 6;
const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 5000;
const ANSWER_TTL_MS = 15 * 60 * 1000;
const MAX_SPEAK_PER_ANSWER = 2;
const MAX_SPEAK_CHARS = 3000;
const SERVER_TTS = ['openai', 'minimax'];
const VOICE_SAMPLES = {
    tr: 'Merhaba, ben Tarım Traktör asistanıyım. Traktör pazarıyla ilgili sorularınızı yanıtlayabilirim.',
    en: 'Hello, I am the Tarım Traktör assistant. I can answer your questions about the tractor market.',
    zh: '您好，我是拖拉机市场助手，可以回答您关于拖拉机市场的问题。'
};
const AUDIO_MIME_RE = /^audio\/(webm|ogg|mp4|mpeg|wav|x-m4a|aac)(;\s*codecs=[\w.,"' -]+)?$/i;

module.exports = function registerVoiceAssistant(app, ctx) {
    const { pool, authMiddleware, requireFeature, requireAiQuota, recordAiUsage, resolveAssistantQuestion, getLatestSalesPeriod, legacyEngineKeySet } = ctx;
    const store = ctx.aiSettingsStore || createAiSettingsStore(pool);
    const runChat = ctx.runChat || providers.runChat;
    const speakMinimax = ctx.speakMinimax || providers.speakMinimax;

    // Sunucu tarafı seslendirme: yöneticinin seçtiği sağlayıcı. Döner: mp3 Buffer.
    async function synthesize(cfg, text, lang) {
        if (cfg.ttsMode === 'minimax') {
            const m = cfg.minimaxTts;
            const r = await speakMinimax({ key: m.key, host: m.host, model: m.model, voiceId: m.voices[lang] || m.voices.tr, lang }, text);
            return r.audio;
        }
        return providers.speak(cfg.voiceKey, text, cfg.ttsVoice);
    }
    const featureGate = () => requireFeature('ai_insights', 'ai_insights_limited');

    // ---------- bellek içi oturumlar (kullanıcıya özel, kimlik sunucuda türetilir) ----------
    const sessions = new Map(); // userId -> { ts, history: [{ role, text }] }
    const answers = new Map();  // answerId -> { userId, text, lang, ts, spoken }
    const getHistory = uid => {
        const s = sessions.get(uid);
        if (!s || Date.now() - s.ts > SESSION_TTL_MS) { sessions.delete(uid); return []; }
        return s.history;
    };
    const pushHistory = (uid, userText, answer) => {
        if (!sessions.has(uid) && sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
        const h = getHistory(uid).concat([{ role: 'user', text: userText }, { role: 'assistant', text: answer }]);
        sessions.set(uid, { ts: Date.now(), history: h.slice(-HISTORY_TURNS * 2) });
    };
    const rememberAnswer = (uid, text, lang) => {
        if (answers.size >= MAX_SESSIONS) answers.delete(answers.keys().next().value);
        const id = crypto.randomBytes(12).toString('hex');
        answers.set(id, { userId: uid, text, lang, ts: Date.now(), spoken: 0 });
        return id;
    };
    setInterval(() => {
        const now = Date.now();
        for (const [k, s] of sessions) if (now - s.ts > SESSION_TTL_MS) sessions.delete(k);
        for (const [k, a] of answers) if (now - a.ts > ANSWER_TTL_MS) answers.delete(k);
    }, 5 * 60 * 1000).unref();

    // ---------- ara katmanlar ----------
    function validateVoiceAsk(req, res, next) {
        const raw = req.body && req.body.text;
        if (typeof raw !== 'string') return res.status(400).json({ ok: false, error: 'Soru metin olmalı' });
        const text = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
        if (!text) return res.status(400).json({ ok: false, error: 'Soru boş olamaz' });
        if (text.length > MAX_TEXT_CHARS) return res.status(400).json({ ok: false, error: `Soru çok uzun (en fazla ${MAX_TEXT_CHARS} karakter)` });
        req.voiceText = text;
        req.voiceLang = LANGS[req.body.lang] ? req.body.lang : 'tr';
        next();
    }

    function validateVoiceAudio(req, res, next) {
        const b = req.body || {};
        if (typeof b.audio !== 'string' || !b.audio || b.audio.length > MAX_AUDIO_B64 || !/^[A-Za-z0-9+/=]+$/.test(b.audio)) {
            return res.status(400).json({ ok: false, error: 'Ses kaydı geçersiz veya çok uzun' });
        }
        const mime = typeof b.mime === 'string' ? b.mime.trim() : '';
        if (!AUDIO_MIME_RE.test(mime)) return res.status(400).json({ ok: false, error: 'Desteklenmeyen ses biçimi' });
        req.voiceAudio = Buffer.from(b.audio, 'base64');
        req.voiceMime = mime.split(';')[0].toLowerCase();
        req.voiceLang = LANGS[b.lang] ? b.lang : 'tr';
        next();
    }

    const userLimiter = (name, max, msg) => rateLimit({
        windowMs: 60 * 1000, max, standardHeaders: true, legacyHeaders: false,
        keyGenerator: req => `voice-${name}-${req.user.id}`,
        message: { ok: false, error: msg }
    });
    const askLimiter = userLimiter('ask', 12, 'Çok hızlı soruyorsunuz. Bir dakika sonra tekrar deneyin.');
    const audioLimiter = userLimiter('audio', 20, 'Çok fazla ses isteği gönderildi. Bir dakika sonra tekrar deneyin.');

    // Yöneticinin belirlediği kişi başı günlük soru sınırı (0 = sınırsız). Yöneticiler muaf.
    async function voiceDailyLimit(req, res, next) {
        try {
            if (req.user.role === 'admin') return next();
            const cfg = await store.getRuntime();
            const limit = cfg.configured ? cfg.dailyLimit : 0;
            if (!limit) return next();
            const r = await pool.query(
                `SELECT COUNT(*)::int AS c FROM ai_usage_log WHERE user_id = $1 AND feature = 'voice_assistant' AND created_at > NOW() - INTERVAL '24 hours'`,
                [req.user.id]
            );
            if ((r.rows[0]?.c || 0) >= limit) {
                return res.status(429).json({ ok: false, code: 'VOICE_DAILY_LIMIT', error: 'Sesli asistan için günlük soru sınırına ulaştınız. Yarın tekrar deneyebilirsiniz.' });
            }
            next();
        } catch (err) {
            logRouteError(req, err, 'voiceDailyLimit');
            res.status(503).json({ ok: false, error: 'Asistan şu an kullanılamıyor, lütfen tekrar deneyin.' });
        }
    }

    // ---------- müşteri rotaları ----------
    app.get('/api/voice/config', authMiddleware, featureGate(), async (req, res) => {
        try {
            const cfg = await store.getRuntime();
            res.json({
                ok: true,
                mode: cfg.configured ? 'ai' : 'basic',
                stt: cfg.configured && cfg.sttMode === 'openai' ? 'server' : 'browser',
                tts: cfg.configured && SERVER_TTS.includes(cfg.ttsMode) ? 'server' : 'browser',
                web_search: !!(cfg.configured && cfg.webSearch),
                max_chars: MAX_TEXT_CHARS
            });
        } catch (err) {
            logRouteError(req, err, 'GET /api/voice/config');
            res.status(500).json({ ok: false, error: 'Sunucu hatası' });
        }
    });

    app.post('/api/voice/ask',
        authMiddleware, featureGate(), validateVoiceAsk, askLimiter, voiceDailyLimit, requireAiQuota(),
        async (req, res) => {
            const t0 = Date.now();
            const uid = req.user.id;
            const text = req.voiceText;
            const lang = req.voiceLang;
            let cfg = null;
            try {
                cfg = await store.getRuntime();
                let answer = '';
                let model = 'assistant';
                let usage = { input: 0, output: 0 };
                let used = { app_data: false, web: false };

                if (!cfg.configured) {
                    // Temel mod: model/anahtar girilmemiş. Mevcut asistan motoru doğrudan cevaplar.
                    const r = await resolveAssistantQuestion(text, `voice:${uid}`);
                    if (!r || r.ok === false) {
                        return res.status(200).json({ ok: false, answer: toSpeechText(r && r.answer) || 'Bu soruyu anlayamadım.', elapsed_ms: Date.now() - t0 });
                    }
                    answer = toSpeechText(r.answer);
                    used.app_data = true;
                } else {
                    let latest = null;
                    try { latest = await getLatestSalesPeriod(); } catch (_) { latest = null; }
                    const tools = [Object.assign({}, QUERY_TOOL, {
                        run: async args => {
                            const q = String(args.question || '').replace(/\s+/g, ' ').trim().slice(0, 500);
                            if (!q) return 'Soru boş.';
                            const r = await resolveAssistantQuestion(q, `voice:${uid}`);
                            return (r && r.answer) || 'Veri bulunamadı.';
                        }
                    })];
                    const result = await runChat(cfg, {
                        system: buildSystemPrompt(lang, latest, cfg.persona),
                        history: getHistory(uid),
                        userText: text,
                        tools,
                        webSearch: cfg.webSearch
                    });
                    answer = toSpeechText(result.text);
                    if (result.refused && !answer) answer = lang === 'en' ? 'I can\'t help with that one, sorry.' : lang === 'zh' ? '抱歉，这个问题我无法回答。' : 'Bu konuda yardımcı olamıyorum, kusura bakmayın.';
                    if (!answer) throw new providers.ProviderError(502, 'boş yanıt (düşünce etiketleri çıkarıldıktan sonra konuşulacak metin kalmadı)');
                    model = result.model || cfg.model;
                    usage = result.usage || usage;
                    used = { app_data: result.toolsUsed.has('query_app_data'), web: result.toolsUsed.has('web_search') };
                }

                await recordAiUsage(uid, 'voice_assistant', String(model).slice(0, 80), usage.input, usage.output, req);
                pushHistory(uid, text, answer);
                const answerId = rememberAnswer(uid, answer, lang);
                res.json({ ok: true, answer, answer_id: answerId, lang, used, elapsed_ms: Date.now() - t0 });
            } catch (err) {
                if (err instanceof providers.ProviderError) {
                    const detail = safeDetail(err.detail, cfg);
                    console.error(`voice ask provider error: status=${err.status} detail=${detail}`);
                    const status = err.status === 504 ? 504 : 502;
                    let msg = 'Asistan şu an yanıt veremiyor. Lütfen biraz sonra tekrar deneyin.';
                    // Yöneticiye sağlayıcının asıl hatası gösterilir (anahtar her zaman gizlenir); müşteriler yalnızca genel mesajı görür.
                    if (req.user && req.user.role === 'admin') msg += ` (Yönetici bilgisi: sağlayıcı ${err.status}: ${detail})`;
                    return res.status(status).json({ ok: false, error: msg, elapsed_ms: Date.now() - t0 });
                }
                logRouteError(req, err, 'POST /api/voice/ask');
                return res.status(500).json({ ok: false, error: 'Soru işlenirken hata oluştu. Lütfen tekrar deneyin.', elapsed_ms: Date.now() - t0 });
            }
        });

    app.post('/api/voice/transcribe', authMiddleware, featureGate(), validateVoiceAudio, audioLimiter, async (req, res) => {
        try {
            const cfg = await store.getRuntime();
            if (!cfg.configured || cfg.sttMode !== 'openai') return res.status(409).json({ ok: false, error: 'Sunucu tarafı konuşma tanıma kapalı' });
            const text = await providers.transcribe(cfg.voiceKey, req.voiceAudio, req.voiceMime, req.voiceLang);
            res.json({ ok: true, text: text.slice(0, MAX_TEXT_CHARS) });
        } catch (err) {
            if (err instanceof providers.ProviderError) {
                console.error(`voice transcribe provider error: status=${err.status} detail=${safeDetail(err.detail, null)}`);
                return res.status(502).json({ ok: false, error: 'Ses yazıya çevrilemedi. Lütfen tekrar deneyin veya yazarak sorun.' });
            }
            logRouteError(req, err, 'POST /api/voice/transcribe');
            res.status(500).json({ ok: false, error: 'Sunucu hatası' });
        }
    });

    app.post('/api/voice/speak', authMiddleware, featureGate(), audioLimiter, async (req, res) => {
        try {
            const id = req.body && req.body.answer_id;
            const a = typeof id === 'string' && /^[a-f0-9]{24}$/.test(id) ? answers.get(id) : null;
            if (!a || a.userId !== req.user.id || Date.now() - a.ts > ANSWER_TTL_MS) return res.status(404).json({ ok: false, error: 'Cevap bulunamadı' });
            if (a.spoken >= MAX_SPEAK_PER_ANSWER) return res.status(429).json({ ok: false, error: 'Bu cevap zaten seslendirildi' });
            const cfg = await store.getRuntime();
            if (!cfg.configured || !SERVER_TTS.includes(cfg.ttsMode)) return res.status(409).json({ ok: false, error: 'Sunucu tarafı seslendirme kapalı' });
            a.spoken++;
            const audio = await synthesize(cfg, a.text.slice(0, MAX_SPEAK_CHARS), a.lang);
            res.set('Content-Type', 'audio/mpeg');
            res.set('Cache-Control', 'no-store');
            res.send(audio);
        } catch (err) {
            if (err instanceof providers.ProviderError) {
                console.error(`voice speak provider error: mode=tts status=${err.status} detail=${safeDetail(err.detail, null)}`);
                return res.status(502).json({ ok: false, error: 'Cevap seslendirilemedi' });
            }
            logRouteError(req, err, 'POST /api/voice/speak');
            res.status(500).json({ ok: false, error: 'Sunucu hatası' });
        }
    });

    app.delete('/api/voice/history', authMiddleware, featureGate(), (req, res) => {
        sessions.delete(req.user.id);
        res.json({ ok: true, cleared: true });
    });

    // ---------- yönetim paneli: Yapay Zekâ Araçları ----------
    const catalog = () => ({
        providers: Object.entries(PROVIDERS).map(([key, p]) => ({
            key, label: p.label, models: p.models, web_search: p.web_search, needs_base_url: !!p.needs_base_url, key_hint: p.key_hint
        })),
        tts_voices: TTS_VOICES,
        minimax_tts_models: MINIMAX_TTS_MODELS,
        minimax_voices: MINIMAX_VOICES,
        minimax_regions: Object.keys(MINIMAX_REGIONS)
    });
    const adminVoiceLimiter = userLimiter('admin-voice-test', 10, 'Çok fazla ses denemesi. Bir dakika sonra tekrar deneyin.');

    app.get('/api/admin/console/ai-settings', authMiddleware, requirePermission('ai.manage'), async (req, res) => {
        try {
            res.json({ settings: await store.getAdminView(), catalog: catalog(), legacy_engine_key_set: !!legacyEngineKeySet });
        } catch (err) {
            logRouteError(req, err, 'GET /api/admin/console/ai-settings');
            res.status(500).json({ error: 'Sunucu hatası' });
        }
    });

    app.put('/api/admin/console/ai-settings', authMiddleware, requirePermission('ai.manage'), async (req, res) => {
        try {
            const v = store.validatePatch(req.body);
            if (v.error) return res.status(400).json({ error: v.error });
            const current = await store.getAdminView();
            const provider = v.patch.provider || current.provider;
            if (PROVIDERS[provider].needs_base_url && !(v.patch.base_url !== undefined ? v.patch.base_url : current.base_url)) {
                if (v.patch.enabled === true || (v.patch.enabled === undefined && current.enabled)) {
                    return res.status(400).json({ error: 'Bu sağlayıcı için uç nokta adresi (https://...) gerekli' });
                }
            }
            if (!Object.keys(v.patch).length) return res.json({ settings: current });
            const changed = await store.save(v.patch, req.user.id);
            await logAdminAudit(pool, req, 'ai_settings.update', 'ai_settings', '1', { changed });
            res.json({ settings: await store.getAdminView() });
        } catch (err) {
            logRouteError(req, err, 'PUT /api/admin/console/ai-settings');
            res.status(500).json({ error: 'Sunucu hatası' });
        }
    });

    // Kayıtlı ayarlarla küçük bir deneme çağrısı (sağlayıcıda çok küçük bir ücret doğurabilir).
    app.post('/api/admin/console/ai-settings/test', authMiddleware, requirePermission('ai.manage'), async (req, res) => {
        const t0 = Date.now();
        let testCfg = null;
        try {
            const cfg = testCfg = await store.getRuntime();
            if (!cfg.apiKey || !cfg.model) return res.status(400).json({ ok: false, error: 'Önce model ve API anahtarını kaydedin' });
            if (PROVIDERS[cfg.provider].needs_base_url && !cfg.baseUrl) return res.status(400).json({ ok: false, error: 'Uç nokta adresi eksik' });
            // Asistanın gerçek çağrısıyla aynı biçim: araç tanımı da gönderilir, böylece şema/parametre reddi burada görünür.
            const probeTool = Object.assign({}, QUERY_TOOL, { run: async () => 'Bağlantı denemesi: veri sorgusu çalıştırılmadı.' });
            const r = await runChat(cfg, { system: 'You are a connectivity check. Do not call any tool.', userText: 'Reply with the single word: OK', tools: [probeTool], webSearch: false });
            const reply = String(r.text || '').trim();
            if (!reply) {
                return res.json({ ok: false, error: 'Sağlayıcı boş yanıt döndürdü; asistan bu ayarlarla cevap veremez.', elapsed_ms: Date.now() - t0 });
            }
            await logAdminAudit(pool, req, 'ai_settings.test', 'ai_settings', '1', { ok: true, provider: cfg.provider, model: cfg.model });
            res.json({ ok: true, model: r.model, reply: reply.slice(0, 80), elapsed_ms: Date.now() - t0 });
        } catch (err) {
            if (err instanceof providers.ProviderError) {
                const detail = safeDetail(err.detail, testCfg);
                console.error(`ai settings test provider error: status=${err.status} detail=${detail}`);
                return res.json({ ok: false, error: `Sağlayıcı ${err.status} döndü: ${detail}`, elapsed_ms: Date.now() - t0 });
            }
            logRouteError(req, err, 'POST /api/admin/console/ai-settings/test');
            res.status(500).json({ ok: false, error: 'Sunucu hatası' });
        }
    });

    // Kayıtlı MiniMax ses ayarlarıyla kısa bir örnek cümle seslendirir (sağlayıcıda çok küçük bir ücret doğurur).
    app.post('/api/admin/console/ai-settings/test-voice', authMiddleware, requirePermission('ai.manage'), adminVoiceLimiter, async (req, res) => {
        try {
            const lang = req.body && LANGS[req.body.lang] ? req.body.lang : 'tr';
            const cfg = await store.getRuntime();
            const m = cfg.minimaxTts;
            if (!m || !m.key || !m.host) {
                return res.status(400).json({ ok: false, error: 'MiniMax anahtarı yok. Ana sağlayıcı MiniMax değilse ayrı bir MiniMax anahtarı girip kaydedin.' });
            }
            const voiceId = m.voices[lang];
            const r = await speakMinimax({ key: m.key, host: m.host, model: m.model, voiceId, lang }, VOICE_SAMPLES[lang]);
            await logAdminAudit(pool, req, 'ai_settings.test_voice', 'ai_settings', '1', { ok: true, model: m.model, voice: voiceId, lang });
            res.set('Content-Type', 'audio/mpeg');
            res.set('Cache-Control', 'no-store');
            res.send(r.audio);
        } catch (err) {
            if (err instanceof providers.ProviderError) {
                return res.status(502).json({ ok: false, error: `MiniMax ${err.status} döndü: ${redactSecrets(err.detail)}` });
            }
            logRouteError(req, err, 'POST /api/admin/console/ai-settings/test-voice');
            res.status(500).json({ ok: false, error: 'Sunucu hatası' });
        }
    });

    return { store, toSpeechText, buildSystemPrompt };
};

