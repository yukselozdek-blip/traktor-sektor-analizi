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
const { toLiveText, toLiveDeclaration } = require('./tr-speech');

const LIVE_WS_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const TOKEN_URLS = [
    'https://generativelanguage.googleapis.com/v1beta/auth_tokens',
    'https://generativelanguage.googleapis.com/v1alpha/auth_tokens'
];
// İlk model bağlanamazsa istemci ikinciyi dener. VOICE_LIVE_MODEL ile değiştirilebilir.
const DEFAULT_LIVE_MODELS = ['gemini-3.8-live', 'gemini-3.1-flash-live-preview'];
const SESSION_MINUTES = 30;
const CONNECT_WINDOW_SECONDS = 90;
const SILENCE_MS = 500;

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
        'When you need data, call query_sales or query_app_data right away. Say a very short filler such as "Hemen bakıyorum." only if you can say it instantly; if you say nothing, the app plays one for you while the data loads.',
        'When the tool result arrives, start directly with the main figure or the answer in the first sentence. Do not repeat a filler and do not repeat the question.',
        'For every question about units sold, totals, market share, rankings, trends or provinces, call query_sales, never query_app_data. When the person asks to see a chart, table or map, call query_sales again with the matching template even if you already know the figures, because only that call puts them on the screen.',
        'query_sales also opens its figures full screen while you keep talking. Pick the template that fits the question (market_share, top_models, province_map, monthly_trend, yearly_trend, hp_segments, brand_comparison, region_split, drive_split, year_over_year, or table when they ask for a table) and ask only for what they asked, so the screen stays simple. Never read a whole list aloud: give the top two or three; you may say once that the rest is on the screen.',
        'If the person asks for several views at once (for example a table, a chart and a map), call query_sales once and list them in views in the order they said; the screen opens on the first and they can swipe to the others. A ranking for one province also has a map view that highlights that province on the Turkey map; there is no district-level data.',
        'Call hide_visual when the person asks to close the screen, or when the conversation moves to a topic the screen no longer shows. The person can also close it themselves.',
        'If the person asks to send what is on the screen by e-mail or WhatsApp (for example "bunu bana mail at", "WhatsApp\'tan gönder"), call send_visual. For e-mail to themselves use recipient "self"; it goes to the e-mail address of their account. If they want it sent to another e-mail address, use recipient "other": a box opens on the screen where they type the address; never take an e-mail address or phone number by voice. For WhatsApp a green button opens on the screen; they tap it, pick the person in WhatsApp and send. After the tool returns, tell them in one short sentence what happened or what to tap, using the tool result.',
        'If you misheard a number or it sounds impossible (for example "bin yüz on beygir"), pass it to the tool anyway; the tool will correct obvious slips and tell you, and you say the assumption aloud. If nothing comes back or there is no data, say so plainly.',
        'If you could not hear or understand, kindly ask them to repeat. If they are silent or unsure, suggest one or two example questions, such as "Geçen ay en çok satan marka hangisi?" or "Konya\'da hangi traktörler satılıyor?"',
        'When the conversation starts you will receive a note that the person opened the call. Greet them in one or two short sentences, say they can simply speak and interrupt you anytime, and give one example question. Do not mention the note.',
        'If you receive a note that the person has been silent, check in gently in one short sentence (for example ask whether they are still there) and offer one example question. Do not mention the note.'
    ],
    en: [
        'This is a live voice conversation. The person may know nothing about technology, so be patient, warm and encouraging, and guide them.',
        'Keep each reply short (one to three sentences) and end with a gentle offer or question when it helps.',
        'When you need data, call query_sales or query_app_data right away; the app plays a short filler while the data loads.',
        'When the tool result arrives, start directly with the main figure or the answer. Do not repeat a filler.',
        'For every question about units sold, totals, market share, rankings, trends or provinces, call query_sales, never query_app_data. When asked to see a chart, table or map, call query_sales again with the matching template.',
        'query_sales opens its figures full screen while you keep talking; pick the template that fits the question and show only what was asked. Do not read whole lists aloud. Call hide_visual when asked to close it or when the topic moves on.',
        'If the person asks to send what is on the screen by e-mail or WhatsApp, call send_visual (recipient "self" for their own e-mail, "other" when they want another address; they type it on the screen, never take addresses or phone numbers by voice). Then tell them in one short sentence what happened or what to tap.',
        'If you could not hear or understand, kindly ask them to repeat. If they are silent or unsure, suggest an example question.',
        'When the conversation starts you will receive a note that the person opened the call. Greet them briefly, say they can simply speak and interrupt you anytime, and give one example question. Do not mention the note.',
        'If you receive a note that the person has been silent, check in gently in one short sentence and offer one example question. Do not mention the note.'
    ]
};
LIVE_GUIDE.zh = LIVE_GUIDE.en;

