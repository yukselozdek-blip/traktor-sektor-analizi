'use strict';
// Sesli yapay zekâ asistanı (/api/voice/*) ve yönetim ayarları (/api/admin/console/ai-settings*).
//
// Müşteri akışı: tarayıcı konuşmayı yazıya çevirir (ya da ses kaydını /api/voice/transcribe'a yollar),
// /api/voice/ask yöneticinin seçtiği modeli çağırır; model uygulama verisi için mevcut asistan motorunu
// (resolveAssistantQuestion) "query_app_data" aracı olarak, dünya bilgisi için web aramasını kullanır.
// Cevap tarayıcıda sesli okunur (ya da /api/voice/speak ile sunucuda OpenAI, MiniMax veya Google Gemini sesiyle; hata olursa tarayıcı sesi).
// Türkçe cevaplar okunmadan önce düzeltilir (tr-speech): sayılar, aralıklar, birimler ve okunuş sözlüğündeki marka/model adları.
// Yönetici modeli/anahtarı girmediyse asistan mevcut motorla (yalnızca uygulama verisi) çalışmaya devam eder.
//
// Güvenlik: oturum + paket özelliği + AI kotası + dakikalık hız sınırı + günlük limit. Anahtarlar istemciye
// gitmez; sesli okuma yalnızca sunucunun bu kullanıcıya ürettiği cevaplar için yapılır (serbest metin kabul edilmez).
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { logRouteError } = require('../lib/log-error');
const { logAdminAudit } = require('../lib/admin-audit');
const { requirePermission } = require('../middleware/permissions');
const { createAiSettingsStore, PROVIDERS, TTS_VOICES, MINIMAX_TTS_MODELS, MINIMAX_VOICES, MINIMAX_REGIONS,
    GEMINI_TTS_MODELS, GEMINI_VOICES, GEMINI_PACES, redactSecrets } = require('../lib/ai-settings');
const { normalizeTurkishSpeech, toLiveText, toLiveDeclaration, fromLiveName, fromLiveModel, fromLiveText } = require('../lib/tr-speech');
const { createPronunciationStore, validateEntry } = require('../lib/pronunciations');

// Sağlayıcı hata ayrıntısını kayda/yöneticiye göstermeden önce temizler: kayıtlı anahtarlar her zaman gizlenir.
function safeDetail(detail, cfg) {
    let out = String(redactSecrets(detail) == null ? '' : redactSecrets(detail));
    const keys = cfg ? [cfg.apiKey, cfg.voiceKey, cfg.minimaxTts && cfg.minimaxTts.key, cfg.geminiTts && cfg.geminiTts.key] : [];
    for (const k of keys) if (k && String(k).length >= 8) out = out.split(String(k)).join('***');
    return out.replace(/\s+/g, ' ').trim().slice(0, 300);
}

// Asistanın uygulama verisine eriştiği araç (şema). Çalıştırma işlevi çağrı yerinde eklenir.
const QUERY_TOOL = {
    name: 'query_app_data',
    description: 'Queries the Traktör Sektör Analizi database for what query_sales cannot answer: prices, revenue estimates, technical specifications, dealers and other non-sales details. Never use it for units sold, totals, market share, rankings, trends or province figures; use query_sales for those, because only query_sales shows the figures on screen. Input one precise question in Turkish. Returns a Turkish answer.',
    parameters: {
        type: 'object',
        properties: { question: { type: 'string', description: 'One precise question in Turkish, e.g. "New Holland TD5.110 fiyatı ne kadar?"' } },
        required: ['question']
    }
};
const providers = require('../lib/ai-providers');
const { toSpeechText, buildSystemPrompt, splitSpeechChunks, LANGS } = require('../lib/voice-text');
const live = require('../lib/voice-live');
const salesLib = require('../lib/sales-query');
const { signVisual } = require('../lib/visual-share');
const SALES_TOOL = salesLib.SALES_TOOL;
const salesVisual = salesLib.salesVisual;

