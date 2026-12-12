'use strict';
// ============================================
// CANLI SESLİ GÖRÜŞME (Gemini Live API)
// ============================================
// Eski zincir (kayıt -> yazıya çevirme -> cevap -> seslendirme) her soruda birkaç saniye bekletiyordu.
// Canlı görüşmede tarayıcı sesini doğrudan Gemini'ye akıtır, cevap da ses olarak akar: konuşma bitince
// cevap hemen başlar, kullanıcı söze girebilir (model susar), mikrofon görüşme boyunca açık kalır.
//
// Güvenlik: Google anahtarı tarayıcıya hiç gitmez. Sunucu tek kullanımlık, kısa ömürlü bir jeton üretir
// (model ve yalnız-ses çıkışı jetona kilitli). Uygulama verisi aracı (query_app_data) tarayıcıdan gelen
// çağrıyla sunucuda, kullanıcının kendi yetkisiyle çalışır.
const { buildSystemPrompt } = require('./voice-text');

const LIVE_WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const TOKEN_URLS = [
    'https://generativelanguage.googleapis.com/v1beta/auth_tokens',
    'https://generativelanguage.googleapis.com/v1alpha/auth_tokens'
];
// İlk model bağlanamazsa istemci ikinciyi dener. VOICE_LIVE_MODEL ile değiştirilebilir.
const DEFAULT_LIVE_MODELS = ['gemini-3.8-live', 'gemini-3.1-flash-live-preview'];
const SESSION_MINUTES = 30;
const CONNECT_WINDOW_SECONDS = 90;

function liveModels(env = process.env) {
    const own = String(env.VOICE_LIVE_MODEL || '').trim();
    const list = own ? [own].concat(DEFAULT_LIVE_MODELS.filter(m => m !== own)) : DEFAULT_LIVE_MODELS.slice();
    return list.filter(m => /^[a-z0-9.\-]{3,80}$/.test(m)).slice(0, 3);
}

// Canlı görüşme açık mı: asistan yapılandırılmış, bir Google (Gemini) anahtarı var, kapatılmamış.
function liveAvailable(cfg, env = process.env) {
    if (String(env.VOICE_LIVE || '').toLowerCase() === 'off') return false;
    return !!(cfg && cfg.configured && cfg.geminiTts && cfg.geminiTts.key);
}

const LIVE_GUIDE = {
    tr: [
        'This is a live voice conversation. The person may know nothing about technology, so be patient, warm and encouraging, and guide them.',
        'Speak natural, everyday Turkish at a calm pace. Keep each reply short (one to three sentences) and end with a gentle offer or question when it helps, so the person knows they can keep talking.',
        'Before you call query_sales or query_app_data, say a very short filler first, for example "Hemen bakıyorum." Then give the answer.',
        'If you misheard a number or it sounds impossible (for example "bin yüz on beygir"), pass it to the tool anyway; the tool will correct obvious slips and tell you, and you say the assumption aloud. If nothing comes back or there is no data, say so plainly.',
        'If you could not hear or understand, kindly ask them to repeat. If they are silent or unsure, suggest one or two example questions, such as "Geçen ay en çok satan marka hangisi?" or "Konya\'da hangi traktörler satılıyor?"',
        'When the conversation starts you will receive a note that the person opened the call. Greet them in one or two short sentences, say they can simply speak and interrupt you anytime, and give one example question. Do not mention the note.',
        'If you receive a note that the person has been silent, check in gently in one short sentence (for example ask whether they are still there) and offer one example question. Do not mention the note.'
    ],
    en: [
        'This is a live voice conversation. The person may know nothing about technology, so be patient, warm and encouraging, and guide them.',
        'Keep each reply short (one to three sentences) and end with a gentle offer or question when it helps.',
        'Before you call query_sales or query_app_data, say a very short filler such as "Let me check." Then give the answer.',
        'If you could not hear or understand, kindly ask them to repeat. If they are silent or unsure, suggest an example question.',
        'When the conversation starts you will receive a note that the person opened the call. Greet them briefly, say they can simply speak and interrupt you anytime, and give one example question. Do not mention the note.',
        'If you receive a note that the person has been silent, check in gently in one short sentence and offer one example question. Do not mention the note.'
    ]
};
LIVE_GUIDE.zh = LIVE_GUIDE.en;

const GREETING_NOTE = '(Kullanıcı sesli görüşmeyi şimdi başlattı.)';
const SILENCE_NOTE = '(Kullanıcı bir süredir sessiz.)';