// Ekrandaki görseli kapatır. Tarayıcıda çalışır. Boş şema bazı modellerde reddedildiği için isteğe bağlı bir alanı var.
const HIDE_VISUAL_TOOL = {
    name: 'hide_visual',
    description: 'Close the full-screen chart, table or map. Call it when the person asks to close it or when the conversation moves to a topic it no longer shows.',
    parameters: {
        type: 'object',
        properties: { reason: { type: 'string', description: 'Optional: asked or topic_changed' } }
    }
};

// Ekrandaki görseli e-posta ya da WhatsApp ile gönderir. Tarayıcıda çalışır: e-posta sunucudan gider,
// WhatsApp için ekranda düğme açılır (kişi dokunur, WhatsApp'ta alıcıyı kendisi seçer).
const SEND_VISUAL_TOOL = {
    name: 'send_visual',
    description: 'Send the chart, table or map that is on the screen (or was shown last) by e-mail or WhatsApp. Call it when the person asks to send, mail or share it. recipient self = the e-mail address of their own account; other = they type another address on the screen.',
    parameters: {
        type: 'object',
        properties: {
            channel: { type: 'string', enum: ['email', 'whatsapp'], description: 'email or whatsapp' },
            recipient: { type: 'string', enum: ['self', 'other'], description: 'For e-mail: self (their own address, default) or other (they type the address on screen)' }
        },
        required: ['channel']
    }
};

const GREETING_NOTE = '(Kullanıcı sesli görüşmeyi şimdi başlattı.)';
const SILENCE_NOTE = '(Kullanıcı bir süredir sessiz.)';

// Türkçe okunuş: doğal sesli model İngilizce yazımı gördüğünde İngilizce aksanla okuyor. Bu yüzden modelin gördüğü
// her metinde (talimat, araç açıklaması, araç sonucu) marka adları Türkçe okunuşla, model kodlarının harfleri Türkçe
// harf adlarıyla yazılır (tr-speech toLiveText). Bu talimat yalnızca bunu ve kişinin sesle söylediği kodları anlatır.
const TR_LETTERS = 'A = a, B = be, C = ce, Ç = çe, D = de, E = e, F = fe, G = ge, H = he, I = ı, İ = i, J = je, K = ka, L = le, M = me, N = ne, O = o, Ö = ö, P = pe, R = re, S = se, Ş = şe, T = te, U = u, Ü = ü, V = ve, W = çift ve, X = iks, Y = ye, Z = ze';
const MAX_GUIDE_ENTRIES = 200;
function pronunciationGuide(lexicon) {
    const lines = [
        'Pronunciation (very important): you are a native Turkish speaker. Always speak with a native Turkish accent and Turkish phonetics, never with an English accent, not even for foreign brand names, model names, abbreviations or single letters.',
        'Brand names: read every brand exactly as it is written, letter by letter with Turkish sounds, the way people in Turkey say it, and never imitate the English pronunciation. For example, say "Masey Ferguson" just as it is written.',
        'Model codes in these instructions and in tool results are already written the way they sound in Turkish, for example "te de 5 110" or "5050 e". Say them exactly as written: Turkish letter names and Turkish numbers ("te de beş yüz on", "beş bin elli e"). When you pass a brand or a model to a tool, write it the same way you saw it.',
        `If the person says a model code aloud, read its letters with these Turkish letter names: ${TR_LETTERS}.`
    ];
    const names = Array.from(new Set((Array.isArray(lexicon) ? lexicon : [])
        .filter(e => e && e.term && e.say && !/\d/.test(e.term) && /^\p{Lu}/u.test(String(e.say)))
        .map(e => String(e.say).slice(0, 80))))
        .slice(0, MAX_GUIDE_ENTRIES);
    if (names.length) lines.push(`Brand names, written the way you say them: ${names.join(', ')}.`);
    return lines.join('\n');
}

