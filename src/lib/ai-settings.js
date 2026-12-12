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
const TTS_MODES = ['browser', 'openai'];
const TTS_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];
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
            ttsMode: row.tts_mode === 'openai' && voiceKey ? 'openai' : 'browser',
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
            web_search: row.web_search !== false,
            stt_mode: row.stt_mode || 'browser',
            tts_mode: row.tts_mode || 'browser',
            tts_voice: row.tts_voice || 'alloy',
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
        for (const [field, clearField] of [['api_key', 'clear_api_key'], ['voice_api_key', 'clear_voice_api_key']]) {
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
            if (k === 'api_key' || k === 'voice_api_key') {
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
    encrypt, decrypt, validateBaseUrl, redactSecrets
};
