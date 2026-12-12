'use strict';
// Yapay zekâ araçları ayarları (ai_settings, tek satır). Sesli asistanın sağlayıcı/model/anahtar bilgisi burada.
// Güvenlik:
//  - API anahtarları AES-256-GCM ile şifrelenir; şifreleme anahtarı AI_SETTINGS_ENC_KEY (yoksa JWT_SECRET) türevidir.
//  - Düz metin anahtar yalnızca sunucu belleğinde, sağlayıcı çağrısı anında çözülür; API yanıtlarına ve günlüklere girmez.
//  - Yönetim paneline yalnızca maskeli görünüm (son 4 karakter) döner.
const crypto = require('crypto');

const PROVIDERS = {
    openai: {
        label: 'OpenAI',
        models: ['gpt-5', 'gpt-5-mini', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o-mini'],
        web_search: true,
        key_hint: 'sk-...'
    },
    anthropic: {
        label: 'Anthropic Claude',
        models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
        web_search: true,
        key_hint: 'sk-ant-...'
    },
    gemini: {
        label: 'Google Gemini',
        models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'],
        web_search: true,
        key_hint: 'AIza...'
    },
    openai_compatible: {
        label: 'OpenAI uyumlu (MiniMax, Groq, DeepSeek, OpenRouter vb.)',
        models: [],
        web_search: false,
        needs_base_url: true,
        key_hint: ''
    }
};
const PROVIDER_KEYS = Object.keys(PROVIDERS);
const STT_MODES = ['browser', 'openai'];
const TTS_MODES = ['browser', 'openai', 'minimax', 'gemini'];
const TTS_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];
// MiniMax seslendirme (T2A v2). Ses kimlikleri MiniMax'in sistem ses listesinden; klonlanmış/özel sesler de yazılabilir.
const MINIMAX_TTS_MODELS = ['speech-2.8-turbo', 'speech-2.8-hd', 'speech-2.6-turbo', 'speech-2.6-hd'];
const MINIMAX_VOICES = {
    tr: ['Turkish_CalmWoman', 'Turkish_Trustworthyman'],
    en: ['English_CalmWoman', 'English_Graceful_Lady', 'English_radiant_girl', 'English_Gentle-voiced_man', 'English_magnetic_voiced_man', 'English_Diligent_Man'],
    zh: ['Chinese (Mandarin)_Mature_Woman', 'Chinese (Mandarin)_Sweet_Lady', 'Chinese (Mandarin)_Warm_Girl', 'Chinese (Mandarin)_Gentleman', 'Chinese (Mandarin)_Male_Announcer', 'Chinese (Mandarin)_Gentle_Youth']
};
const MINIMAX_DEFAULT_VOICES = { tr: 'Turkish_CalmWoman', en: 'English_CalmWoman', zh: 'Chinese (Mandarin)_Mature_Woman' };
const MINIMAX_REGIONS = { global: 'https://api.minimax.io', china: 'https://api.minimaxi.com' };
const VOICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9 ()_.\-]{0,99}$/;
// Google Gemini seslendirme (generateContent + responseModalities AUDIO). Türkçe dahil dil otomatik algılanır;
// hız ve ton sayıyla değil, stil metniyle (speech_metadata.style) yönlendirilir.
const GEMINI_TTS_MODELS = ['gemini-3.8-flash-tts', 'gemini-3.8-flash-lite-tts', 'gemini-2.5-pro-preview-tts'];
const GEMINI_VOICES = ['Sulafat', 'Achird', 'Kore', 'Aoede', 'Leda', 'Despina', 'Callirrhoe', 'Autonoe', 'Erinome', 'Laomedeia',
    'Achernar', 'Gacrux', 'Pulcherrima', 'Vindemiatrix', 'Sadachbia', 'Zephyr', 'Puck', 'Charon', 'Fenrir', 'Orus',
    'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Algenib', 'Rasalgethi', 'Alnilam', 'Schedar', 'Zubenelgenubi', 'Sadaltager'];
const GEMINI_PACES = ['normal', 'slow', 'fast'];
const MAX_GEMINI_STYLE = 300;
const KEY_FIELDS = [['api_key', 'clear_api_key'], ['voice_api_key', 'clear_voice_api_key'], ['minimax_api_key', 'clear_minimax_api_key'],
    ['gemini_api_key', 'clear_gemini_api_key']];