// Eski biçim: sonuca okunuş ipuçları satırı. Canlı görüşme artık metni doğrudan Türkçe yazımla gönderiyor;
// bu işlev geriye dönük uyumluluk için duruyor.
function withSpeechHints(result, hints) {
    if (!Array.isArray(hints) || !hints.length) return result;
    return `${result}\n\nSesli okunuş: ${hints.map(([w, say]) => `${w} = "${say}"`).join('; ')}`;
}

// Bekleme sözleri: model veriyi beklerken sessizlik olmasın diye istemci, modelle aynı sesle önceden hazırlanmış
// bu kısa cümleleri çalar. start: soru biter bitmez / araç çağrılınca; wait: sonuç birkaç saniyede gelmezse.
const FILLERS = {
    tr: {
        start: ['Hemen bakıyorum.', 'Bir saniye, rakamlara bakıyorum.', 'Tamam, hemen kontrol ediyorum.'],
        wait: ['Rakamları topluyorum, az kaldı.']
    },
    en: {
        start: ['Let me check.', 'One moment, looking at the numbers.'],
        wait: ['Pulling the figures together, almost there.']
    }
};
function fillerTexts(lang) {
    const f = FILLERS[lang] || FILLERS.tr;
    return f.start.map(text => ({ kind: 'start', text })).concat(f.wait.map(text => ({ kind: 'wait', text })));
}

// İstemcinin bağlantıda göndereceği ayar iletisi (camelCase, WebSocket biçimi).
// compiled: derlenmiş okunuş sözlüğü; aliases: Map, bu görüşmede yazımı değişen model kodları buraya kaydedilir.
function buildLiveSetup({ model, lang, latest, persona, voice, webSearch, queryTool, resumeHandle, lexicon, compiled, aliases }) {
    const isTr = (lang || 'tr') === 'tr';
    const speakable = text => (isTr ? toLiveText(text, { compiled, aliases }) : text);
    let system = speakable([buildSystemPrompt(lang, latest, persona)].concat(LIVE_GUIDE[lang] || LIVE_GUIDE.tr).join('\n\n'));
    if (isTr) system += `\n\n${pronunciationGuide(lexicon || (compiled && compiled.list))}`;
    const decl = { name: queryTool.name, description: queryTool.description, parameters: queryTool.parameters };
    const tools = [{ functionDeclarations: [isTr ? toLiveDeclaration(decl, { compiled, aliases }) : decl] }];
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
                // Söz ~0,5 sn sessizlikte modele geçer (eskiden 0,8 sn): cevap daha erken başlar.
                silenceDurationMs: SILENCE_MS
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

module.exports = { LIVE_WS_URL, HIDE_VISUAL_TOOL, SEND_VISUAL_TOOL, GREETING_NOTE, SILENCE_NOTE, SILENCE_MS, FILLERS, fillerTexts, pronunciationGuide, withSpeechHints, liveModels, liveAvailable, buildLiveSetup, createLiveToken, DEFAULT_LIVE_MODELS };