const MAX_TEXT_CHARS = 600;
const MAX_AUDIO_B64 = 900 * 1024; // ~650 KB ses (yaklaşık 1 dakika)
const HISTORY_TURNS = 6;
const SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 5000;
const LATEST_TTL_MS = 60 * 1000;          // en son veri dönemi önbelleği
const LIVE_ALIAS_TTL_MS = 60 * 60 * 1000;  // canlı görüşmede model kodu yazılışları
const FILLER_RETRY_MS = 5 * 60 * 1000;     // bekleme sözleri üretilemediyse yeniden deneme aralığı
const ANSWER_TTL_MS = 15 * 60 * 1000;
const MAX_SPEAK_PER_ANSWER = 2;
const MAX_SPEAK_CHARS = 3000;
const SERVER_TTS = ['openai', 'minimax', 'gemini'];
const TEST_VOICE_PROVIDERS = { minimax: 'MiniMax', gemini: 'Google Gemini' };
const MAX_PREVIEW_CHARS = 1000;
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
    const speakGemini = ctx.speakGemini || providers.speakGemini;
    const transcribeGemini = ctx.transcribeGemini || providers.transcribeGemini;
    const createLiveToken = ctx.createLiveToken || live.createLiveToken;
    const liveEnv = ctx.env || process.env;
    // Sunucuda konuşma tanıma: OpenAI seçiliyse o; değilse Gemini anahtarı varsa Gemini (tarayıcısında tanıma olmayanlar için).
    const sttEngine = cfg => (!cfg || !cfg.configured) ? null
        : (cfg.sttMode === 'openai' ? 'openai' : (cfg.geminiTts && cfg.geminiTts.key ? 'gemini' : null));
    const lexicon = ctx.pronunciationStore || createPronunciationStore(pool);
    const salesQuery = ctx.salesQuery || salesLib.createSalesQuery(pool);
    // Sorudan marka ve il bulan yardımcılar (server.js): genel veri aracına sorulan satış sorusunun görseli için.
    const questionHelpers = ctx.questionHelpers || null;
    // Görsel tarifleri kullanıcıya bağlı imzayla gider: "bunu gönder" denince (visual-share) yalnız sunucunun
    // ürettiği rakamlar paylaşılır.
    const visualSecret = ctx.visualSecret || require('../config').JWT_SECRET;
    const signed = (visual, uid) => (visual ? signVisual(visual, uid, visualSecret) : null);

    // Verideki en son dönem: her soruda iki sorgu yerine bir dakikalık önbellek. Sunucudaki iki farklı biçim
    // ({ year, month } ya da { maxYear, maxMonth }) tek biçime getirilir.
    let latestCache = null;
    async function latestPeriod() {
        if (latestCache && Date.now() - latestCache.at < LATEST_TTL_MS) return latestCache.value;
        let raw = null;
        try { raw = await getLatestSalesPeriod(); } catch (_) { raw = null; }
        const year = raw ? Number(raw.year || raw.maxYear) || null : null;
        const value = year ? { year, month: Number(raw.month || raw.maxMonth) || 12 } : null;
        latestCache = { at: Date.now(), value };
        return value;
    }

    // Canlı görüşmede modele giden metinde model kodları Türkçe harf adlarıyla yazılır ("TD5.110" -> "te de 5 110").
    // Model araca bu yazımla döndüğünde asıl koda çevirebilmek için kullanıcı başına küçük bir eşleme tutulur.
    const liveAliasStore = new Map(); // userId -> { ts, map }
    function liveAliases(uid) {
        const now = Date.now();
        let e = liveAliasStore.get(uid);
        if (!e || now - e.ts > LIVE_ALIAS_TTL_MS) {
            if (!e && liveAliasStore.size >= MAX_SESSIONS) liveAliasStore.delete(liveAliasStore.keys().next().value);
            e = { ts: now, map: new Map() };
            liveAliasStore.set(uid, e);
        }
        e.ts = now;
        return e.map;
    }
    // Modelin araç çağrısındaki Türkçe yazımlı adları veritabanındaki adlara çevirir.
    function salesArgsFromLive(args, compiled, aliases) {
        const out = Object.assign({}, args);
        if (Array.isArray(out.brands)) out.brands = out.brands.map(b => fromLiveName(b, compiled));
        if (typeof out.model === 'string') out.model = fromLiveModel(fromLiveName(out.model, compiled), aliases);
        return out;
    }

    // Yapılandırılmış satış sorgusu (beygir aralığı, marka, il, dönem…): kesin rakam ya da açık "veri yok".
    // Veritabanı hatasında model sessiz kalmasın diye söylenebilir bir cümle döner.
    // Döner: { text, visual }. visual: ekranda gösterilecek grafik/tablo/harita tarifi ya da null.
    async function runSalesQuery(args, latest) {
        try {
            const r = await salesQuery.run(args || {}, latest);
            let visual = null;
            try { visual = salesVisual(r, args && args.template, args && args.views); } catch (err) { console.error('voice sales visual error:', err && err.message); }
            return { text: String((r && r.text) || 'Veri bulunamadı.').slice(0, 6000), visual };
        } catch (err) {
            console.error('voice sales query error:', err && err.message);
            return { text: 'Satış verisi sorgusu şu an çalışmadı; rakam veremiyorum. Kullanıcıya bunu açıkça söyle ve biraz sonra yeniden sormasını öner.', visual: null };
        }
    }
    async function runSalesTool(args, latest) {
        return (await runSalesQuery(args, latest)).text;
    }
    // Model satış sorusunu query_sales yerine query_app_data'ya sorduysa da ekranda rakamlar açılsın:
    // sorudan süzgeçler çıkarılır, satış sorgusu çalışır, yalnız görsel kullanılır (söylenen cevap değişmez).
    async function visualForQuestion(question, latest) {
        if (!questionHelpers) return null;
        try {
            const args = salesLib.visualArgsFromQuestion(question, questionHelpers);
            if (!args) return null;
            const r = await salesQuery.run(args, latest);
            return salesVisual(r, 'auto', salesLib.viewsFromQuestion(question));
        } catch (err) {
            console.error('voice question visual error:', err && err.message);
            return null;
        }
    }

    // Okunacak metin: Türkçede sayılar/birimler/kısaltmalar yazıya, marka ve model adları sözlükteki okunuşa çevrilir.
    // Hangi ses kullanılırsa kullanılsın (tarayıcı, OpenAI, MiniMax, Gemini) aynı metin okunur.
    async function toSpoken(text, lang) {
        if (lang !== 'tr') return text;
        try {
            return normalizeTurkishSpeech(text, { lang, compiled: await lexicon.compiled() }) || text;
        } catch (err) {
            console.error('voice speech normalize error:', err && err.message);
            return text;
        }
    }

    // Sunucu tarafı seslendirme: yöneticinin seçtiği sağlayıcı. Döner: { audio, mime }.
    async function synthesize(cfg, text, lang, mode) {
        const m = mode || cfg.ttsMode;
        if (m === 'minimax') {
            const mm = cfg.minimaxTts;
            const r = await speakMinimax({ key: mm.key, host: mm.host, model: mm.model, voiceId: mm.voices[lang] || mm.voices.tr, lang }, text);
            return { audio: r.audio, mime: 'audio/mpeg' };
        }
        if (m === 'gemini') {
            const g = cfg.geminiTts;
            const r = await speakGemini({ key: g.key, model: g.model, voice: g.voice, pace: g.pace, style: g.style, lang }, text);
            return { audio: r.audio, mime: r.mime || 'audio/wav' };
        }
        return { audio: await providers.speak(cfg.voiceKey, text, cfg.ttsVoice), mime: 'audio/mpeg' };
    }
    // Sesli sohbet yalnızca Enterprise pakette (voice_assistant). Yazılı yapay zekâ (ai_insights*) tek başına yetmez.
    const featureGate = () => requireFeature('voice_assistant');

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
    // parts: akıcı okuma için parçalar (splitSpeechChunks). Her parça ayrı seslendirilir; ilk parça cevapla birlikte
    // hazırlanmaya başlayabilir (pending), böylece ses cevap ekrana gelir gelmez çalar.
    const rememberAnswer = (uid, text, lang, parts) => {
        if (answers.size >= MAX_SESSIONS) answers.delete(answers.keys().next().value);
        const id = crypto.randomBytes(12).toString('hex');
        answers.set(id, { userId: uid, text, lang, ts: Date.now(), spoken: 0, parts: parts || [], partSpoken: {}, pending: {} });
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
    const audioLimiter = userLimiter('audio', 40, 'Çok fazla ses isteği gönderildi. Bir dakika sonra tekrar deneyin.');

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
                stt: sttEngine(cfg) ? 'server' : 'browser',
                tts: cfg.configured && SERVER_TTS.includes(cfg.ttsMode) ? 'server' : 'browser',
                web_search: !!(cfg.configured && cfg.webSearch),
                live: live.liveAvailable(cfg, liveEnv),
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
                let visual = null;

                if (!cfg.configured) {
                    // Temel mod: model/anahtar girilmemiş. Mevcut asistan motoru doğrudan cevaplar.
                    const r = await resolveAssistantQuestion(text, `voice:${uid}`);
                    if (!r || r.ok === false) {
                        return res.status(200).json({ ok: false, answer: toSpeechText(r && r.answer) || 'Bu soruyu anlayamadım.', elapsed_ms: Date.now() - t0 });
                    }
                    answer = toSpeechText(r.answer);
                    used.app_data = true;
                } else {
                    const latest = await latestPeriod();
                    const shown = { sales: null, other: null };
                    const tools = [Object.assign({}, SALES_TOOL, {
                        run: async args => {
                            const r = await runSalesQuery(args, latest);
                            if (r.visual) shown.sales = r.visual;
                            return r.text;
                        }
                    }), Object.assign({}, QUERY_TOOL, {
                        run: async args => {
                            const q = String(args.question || '').replace(/\s+/g, ' ').trim().slice(0, 500);
                            if (!q) return 'Soru boş.';
                            const [r, v] = await Promise.all([resolveAssistantQuestion(q, `voice:${uid}`), visualForQuestion(q, latest)]);
                            if (v) shown.other = v;
                            return (r && r.answer) || 'Veri bulunamadı.';
                        }
                    })];
                    visual = shown;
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
                    used = { app_data: result.toolsUsed.has('query_app_data') || result.toolsUsed.has(SALES_TOOL.name), web: result.toolsUsed.has('web_search') };
                }

                await recordAiUsage(uid, 'voice_assistant', String(model).slice(0, 80), usage.input, usage.output, req);
                pushHistory(uid, text, answer);
                const speech = await toSpoken(answer, lang);
                const parts = splitSpeechChunks(speech.slice(0, MAX_SPEAK_CHARS));
                const answerId = rememberAnswer(uid, speech, lang, parts);
                // İstemci cevabı sunucu sesiyle okuyacaksa ilk parçanın seslendirmesi hemen başlatılır.
                if (req.body.speak === true && cfg && cfg.configured && SERVER_TTS.includes(cfg.ttsMode) && parts.length) {
                    const a = answers.get(answerId);
                    a.pending[0] = synthesize(cfg, parts[0], lang).catch(err => err);
                }
                // Görüşme ekranında tam ekran açılacak rakamlar (yoksa null).
                const shownVisual = visual ? (visual.sales || visual.other || null) : null;
                res.json({ ok: true, answer, speech, speech_parts: parts, answer_id: answerId, lang, used, visual: signed(shownVisual, uid), elapsed_ms: Date.now() - t0 });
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

    // ---------- canlı görüşme (Gemini Live) ----------
    // Tarayıcı bu uçtan tek kullanımlık jeton ve bağlantı ayarını alır, sesi doğrudan Gemini'ye akıtır.
    // Her görüşme başlangıcı günlük sınırda bir soru sayılır; her veri sorgusu da ayrıca sayılır.
    app.post('/api/voice/live/session', authMiddleware, featureGate(), askLimiter, voiceDailyLimit, requireAiQuota(), async (req, res) => {
        const uid = req.user.id;
        try {
            const cfg = await store.getRuntime();
            if (!live.liveAvailable(cfg, liveEnv)) return res.status(409).json({ ok: false, error: 'Canlı görüşme kapalı' });
            const b = req.body || {};
            const lang = LANGS[b.lang] ? b.lang : 'tr';
            const models = live.liveModels(liveEnv);
            const idx = Number.isInteger(b.model_index) && b.model_index >= 0 && b.model_index < models.length ? b.model_index : 0;
            const model = models[idx];
            const resumeHandle = typeof b.resume_handle === 'string' && /^[A-Za-z0-9_\-=.:/+]{1,512}$/.test(b.resume_handle) ? b.resume_handle : null;
            // Okunuş sözlüğü (marka/model adları): modelin gördüğü her metinde adlar Türkçe yazımla geçer.
            const [latest, compiled] = await Promise.all([
                latestPeriod(),
                lexicon.compiled().catch(() => null)
            ]);
            const aliases = liveAliases(uid);
            const setup = live.buildLiveSetup({
                model, lang, latest, persona: cfg.persona, voice: cfg.geminiTts.voice,
                webSearch: cfg.webSearch, queryTool: QUERY_TOOL, resumeHandle, compiled, aliases
            });
            // Ekrandaki görseli kapatma ve gönderme araçları tarayıcıda çalışır (sunucuya gelmez).
            // Sıra: query_sales, hide_visual, send_visual, ...
            salesLib.addToLiveSetup(setup, live.SEND_VISUAL_TOOL);
            salesLib.addToLiveSetup(setup, live.HIDE_VISUAL_TOOL);
            salesLib.addToLiveSetup(setup, lang === 'tr' ? toLiveDeclaration(SALES_TOOL, { compiled, aliases }) : SALES_TOOL);
            const tok = await createLiveToken(cfg.geminiTts.key, model);
            if (!resumeHandle) await recordAiUsage(uid, 'voice_assistant', String(model).slice(0, 80), 0, 0, req);
            res.json({
                ok: true, token: tok.token, expires_at: tok.expiresAt, ws_url: live.LIVE_WS_URL,
                model, has_fallback: idx < models.length - 1, setup, greeting: live.GREETING_NOTE, silence_note: live.SILENCE_NOTE, lang
            });
        } catch (err) {
            const detail = safeDetail(err && err.detail, null);
            console.error(`voice live session error: status=${err && err.status} detail=${detail}`);
            let msg = 'Canlı görüşme şu an başlatılamadı.';
            if (req.user && req.user.role === 'admin' && err && err.status) msg += ` (Yönetici bilgisi: Google ${err.status}: ${detail})`;
            res.status(502).json({ ok: false, error: msg });
        }
    });

    const toolLimiter = userLimiter('live-tool', 30, 'Çok fazla veri sorgusu. Bir dakika sonra tekrar deneyin.');
    app.post('/api/voice/live/tool', authMiddleware, featureGate(), toolLimiter, voiceDailyLimit, async (req, res) => {
        const t0 = Date.now();
        const uid = req.user.id;
        // Kullanım kaydı cevabı bekletmesin: sonuç modele hemen gider, kayıt arkadan yazılır.
        const logUsage = () => Promise.resolve()
            .then(() => recordAiUsage(uid, 'voice_assistant', 'live-data', 0, 0, req))
            .catch(err => console.error('voice live usage log error:', err && err.message));
        try {
            const b = req.body || {};
            const lang = LANGS[b.lang] ? b.lang : 'tr';
            const isTr = lang === 'tr';
            const compiled = isTr ? await lexicon.compiled().catch(() => null) : null;
            const aliases = liveAliases(uid);
            // Sonuçtaki marka ve model adları Türkçe yazımla gider (model İngilizce aksana kaymasın).
            const speakable = text => (isTr ? toLiveText(text, { compiled, aliases }) : text);
            const args = b.args && typeof b.args === 'object' && !Array.isArray(b.args) ? b.args : {};
            if (b.name === SALES_TOOL.name) {
                const latest = await latestPeriod();
                const r = await runSalesQuery(isTr ? salesArgsFromLive(args, compiled, aliases) : args, latest);
                logUsage();
                // Görsel tarayıcıda gösterilir (model görmez): adlar asıl yazımıyla kalır.
                return res.json({ ok: true, result: speakable(r.text), visual: signed(r.visual, uid), elapsed_ms: Date.now() - t0 });
            }
            if (b.name !== QUERY_TOOL.name) return res.status(400).json({ ok: false, error: 'Bilinmeyen araç' });
            let q = String(args.question || '').replace(/\s+/g, ' ').trim().slice(0, 500);
            if (!q) return res.json({ ok: true, result: 'Soru boş.' });
            if (isTr) q = fromLiveText(q, { compiled, aliases });
            const latestP = latestPeriod().catch(() => null);
            const [r, visual] = await Promise.all([
                resolveAssistantQuestion(q, `voice:${uid}`),
                latestP.then(latest => (latest ? visualForQuestion(q, latest) : null))
            ]);
            logUsage();
            const result = String((r && r.answer) || 'Veri bulunamadı.').slice(0, 6000);
            res.json({ ok: true, result: speakable(result), visual: signed(visual, uid), elapsed_ms: Date.now() - t0 });
        } catch (err) {
            logRouteError(req, err, 'POST /api/voice/live/tool');
            res.status(500).json({ ok: false, error: 'Veri sorgusu çalışmadı' });
        }
    });

    // Bekleme sözleri: modelle aynı sesle (Gemini, yöneticinin seçtiği ses) bir kez seslendirilip bellekte tutulur.
    // İstemci görüşme başında alır; soru biter bitmez ya da veri beklenirken çalar, böylece sessizlik kalmaz.
    const fillerCache = new Map(); // `${voice}|${lang}` -> { at, items } ya da { at, pending }
    async function fillersFor(cfg, lang) {
        const g = cfg.geminiTts || {};
        const key = `${g.voice || 'Sulafat'}|${g.model || ''}|${g.pace || ''}|${lang}`;
        const hit = fillerCache.get(key);
        if (hit && hit.items && hit.items.length) return hit.items;
        if (hit && hit.pending) return hit.pending;
        if (hit && Date.now() - hit.at < FILLER_RETRY_MS) return [];
        const pending = Promise.all(live.fillerTexts(lang).map(async f => {
            try {
                const r = await speakGemini({ key: g.key, model: g.model, voice: g.voice, pace: g.pace, style: g.style, lang }, f.text);
                const audio = r && r.audio ? Buffer.from(r.audio) : null;
                return audio && audio.length ? { kind: f.kind, text: f.text, mime: r.mime || 'audio/wav', audio: audio.toString('base64') } : null;
            } catch (err) {
                console.error('voice filler tts error:', safeDetail(err && (err.detail || err.message), cfg));
                return null;
            }
        })).then(list => {
            const items = list.filter(Boolean);
            fillerCache.set(key, { at: Date.now(), items });
            return items;
        });
        fillerCache.set(key, { at: Date.now(), pending });
        return pending;
    }
    app.get('/api/voice/live/fillers', authMiddleware, featureGate(), audioLimiter, async (req, res) => {
        try {
            const cfg = await store.getRuntime();
            if (!live.liveAvailable(cfg, liveEnv)) return res.json({ ok: true, items: [] });
            const lang = LANGS[req.query.lang] ? req.query.lang : 'tr';
            const items = await fillersFor(cfg, lang);
            res.set('Cache-Control', 'private, max-age=3600');
            res.json({ ok: true, items });
        } catch (err) {
            logRouteError(req, err, 'GET /api/voice/live/fillers');
            res.json({ ok: true, items: [] });
        }
    });

    app.post('/api/voice/transcribe', authMiddleware, featureGate(), validateVoiceAudio, audioLimiter, async (req, res) => {
        try {
            const cfg = await store.getRuntime();
            const engine = sttEngine(cfg);
            if (!engine) return res.status(409).json({ ok: false, error: 'Sunucu tarafı konuşma tanıma kapalı' });
            const text = engine === 'openai'
                ? await providers.transcribe(cfg.voiceKey, req.voiceAudio, req.voiceMime, req.voiceLang)
                : await transcribeGemini({ key: cfg.geminiTts.key }, req.voiceAudio, req.voiceMime, req.voiceLang);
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
            // part verilirse yalnızca o parça seslendirilir (akıcı okuma); verilmezse cevabın tamamı.
            const rawPart = req.body && req.body.part;
            const part = rawPart === undefined || rawPart === null ? null : Number(rawPart);
            if (part !== null && !(Number.isInteger(part) && part >= 0 && part < (a.parts || []).length)) return res.status(400).json({ ok: false, error: 'Geçersiz parça' });
            const key = part === null ? 'all' : part;
            const count = part === null ? a.spoken : (a.partSpoken[key] || 0);
            if (count >= MAX_SPEAK_PER_ANSWER) return res.status(429).json({ ok: false, error: 'Bu cevap zaten seslendirildi' });
            const cfg = await store.getRuntime();
            if (!cfg.configured || !SERVER_TTS.includes(cfg.ttsMode)) return res.status(409).json({ ok: false, error: 'Sunucu tarafı seslendirme kapalı' });
            if (part === null) a.spoken++; else a.partSpoken[key] = count + 1;
            let out;
            if (part !== null && a.pending[part]) {
                const p = a.pending[part];
                delete a.pending[part];
                out = await p;
                if (out instanceof Error) throw out;
            } else {
                out = await synthesize(cfg, part === null ? a.text.slice(0, MAX_SPEAK_CHARS) : a.parts[part], a.lang);
            }
            res.set('Content-Type', out.mime);
            res.set('Cache-Control', 'no-store');
            res.send(out.audio);
        } catch (err) {
            if (err instanceof providers.ProviderError) {
                console.error(`voice speak provider error: mode=tts status=${err.status} detail=${safeDetail(err.detail, await store.getRuntime().catch(() => null))}`);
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
        minimax_regions: Object.keys(MINIMAX_REGIONS),
        gemini_tts_models: GEMINI_TTS_MODELS,
        gemini_voices: GEMINI_VOICES,
        gemini_paces: GEMINI_PACES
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

    // Kayıtlı MiniMax veya Gemini ses ayarlarıyla kısa bir örnek cümle seslendirir (sağlayıcıda çok küçük bir ücret doğurur).
    app.post('/api/admin/console/ai-settings/test-voice', authMiddleware, requirePermission('ai.manage'), adminVoiceLimiter, async (req, res) => {
        let cfg = null;
        const b = req.body || {};
        const lang = LANGS[b.lang] ? b.lang : 'tr';
        let provider = 'minimax';
        try {
            cfg = await store.getRuntime();
            provider = TEST_VOICE_PROVIDERS[b.provider] ? b.provider : (cfg.ttsMode === 'gemini' ? 'gemini' : 'minimax');
            let detail;
            if (provider === 'gemini') {
                const g = cfg.geminiTts;
                if (!g || !g.key) {
                    return res.status(400).json({ ok: false, error: 'Google anahtarı yok. Ana sağlayıcı Google Gemini değilse ayrı bir Google (Gemini) anahtarı girip kaydedin.' });
                }
                detail = { model: g.model, voice: g.voice, pace: g.pace };
            } else {
                const m = cfg.minimaxTts;
                if (!m || !m.key || !m.host) {
                    return res.status(400).json({ ok: false, error: 'MiniMax anahtarı yok. Ana sağlayıcı MiniMax değilse ayrı bir MiniMax anahtarı girip kaydedin.' });
                }
                detail = { model: m.model, voice: m.voices[lang] };
            }
            const out = await synthesize(cfg, await toSpoken(VOICE_SAMPLES[lang], lang), lang, provider);
            await logAdminAudit(pool, req, 'ai_settings.test_voice', 'ai_settings', '1', Object.assign({ ok: true, provider, lang }, detail));
            res.set('Content-Type', out.mime);
            res.set('Cache-Control', 'no-store');
            res.send(out.audio);
        } catch (err) {
            if (err instanceof providers.ProviderError) {
                return res.status(502).json({ ok: false, error: `${TEST_VOICE_PROVIDERS[provider]} ${err.status} döndü: ${safeDetail(err.detail, cfg)}` });
            }
            logRouteError(req, err, 'POST /api/admin/console/ai-settings/test-voice');
            res.status(500).json({ ok: false, error: 'Sunucu hatası' });
        }
    });

    // ---------- yönetim paneli: Türkçe okunuş sözlüğü ----------
    const lexAdmin = [authMiddleware, requirePermission('ai.manage')];
    const idOk = id => /^\d{1,9}$/.test(String(id));

    app.get('/api/admin/console/ai-pronunciations', ...lexAdmin, async (req, res) => {
        try {
            res.json({ items: await lexicon.list() });
        } catch (err) {
            logRouteError(req, err, 'GET /api/admin/console/ai-pronunciations');
            res.status(500).json({ error: 'Sunucu hatası' });
        }
    });

    app.post('/api/admin/console/ai-pronunciations', ...lexAdmin, async (req, res) => {
        try {
            const v = validateEntry(req.body, false);
            if (v.error) return res.status(400).json({ error: v.error });
            const r = await lexicon.create(v.entry, req.user.id);
            if (r.error) return res.status(r.conflict ? 409 : 400).json({ error: r.error });
            await logAdminAudit(pool, req, 'ai_pronunciation.create', 'ai_pronunciations', String(r.row.id), { term: r.row.term });
            res.status(201).json({ item: r.row });
        } catch (err) {
            logRouteError(req, err, 'POST /api/admin/console/ai-pronunciations');
            res.status(500).json({ error: 'Sunucu hatası' });
        }
    });

    // Sağlayıcı çağrısı yapmadan, metnin nasıl okunacağını gösterir (ücretsiz).
    app.post('/api/admin/console/ai-pronunciations/preview', ...lexAdmin, async (req, res) => {
        try {
            const raw = req.body && req.body.text;
            if (typeof raw !== 'string' || !raw.trim()) return res.status(400).json({ error: 'Denenecek metni yazın' });
            const text = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, MAX_PREVIEW_CHARS);
            res.json({ text, speech: await toSpoken(text, 'tr') });
        } catch (err) {
            logRouteError(req, err, 'POST /api/admin/console/ai-pronunciations/preview');
            res.status(500).json({ error: 'Sunucu hatası' });
        }
    });

    // Uygulama verisinden öneri: en çok satan modellerin adları ve otomatik okunuşları (sözlükte olmayanlar).
    app.get('/api/admin/console/ai-pronunciations/suggestions', ...lexAdmin, async (req, res) => {
        try {
            const [rows, items] = await Promise.all([lexicon.suggestFromData(40), lexicon.list()]);
            const known = new Set(items.map(i => i.term.toLocaleLowerCase('tr-TR')));
            const out = [];
            for (const r of rows) {
                if (known.has(String(r.model).toLocaleLowerCase('tr-TR'))) continue;
                out.push({ brand: r.brand, model: r.model, qty: r.qty, auto: await toSpoken(r.model, 'tr') });
            }
            res.json({ items: out.slice(0, 30) });
        } catch (err) {
            logRouteError(req, err, 'GET /api/admin/console/ai-pronunciations/suggestions');
            res.status(500).json({ error: 'Sunucu hatası' });
        }
    });

    app.put('/api/admin/console/ai-pronunciations/:id', ...lexAdmin, async (req, res) => {
        try {
            if (!idOk(req.params.id)) return res.status(400).json({ error: 'Geçersiz kayıt' });
            const v = validateEntry(req.body, true);
            if (v.error) return res.status(400).json({ error: v.error });
            const r = await lexicon.update(req.params.id, v.entry, req.user.id);
            if (r.notFound) return res.status(404).json({ error: 'Kayıt bulunamadı' });
            if (r.error) return res.status(r.conflict ? 409 : 400).json({ error: r.error });
            await logAdminAudit(pool, req, 'ai_pronunciation.update', 'ai_pronunciations', String(r.row.id), { term: r.row.term, fields: Object.keys(v.entry) });
            res.json({ item: r.row });
        } catch (err) {
            logRouteError(req, err, 'PUT /api/admin/console/ai-pronunciations/:id');
            res.status(500).json({ error: 'Sunucu hatası' });
        }
    });

    app.delete('/api/admin/console/ai-pronunciations/:id', ...lexAdmin, async (req, res) => {
        try {
            if (!idOk(req.params.id)) return res.status(400).json({ error: 'Geçersiz kayıt' });
            const row = await lexicon.remove(req.params.id);
            if (!row) return res.status(404).json({ error: 'Kayıt bulunamadı' });
            await logAdminAudit(pool, req, 'ai_pronunciation.delete', 'ai_pronunciations', String(row.id), { term: row.term });
            res.json({ ok: true });
        } catch (err) {
            logRouteError(req, err, 'DELETE /api/admin/console/ai-pronunciations/:id');
            res.status(500).json({ error: 'Sunucu hatası' });
        }
    });

    return { store, toSpeechText, buildSystemPrompt };
};