// Türkçe okunuş: yerli modelin ağzından marka adları ve model kodları İngilizce aksanla çıkmasın.
// Harflerin Türkçe adları sabit; marka/model okunuşları yönetim panelindeki okunuş sözlüğünden gelir.
const TR_LETTERS = 'A = a, B = be, C = ce, Ç = çe, D = de, E = e, F = fe, G = ge, H = he, I = ı, İ = i, J = je, K = ka, L = le, M = me, N = ne, O = o, Ö = ö, P = pe, R = re, S = se, Ş = şe, T = te, U = u, Ü = ü, V = ve, W = çift ve, X = iks, Y = ye, Z = ze';
const MAX_GUIDE_ENTRIES = 200;
function pronunciationGuide(lexicon) {
    const lines = [
        'Pronunciation (very important): always speak with a native Turkish accent and Turkish phonetics. Never switch to an English accent, not even for foreign brand names, model names, abbreviations or single letters.',
        `Read the letters in model codes and abbreviations one by one with their Turkish letter names: ${TR_LETTERS}. Read numbers in Turkish. Examples: TD5 = "te de beş", T6.180 = "te altı yüz seksen", MF 240 = "me fe iki yüz kırk", 5050E = "beş bin elli e".`,
        'Tool results may end with a "Sesli okunuş" line that tells you how to say names in that result; follow it exactly.'
    ];
    const list = (Array.isArray(lexicon) ? lexicon : [])
        .filter(e => e && e.term && e.say)
        .slice(0, MAX_GUIDE_ENTRIES)
        .map(e => `${String(e.term).slice(0, 80)} = "${String(e.say).slice(0, 160)}"`);
    if (list.length) lines.push(`Say these names exactly like the Turkish spelling in quotes (written form = how to say it): ${list.join('; ')}.`);
    return lines.join('\n');
}

// Veri aracı sonucuna okunuş ipuçları eklenir; asıl metin (ve sorgulanabilir adlar) değişmez.
function withSpeechHints(result, hints) {
    if (!Array.isArray(hints) || !hints.length) return result;
    return `${result}\n\nSesli okunuş: ${hints.map(([w, say]) => `${w} = "${say}"`).join('; ')}`;
}

// İstemcinin bağlantıda göndereceği ayar iletisi (camelCase, WebSocket biçimi).
function buildLiveSetup({ model, lang, latest, persona, voice, webSearch, queryTool, resumeHandle, lexicon }) {
    const parts = [buildSystemPrompt(lang, latest, persona)].concat(LIVE_GUIDE[lang] || LIVE_GUIDE.tr);
    if ((lang || 'tr') === 'tr') parts.push(pronunciationGuide(lexicon));
    const system = parts.join('\n\n');
    const tools = [{ functionDeclarations: [{ name: queryTool.name, description: queryTool.description, parameters: queryTool.parameters }] }];
    if (webSearch) tools.push({ googleSearch: {} });
    const setup = {
        model: `models/${model}`,
        generationConfig: {
            responseModalities: ['AUDIO'],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice || 'Sulafat' } } }
        },
        systemInstruction: { parts: [{ text: system }] },
        tools,
        realtimeInputConfig: {
            automaticActivityDetection: {
                // Başlangıç duyarlılığı düşük: hoparlörden gelen kendi sesiyle sözü kesilmesin.
                startOfSpeechSensitivity: 'START_SENSITIVITY_LOW',
                prefixPaddingMs: 120,
                // Yavaş konuşanlar için düşünme payı: ~0,8 sn sessizlikte söz modele geçer.
                silenceDurationMs: 800
            },
            activityHandling: 'START_OF_ACTIVITY_INTERRUPTS'
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        contextWindowCompression: { slidingWindow: {} },
        sessionResumption: resumeHandle ? { handle: String(resumeHandle) } : {}
    };
    return setup;
}

// Tek kullanımlık jeton. Model ve yalnız-ses çıkışı jetona kilitli; anahtar istemciye gitmez.
async function createLiveToken(key, model, fetchImpl = fetch, now = Date.now()) {
    const body = {
        uses: 1,
        expireTime: new Date(now + SESSION_MINUTES * 60 * 1000).toISOString(),
        newSessionExpireTime: new Date(now + CONNECT_WINDOW_SECONDS * 1000).toISOString(),
        liveConnectConstraints: {
            model: `models/${model}`,
            config: { responseModalities: ['AUDIO'], sessionResumption: {} }
        }
    };
    let lastErr = null;
    for (const url of TOKEN_URLS) {
        let res;
        try {
            res = await fetchImpl(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(15000)
            });
        } catch (err) {
            lastErr = { status: 504, detail: String(err && err.message || 'bağlantı hatası') };
            continue;
        }
        const text = await res.text();
        if (res.ok) {
            let data = null;
            try { data = JSON.parse(text); } catch (_) { data = null; }
            const token = data && typeof data.name === 'string' ? data.name : '';
            if (token) return { token, expiresAt: body.expireTime };
            lastErr = { status: 502, detail: 'jeton yanıtı boş' };
            continue;
        }
        lastErr = { status: res.status, detail: text.split(key).join('[anahtar]').slice(0, 300) };
        if (res.status !== 404) break; // yalnızca uç bulunamazsa diğer sürümü dene
    }
    const e = new Error('canlı görüşme jetonu alınamadı');
    e.status = lastErr ? lastErr.status : 502;
    e.detail = lastErr ? lastErr.detail : '';
    throw e;
}

module.exports = { LIVE_WS_URL, GREETING_NOTE, SILENCE_NOTE, pronunciationGuide, withSpeechHints, liveModels, liveAvailable, buildLiveSetup, createLiveToken, DEFAULT_LIVE_MODELS };