// Kayıtlı uç nokta adresi MiniMax'e mi ait? (api.minimax.io, api-uw.minimax.io, api.minimaxi.com ...)
function minimaxOrigin(baseUrl) {
    try {
        const u = new URL(String(baseUrl || ''));
        if (u.protocol !== 'https:') return null;
        const h = u.hostname.toLowerCase();
        if (h === 'minimax.io' || h.endsWith('.minimax.io') || h === 'minimaxi.com' || h.endsWith('.minimaxi.com')) return u.origin;
    } catch (_) { /* geçersiz adres */ }
    return null;
}

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\/-]{0,119}$/;
const MAX_KEY_LEN = 400;
const MAX_PERSONA = 2000;
const CACHE_MS = 30 * 1000;

const encKey = () => crypto.createHash('sha256')
    .update('ai-settings:' + (process.env.AI_SETTINGS_ENC_KEY || process.env.JWT_SECRET || ''))
    .digest();

function encrypt(plain) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
    const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), ct].map(b => b.toString('base64')).join('.');
}

// Çözülemeyen (ör. JWT_SECRET değişmiş) anahtar null döner; çağıran "anahtar yok" sayar.
function decrypt(blob) {
    if (!blob) return null;
    try {
        const [iv, tag, ct] = String(blob).split('.').map(p => Buffer.from(p, 'base64'));
        const d = crypto.createDecipheriv('aes-256-gcm', encKey(), iv);
        d.setAuthTag(tag);
        return Buffer.concat([d.update(ct), d.final()]).toString('utf8');
    } catch (_) {
        return null;
    }
}

const last4 = key => String(key).slice(-4);

// Kullanıcının yazdığı uç nokta yalnızca https ve herkese açık bir ana makine olabilir (iç ağa istek atılmasın).
function validateBaseUrl(raw) {
    let u;
    try { u = new URL(String(raw || '').trim()); } catch (_) { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    const h = u.hostname.toLowerCase();
    if (!h.includes('.') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')
        || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.startsWith('[')) return null;
    u.hash = '';
    u.search = '';
    return u.toString().replace(/\/$/, '');
}

// Sağlayıcı hata metinlerinde anahtar parçası olabilir: günlüğe/yöneticiye yazmadan önce maskele.
function redactSecrets(text) {
    return String(text == null ? '' : text)
        .replace(/(sk-ant-|sk-proj-|sk-|AIza|gsk_|xai-|Bearer\s+)[A-Za-z0-9_\-.]{6,}/g, '$1***')
        .replace(/[A-Za-z0-9_\-]{40,}/g, '***')
        .slice(0, 300);
}

function createAiSettingsStore(pool) {
    let cache = null;
    let cacheAt = 0;

    async function loadRow() {
        if (cache && Date.now() - cacheAt < CACHE_MS) return cache;
        let row = null;
        try {
            const r = await pool.query('SELECT * FROM ai_settings WHERE id = 1');
            row = r.rows[0] || null;
        } catch (err) {
            if (err && err.code === '42P01') row = null; // tablo henüz yok (migration öncesi)
            else throw err;
        }
        cache = row;
        cacheAt = Date.now();
        return row;
    }

    function invalidate() { cache = null; cacheAt = 0; }

    // Sunucu içi kullanım: çözülmüş anahtarlar dahil. ASLA istemciye gönderilmez.
    async function getRuntime() {
        const row = await loadRow();
        if (!row) return { configured: false, enabled: false };
        const apiKey = decrypt(row.api_key_enc);
        const voiceKeyOwn = decrypt(row.voice_api_key_enc);
        const voiceKey = voiceKeyOwn || (row.provider === 'openai' ? apiKey : null);
        // MiniMax sesi: ayrı anahtar varsa o (seçilen bölgenin adresiyle); yoksa ana sağlayıcı MiniMax ise onun anahtarı ve adresi.
        const mainMinimax = row.provider === 'openai_compatible' ? minimaxOrigin(row.base_url) : null;
        const minimaxOwn = decrypt(row.minimax_api_key_enc);
        const minimaxKey = minimaxOwn || (mainMinimax ? apiKey : null);
        const minimaxHost = minimaxOwn ? (MINIMAX_REGIONS[row.minimax_region] || MINIMAX_REGIONS.global) : mainMinimax;
        // Gemini sesi: ayrı Google anahtarı varsa o; yoksa ana sağlayıcı Gemini ise aynı Google anahtarı.
        const geminiKey = decrypt(row.gemini_api_key_enc) || (row.provider === 'gemini' ? apiKey : null);
        const configured = !!(row.enabled && apiKey && row.model && PROVIDERS[row.provider]
            && (!PROVIDERS[row.provider].needs_base_url || row.base_url));
        return {
            configured,
            enabled: !!row.enabled,
            provider: row.provider,
            model: row.model,
            baseUrl: row.base_url || '',
            apiKey,
            voiceKey,
            webSearch: !!row.web_search && !!(PROVIDERS[row.provider] && PROVIDERS[row.provider].web_search),
            sttMode: row.stt_mode === 'openai' && voiceKey ? 'openai' : 'browser',
            ttsMode: row.tts_mode === 'openai' && voiceKey ? 'openai'
                : (row.tts_mode === 'minimax' && minimaxKey && minimaxHost ? 'minimax'
                    : (row.tts_mode === 'gemini' && geminiKey ? 'gemini' : 'browser')),
            geminiTts: {
                key: geminiKey,
                model: GEMINI_TTS_MODELS.includes(row.gemini_tts_model) ? row.gemini_tts_model : GEMINI_TTS_MODELS[0],
                voice: GEMINI_VOICES.includes(row.gemini_voice) ? row.gemini_voice : GEMINI_VOICES[0],
                pace: GEMINI_PACES.includes(row.gemini_pace) ? row.gemini_pace : 'normal',
                style: row.gemini_style || ''
            },
            minimaxTts: {
                key: minimaxKey,
                host: minimaxHost,
                model: MINIMAX_TTS_MODELS.includes(row.minimax_tts_model) ? row.minimax_tts_model : MINIMAX_TTS_MODELS[0],
                voices: {
                    tr: row.minimax_voice_tr || MINIMAX_DEFAULT_VOICES.tr,
                    en: row.minimax_voice_en || MINIMAX_DEFAULT_VOICES.en,
                    zh: row.minimax_voice_zh || MINIMAX_DEFAULT_VOICES.zh
                }
            },
            ttsVoice: TTS_VOICES.includes(row.tts_voice) ? row.tts_voice : 'alloy',
            dailyLimit: Number.isFinite(Number(row.daily_limit)) ? Number(row.daily_limit) : 50,
            persona: row.persona || ''
        };
    }

    // Yönetim paneli görünümü: anahtar yok, yalnızca maske.
    async function getAdminView() {
        const row = (await loadRow()) || {};
        const keyBroken = !!(row.api_key_enc && !decrypt(row.api_key_enc));
        const voiceBroken = !!(row.voice_api_key_enc && !decrypt(row.voice_api_key_enc));
        const mmBroken = !!(row.minimax_api_key_enc && !decrypt(row.minimax_api_key_enc));
        const gmBroken = !!(row.gemini_api_key_enc && !decrypt(row.gemini_api_key_enc));
        // Ayrı OpenAI ses anahtarı ana anahtarın aynısıysa ve ana sağlayıcı OpenAI değilse, OpenAI ses seçenekleri çalışmaz.
        const voicePlain = row.voice_api_key_enc && !voiceBroken ? decrypt(row.voice_api_key_enc) : null;
        const mainPlain = row.api_key_enc && !keyBroken ? decrypt(row.api_key_enc) : null;
        const voiceSameAsMain = !!(voicePlain && mainPlain && voicePlain === mainPlain && row.provider !== 'openai');
        return {
            enabled: !!row.enabled,
            provider: row.provider || 'openai',
            model: row.model || '',
            base_url: row.base_url || '',
            api_key_set: !!row.api_key_enc && !keyBroken,
            api_key_masked: row.api_key_enc && !keyBroken ? '••••' + (row.api_key_last4 || '') : '',
            api_key_unreadable: keyBroken,
            voice_api_key_set: !!row.voice_api_key_enc && !voiceBroken,
            voice_api_key_masked: row.voice_api_key_enc && !voiceBroken ? '••••' + (row.voice_api_key_last4 || '') : '',
            voice_api_key_unreadable: voiceBroken,
            voice_key_same_as_main: voiceSameAsMain,
            web_search: row.web_search !== false,
            stt_mode: row.stt_mode || 'browser',
            tts_mode: row.tts_mode || 'browser',
            tts_voice: row.tts_voice || 'alloy',
            minimax_api_key_set: !!row.minimax_api_key_enc && !mmBroken,
            minimax_api_key_masked: row.minimax_api_key_enc && !mmBroken ? '••••' + (row.minimax_api_key_last4 || '') : '',
            minimax_api_key_unreadable: mmBroken,
            minimax_main_key_usable: !!(row.provider === 'openai_compatible' && minimaxOrigin(row.base_url) && row.api_key_enc && !keyBroken),
            minimax_region: MINIMAX_REGIONS[row.minimax_region] ? row.minimax_region : 'global',
            minimax_tts_model: row.minimax_tts_model || MINIMAX_TTS_MODELS[0],
            minimax_voice_tr: row.minimax_voice_tr || MINIMAX_DEFAULT_VOICES.tr,
            minimax_voice_en: row.minimax_voice_en || MINIMAX_DEFAULT_VOICES.en,
            minimax_voice_zh: row.minimax_voice_zh || MINIMAX_DEFAULT_VOICES.zh,
            gemini_api_key_set: !!row.gemini_api_key_enc && !gmBroken,
            gemini_api_key_masked: row.gemini_api_key_enc && !gmBroken ? '••••' + (row.gemini_api_key_last4 || '') : '',
            gemini_api_key_unreadable: gmBroken,
            gemini_main_key_usable: !!(row.provider === 'gemini' && row.api_key_enc && !keyBroken),
            gemini_tts_model: GEMINI_TTS_MODELS.includes(row.gemini_tts_model) ? row.gemini_tts_model : GEMINI_TTS_MODELS[0],
            gemini_voice: GEMINI_VOICES.includes(row.gemini_voice) ? row.gemini_voice : GEMINI_VOICES[0],
            gemini_pace: GEMINI_PACES.includes(row.gemini_pace) ? row.gemini_pace : 'normal',
            gemini_style: row.gemini_style || '',
            daily_limit: row.daily_limit == null ? 50 : Number(row.daily_limit),
            persona: row.persona || '',
            updated_at: row.updated_at || null
        };
    }

    // Gövdeyi doğrular; hata varsa { error } döner. Anahtar alanı boş bırakılırsa mevcut anahtar korunur.
    function validatePatch(body) {
        const b = body && typeof body === 'object' ? body : {};
        const out = {};
        if (b.enabled !== undefined) {
            if (typeof b.enabled !== 'boolean') return { error: 'enabled true/false olmalı' };
            out.enabled = b.enabled;
        }
        if (b.provider !== undefined) {
            if (!PROVIDER_KEYS.includes(b.provider)) return { error: 'Geçersiz sağlayıcı' };
            out.provider = b.provider;
        }
        if (b.model !== undefined) {
            const m = String(b.model || '').trim();
            if (m && !MODEL_RE.test(m)) return { error: 'Model adı yalnızca harf, rakam ve . _ - : / içerebilir' };
            out.model = m;
        }
        if (b.base_url !== undefined) {
            const raw = String(b.base_url || '').trim();
            if (raw) {
                const v = validateBaseUrl(raw);
                if (!v) return { error: 'Uç nokta adresi https:// ile başlayan, herkese açık bir adres olmalı' };
                out.base_url = v;
            } else out.base_url = null;
        }
        for (const [field, clearField] of KEY_FIELDS) {
            if (b[clearField] === true) { out[field] = null; continue; }
            if (b[field] !== undefined && b[field] !== null && b[field] !== '') {
                if (typeof b[field] !== 'string') return { error: 'API anahtarı metin olmalı' };
                const k = b[field].trim();
                if (k.length < 8 || k.length > MAX_KEY_LEN || /\s/.test(k)) return { error: 'API anahtarı geçersiz görünüyor' };
                out[field] = k;
            }
        }
        if (b.web_search !== undefined) {
            if (typeof b.web_search !== 'boolean') return { error: 'web_search true/false olmalı' };
            out.web_search = b.web_search;
        }
        if (b.stt_mode !== undefined) {
            if (!STT_MODES.includes(b.stt_mode)) return { error: 'Geçersiz konuşma tanıma seçeneği' };
            out.stt_mode = b.stt_mode;
        }
        if (b.tts_mode !== undefined) {
            if (!TTS_MODES.includes(b.tts_mode)) return { error: 'Geçersiz sesli okuma seçeneği' };
            out.tts_mode = b.tts_mode;
        }
        if (b.tts_voice !== undefined) {
            if (!TTS_VOICES.includes(b.tts_voice)) return { error: 'Geçersiz ses' };
            out.tts_voice = b.tts_voice;
        }
        if (b.minimax_tts_model !== undefined) {
            if (!MINIMAX_TTS_MODELS.includes(b.minimax_tts_model)) return { error: 'Geçersiz MiniMax ses modeli' };
            out.minimax_tts_model = b.minimax_tts_model;
        }
        if (b.minimax_region !== undefined) {
            if (!MINIMAX_REGIONS[b.minimax_region]) return { error: 'Geçersiz MiniMax bölgesi' };
            out.minimax_region = b.minimax_region;
        }
        for (const lang of ['tr', 'en', 'zh']) {
            const f = 'minimax_voice_' + lang;
            if (b[f] === undefined) continue;
            const v = String(b[f] || '').trim();
            if (!v) { out[f] = MINIMAX_DEFAULT_VOICES[lang]; continue; }
            if (!VOICE_ID_RE.test(v)) return { error: 'Ses kimliği yalnızca harf, rakam, boşluk ve ( ) _ . - içerebilir' };
            out[f] = v;
        }
        if (b.gemini_tts_model !== undefined) {
            if (!GEMINI_TTS_MODELS.includes(b.gemini_tts_model)) return { error: 'Geçersiz Gemini ses modeli' };
            out.gemini_tts_model = b.gemini_tts_model;
        }
        if (b.gemini_voice !== undefined) {
            if (!GEMINI_VOICES.includes(b.gemini_voice)) return { error: 'Geçersiz Gemini sesi' };
            out.gemini_voice = b.gemini_voice;
        }
        if (b.gemini_pace !== undefined) {
            if (!GEMINI_PACES.includes(b.gemini_pace)) return { error: 'Geçersiz konuşma hızı' };
            out.gemini_pace = b.gemini_pace;
        }
        if (b.gemini_style !== undefined) {
            const st = String(b.gemini_style || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim();
            if (st.length > MAX_GEMINI_STYLE) return { error: `Ses tarzı en fazla ${MAX_GEMINI_STYLE} karakter olabilir` };
            out.gemini_style = st;
        }
        if (b.daily_limit !== undefined) {
            const n = Number(b.daily_limit);
            if (!Number.isInteger(n) || n < 0 || n > 10000) return { error: 'Günlük limit 0 ile 10000 arasında tam sayı olmalı' };
            out.daily_limit = n;
        }
        if (b.persona !== undefined) {
            const p = String(b.persona || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
            if (p.length > MAX_PERSONA) return { error: `Ek talimat en fazla ${MAX_PERSONA} karakter olabilir` };
            out.persona = p;
        }
        return { patch: out };
    }

    // Doğrulanmış yamayı yazar. Döner: değişen alan adları (anahtar değerleri olmadan, denetim kaydı için).
    async function save(patch, userId) {
        const sets = [];
        const vals = [];
        const changed = [];
        const add = (col, val) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
        for (const [k, v] of Object.entries(patch)) {
            if (KEY_FIELDS.some(([f]) => f === k)) {
                add(`${k}_enc`, v == null ? null : encrypt(v));
                add(`${k}_last4`, v == null ? null : last4(v));
                changed.push(v == null ? `${k}_cleared` : `${k}_changed`);
            } else {
                add(k, v);
                changed.push(k);
            }
        }
        add('updated_by', userId == null ? null : Number(userId));
        await pool.query('INSERT INTO ai_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING');
        await pool.query(`UPDATE ai_settings SET ${sets.join(', ')}, updated_at = NOW() WHERE id = 1`, vals);
        invalidate();
        return changed;
    }

    return { getRuntime, getAdminView, validatePatch, save, invalidate };
}

module.exports = {
    createAiSettingsStore, PROVIDERS, PROVIDER_KEYS, TTS_VOICES, STT_MODES, TTS_MODES,
    MINIMAX_TTS_MODELS, MINIMAX_VOICES, MINIMAX_DEFAULT_VOICES, MINIMAX_REGIONS, minimaxOrigin,
    GEMINI_TTS_MODELS, GEMINI_VOICES, GEMINI_PACES,
    encrypt, decrypt, validateBaseUrl, redactSecrets
};
