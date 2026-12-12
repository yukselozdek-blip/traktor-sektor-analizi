'use strict';
// Sesli asistanın model çağrıları. Tüm çağrılar SUNUCUDAN yapılır; anahtar tarayıcıya gitmez.
// Desteklenen sağlayıcılar (src/lib/ai-settings.js PROVIDERS):
//  - openai            : Responses API + yerleşik web_search aracı + fonksiyon araçları
//  - anthropic         : Messages API + sunucu tarafı web_search aracı + istemci araçları
//  - gemini            : generateContent + fonksiyon araçları; web araması ayrı bir google_search çağrısıyla
//  - openai_compatible : /chat/completions + fonksiyon araçları (web araması yok)
// Uygulama verisi, modele "query_app_data" aracı olarak verilir (mevcut asistan motoru).
// Ses: OpenAI konuşma tanıma (transcriptions) ve sesli okuma (audio/speech), yöneticinin seçimine bağlı.
const { redactSecrets, minimaxOrigin } = require('./ai-settings');

const CALL_TIMEOUT_MS = 30000;
const MAX_TOOL_ROUNDS = 4;
const MAX_TOOL_RESULT_CHARS = 6000;

const DEFAULT_URLS = {
    openai: 'https://api.openai.com/v1',
    anthropic: 'https://api.anthropic.com',
    gemini: 'https://generativelanguage.googleapis.com'
};

class ProviderError extends Error {
    constructor(status, detail) {
        super(`AI sağlayıcı hatası (${status})`);
        this.status = status;
        this.detail = redactSecrets(detail);
    }
}

// secret verilirse sağlayıcının hata metninde geçen anahtar, kırpma ve gizlemeden önce silinir.
const scrubKey = (detail, key) => (key ? String(detail == null ? '' : detail).split(key).join('***') : detail);
async function postJson(url, headers, body, fetchImpl, secret, timeoutMs) {
    let res;
    try {
        res = await fetchImpl(url, {
            method: 'POST',
            headers: Object.assign({ 'Content-Type': 'application/json' }, headers),
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs || CALL_TIMEOUT_MS)
        });
    } catch (err) {
        if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) throw new ProviderError(504, 'zaman aşımı');
        throw new ProviderError(502, scrubKey(err && err.message, secret));
    }
    const text = await res.text();
    if (!res.ok) throw new ProviderError(res.status, scrubKey(text, secret));
    try { return JSON.parse(text); } catch (_) { throw new ProviderError(502, 'geçersiz JSON yanıtı'); }
}

const clip = s => {
    const t = String(s == null ? '' : s);
    return t.length > MAX_TOOL_RESULT_CHARS ? t.slice(0, MAX_TOOL_RESULT_CHARS) + ' …' : t;
};
const parseArgs = raw => {
    if (raw && typeof raw === 'object') return raw;
    try { return JSON.parse(raw || '{}'); } catch (_) { return {}; }
};

// Claude 4.6 ve sonrası (Fable/Mythos dahil) güncel web araması sürümünü ve effort ayarını destekler.
const isNewClaude = model => /(opus|sonnet|haiku)-(4-[6-9]|[5-9])|fable|mythos/.test(String(model));
const isOpenAiReasoning = model => /^(gpt-5|o\d)/.test(String(model));

// tools: [{ name, description, parameters (JSON şema), run: async (args) => string }]
// Dönen: { text, model, usage: { input, output }, toolsUsed: Set<string> }

// ---------------- OpenAI (Responses API) ----------------
async function runOpenAI(cfg, { system, history, userText, tools, webSearch }, fetchImpl) {
    const url = `${DEFAULT_URLS.openai}/responses`;
    const headers = { Authorization: `Bearer ${cfg.apiKey}` };
    const fnTools = tools.map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
    const usage = { input: 0, output: 0 };
    const toolsUsed = new Set();
    let useWeb = webSearch;
    const base = () => {
        const allTools = useWeb ? [{ type: 'web_search' }, ...fnTools] : fnTools;
        const b = { model: cfg.model, instructions: system, max_output_tokens: 4000, store: true };
        if (allTools.length) b.tools = allTools;
        if (isOpenAiReasoning(cfg.model)) b.reasoning = { effort: 'low' };
        return b;
    };
    const firstInput = [...history.map(m => ({ role: m.role, content: m.text })), { role: 'user', content: userText }];
    let resp;
    try {
        resp = await postJson(url, headers, Object.assign(base(), { input: firstInput }), fetchImpl);
    } catch (err) {
        // Bazı modeller web aramasını desteklemez: bir kez aramasız dene
        if (useWeb && err instanceof ProviderError && err.status === 400) {
            useWeb = false;
            resp = await postJson(url, headers, Object.assign(base(), { input: firstInput }), fetchImpl);
        } else throw err;
    }
    for (let round = 0; ; round++) {
        usage.input += resp.usage?.input_tokens || 0;
        usage.output += resp.usage?.output_tokens || 0;
        const out = Array.isArray(resp.output) ? resp.output : [];
        if (out.some(i => i.type === 'web_search_call')) toolsUsed.add('web_search');
        const calls = out.filter(i => i.type === 'function_call');
        if (!calls.length || round >= MAX_TOOL_ROUNDS) {
            const text = out.filter(i => i.type === 'message')
                .flatMap(i => (i.content || []).filter(c => c.type === 'output_text').map(c => c.text)).join('\n').trim();
            return { text, model: resp.model || cfg.model, usage, toolsUsed };
        }
        const outputs = [];
        for (const c of calls) {
            const tool = tools.find(t => t.name === c.name);
            toolsUsed.add(c.name);
            const result = tool ? await tool.run(parseArgs(c.arguments)) : 'Bilinmeyen araç';
            outputs.push({ type: 'function_call_output', call_id: c.call_id, output: clip(result) });
        }
        resp = await postJson(url, headers, Object.assign(base(), { previous_response_id: resp.id, input: outputs }), fetchImpl);
    }
}

// ---------------- Anthropic (Messages API) ----------------
async function runAnthropic(cfg, { system, history, userText, tools, webSearch }, fetchImpl) {
    const url = `${DEFAULT_URLS.anthropic}/v1/messages`;
    const headers = { 'x-api-key': cfg.apiKey, 'anthropic-version': '2023-06-01' };
    const newGen = isNewClaude(cfg.model);
    const toolDefs = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (webSearch) toolDefs.push({ type: newGen ? 'web_search_20260318' : 'web_search_20250305', name: 'web_search', max_uses: 3 });
    const messages = [...history.map(m => ({ role: m.role, content: m.text })), { role: 'user', content: userText }];
    const usage = { input: 0, output: 0 };
    const toolsUsed = new Set();
    for (let round = 0; ; round++) {
        const body = { model: cfg.model, max_tokens: 4096, system, messages };
        if (toolDefs.length) body.tools = toolDefs;
        if (newGen) body.output_config = { effort: 'low' }; // sesli sohbet: hızlı ve kısa yanıt
        const resp = await postJson(url, headers, body, fetchImpl);
        usage.input += resp.usage?.input_tokens || 0;
        usage.output += resp.usage?.output_tokens || 0;
        // Boş metin blokları geri gönderilirken API tarafından reddedilir.
        const content = (Array.isArray(resp.content) ? resp.content : []).filter(b => !(b.type === 'text' && !b.text));
        if (content.some(b => b.type === 'server_tool_use')) toolsUsed.add('web_search');
        const text = content.filter(b => b.type === 'text').map(b => b.text).join('').trim();
        if (resp.stop_reason === 'refusal') {
            return { text: text || '', refused: true, model: resp.model || cfg.model, usage, toolsUsed };
        }
        if (round >= MAX_TOOL_ROUNDS) return { text, model: resp.model || cfg.model, usage, toolsUsed };
        if (resp.stop_reason === 'pause_turn') {
            // Sunucu tarafı araç (web araması) uzun sürdü: aynı içerikle devam ettir
            messages.push({ role: 'assistant', content });
            continue;
        }
        if (resp.stop_reason !== 'tool_use') return { text, model: resp.model || cfg.model, usage, toolsUsed };
        const results = [];
        for (const b of content.filter(x => x.type === 'tool_use')) {
            const tool = tools.find(t => t.name === b.name);
            toolsUsed.add(b.name);
            const result = tool ? await tool.run(parseArgs(b.input)) : 'Bilinmeyen araç';
            results.push({ type: 'tool_result', tool_use_id: b.id, content: clip(result) });
        }
        messages.push({ role: 'assistant', content });
        messages.push({ role: 'user', content: results });
    }
}

// ---------------- Google Gemini ----------------
// Gemini 2.5 ve sonrası "düşünen" modellerdir ve düşünce jetonları maxOutputTokens sınırına dahildir.
// Eski 2048 sınırında model düşünürken sınırı doldurup konuşulacak metin döndürmüyordu ("boş yanıt");
// ayrıca uzun düşünme tek çağrının 30 sn'sini aşıp zaman aşımına düşüyordu. Sesli sohbet için düşünme kısılır.
const GEMINI_MAX_OUTPUT_TOKENS = 8192;
const GEMINI_CALL_TIMEOUT_MS = 45000;
function geminiThinkingConfig(model) {
    const m = String(model || '').toLowerCase();
    if (/gemini-2\.5-pro/.test(m)) return { thinkingBudget: 512 }; // pro'da düşünme kapatılamaz; en az 128
    if (/gemini-2\.5-flash/.test(m)) return { thinkingBudget: 0 }; // flash ve flash-lite: düşünme kapalı, hızlı cevap
    if (/gemini-([3-9]|\d{2,})/.test(m)) return { thinkingLevel: 'low' }; // Gemini 3+: düşünme düzeyi
    return null; // eski ya da bilinmeyen model: varsayılan
}
// Model düşünme ayarını tanımazsa (400) aynı istek bir kez düşünme ayarı olmadan gönderilir.
async function postGemini(url, headers, body, fetchImpl, secret) {
    try {
        return await postJson(url, headers, body, fetchImpl, secret, GEMINI_CALL_TIMEOUT_MS);
    } catch (err) {
        const gc = body.generationConfig;
        if (!(err instanceof ProviderError) || err.status !== 400 || !gc || !gc.thinkingConfig || !/thinking/i.test(String(err.detail))) throw err;
        const retry = Object.assign({}, body, { generationConfig: Object.assign({}, gc) });
        delete retry.generationConfig.thinkingConfig;
        return postJson(url, headers, retry, fetchImpl, secret, GEMINI_CALL_TIMEOUT_MS);
    }
}
async function geminiWebSearch(cfg, query, fetchImpl, usage) {
    const url = `${DEFAULT_URLS.gemini}/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
    const body = {
        contents: [{ role: 'user', parts: [{ text: `Search the web and give a short factual summary with source names: ${query}` }] }],
        tools: [{ google_search: {} }],
        generationConfig: { maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS }
    };
    const thinking = geminiThinkingConfig(cfg.model);
    if (thinking) body.generationConfig.thinkingConfig = thinking;
    const resp = await postGemini(url, { 'x-goog-api-key': cfg.apiKey }, body, fetchImpl, cfg.apiKey);
    usage.input += resp.usageMetadata?.promptTokenCount || 0;
    usage.output += resp.usageMetadata?.candidatesTokenCount || 0;
    const parts = resp.candidates?.[0]?.content?.parts || [];
    return parts.map(p => p.text || '').join('').trim() || 'Sonuç bulunamadı.';
}

async function runGemini(cfg, { system, history, userText, tools, webSearch }, fetchImpl) {
    const url = `${DEFAULT_URLS.gemini}/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`;
    const headers = { 'x-goog-api-key': cfg.apiKey };
    const usage = { input: 0, output: 0 };
    const toolsUsed = new Set();
    const allTools = tools.slice();
    if (webSearch) {
        allTools.push({
            name: 'web_search',
            description: 'Search the internet for current, general or world information (news, prices, weather, companies, agriculture). Returns a short summary with sources.',
            parameters: { type: 'object', properties: { query: { type: 'string', description: 'Search query' } }, required: ['query'] },
            run: args => geminiWebSearch(cfg, String(args.query || '').slice(0, 300), fetchImpl, usage)
        });
    }
    const contents = [...history.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text }] })),
        { role: 'user', parts: [{ text: userText }] }];
    const fnDecls = allTools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters }));
    for (let round = 0; ; round++) {
        const body = { systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: GEMINI_MAX_OUTPUT_TOKENS } };
        const thinking = geminiThinkingConfig(cfg.model);
        if (thinking) body.generationConfig.thinkingConfig = thinking;
        if (fnDecls.length) {
            body.tools = [{ functionDeclarations: fnDecls }];
            // Son turda araç çağrısı kapatılır: model elindeki bilgiyle mutlaka konuşulacak bir cevap yazar.
            if (round >= MAX_TOOL_ROUNDS) body.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
        }
        const resp = await postGemini(url, headers, body, fetchImpl, cfg.apiKey);
        usage.input += resp.usageMetadata?.promptTokenCount || 0;
        usage.output += (resp.usageMetadata?.candidatesTokenCount || 0) + (resp.usageMetadata?.thoughtsTokenCount || 0);
        const cand = resp.candidates?.[0];
        const parts = cand?.content?.parts || [];
        const calls = parts.filter(p => p.functionCall);
        const text = parts.filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
        if (!calls.length || round >= MAX_TOOL_ROUNDS) {
            if (text) return { text, model: cfg.model, usage, toolsUsed };
            const why = (resp.promptFeedback && resp.promptFeedback.blockReason) || (cand && cand.finishReason) || 'aday yok';
            // Güvenlik filtresi: asistan kibarca "yardımcı olamıyorum" der. Diğer boş yanıtlar sebebiyle birlikte hata olur.
            if (/SAFETY|BLOCKLIST|PROHIBITED|SPII|RECITATION/i.test(why)) return { text: '', refused: true, model: cfg.model, usage, toolsUsed };
            throw new ProviderError(502, `Gemini boş yanıt döndürdü (finishReason=${why})`);
        }
        contents.push(cand.content); // düşünce imzaları dahil olduğu gibi geri gönderilir
        const responses = [];
        for (const p of calls) {
            const tool = allTools.find(t => t.name === p.functionCall.name);
            toolsUsed.add(p.functionCall.name);
            const result = tool ? await tool.run(parseArgs(p.functionCall.args)) : 'Bilinmeyen araç';
            responses.push({ functionResponse: { name: p.functionCall.name, response: { result: clip(result) } } });
        }
        contents.push({ role: 'user', parts: responses });
    }
}

// ---------------- OpenAI uyumlu (chat/completions) ----------------
// Düşünen modeller (MiniMax M3.1/M4, DeepSeek R1, Qwen vb.) düşünceyi <think>…</think> içinde ya da ayrı alanda döndürür.
// Kullanıcıya/sese yalnızca cevap metni gider; araç turunda asistan mesajı (düşünce alanları dahil) olduğu gibi geri gönderilir.
const stripThink = t => String(t == null ? '' : t)
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/^[\s\S]*<\/think>/i, '') // açılışı kesilmiş düşünce bloğu
    .replace(/<think>[\s\S]*$/i, '')   // kapanmamış düşünce bloğu
    .trim();
const messageText = content => (Array.isArray(content)
    ? content.map(c => (typeof c === 'string' ? c : (c && c.type === 'text' ? c.text || '' : ''))).join('')
    : String(content == null ? '' : content));

// MiniMax bazen HTTP 200 ile hata döndürür: { base_resp: { status_code: 1008, status_msg: 'insufficient balance' } }
function compatibleBaseRespError(resp, key) {
    const base = resp && resp.base_resp;
    if (!base || base.status_code == null || Number(base.status_code) === 0) return null;
    const code = Number(base.status_code);
    return new ProviderError(MINIMAX_ERR_STATUS[code] || (code === 1008 ? 402 : 502), scrubKey(`MiniMax ${code}: ${base.status_msg || ''}`, key));
}

async function runCompatible(cfg, { system, history, userText, tools }, fetchImpl) {
    const url = `${cfg.baseUrl}/chat/completions`;
    const headers = { Authorization: `Bearer ${cfg.apiKey}` };
    const isMinimax = !!minimaxOrigin(cfg.baseUrl);
    const fnTools = tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    const messages = [{ role: 'system', content: system }, ...history.map(m => ({ role: m.role, content: m.text })), { role: 'user', content: userText }];
    const usage = { input: 0, output: 0 };
    const toolsUsed = new Set();
    for (let round = 0; ; round++) {
        const body = { model: cfg.model, messages };
        if (isMinimax) {
            // MiniMax: düşünce derinliği varsayılanı "max" ve düşünce jetonları sınırdan düşer. Sesli sohbet için
            // düşük derinlik ve geniş sınır; düşünce ayrı alanda gelsin (M3.1-Flash/M4 başka biçimi kabul etmez).
            body.max_completion_tokens = 8000;
            body.reasoning_effort = 'low';
            body.reasoning_split = true;
        } else {
            body.max_tokens = 4000;
        }
        if (fnTools.length) body.tools = fnTools;
        const resp = await postJson(url, headers, body, fetchImpl, cfg.apiKey, isMinimax ? 60000 : CALL_TIMEOUT_MS);
        const baseErr = compatibleBaseRespError(resp, cfg.apiKey);
        if (baseErr) throw baseErr;
        usage.input += resp.usage?.prompt_tokens || 0;
        usage.output += resp.usage?.completion_tokens || 0;
        const choice = resp.choices?.[0] || {};
        const msg = choice.message || {};
        const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
        const text = stripThink(messageText(msg.content));
        if (!calls.length || round >= MAX_TOOL_ROUNDS) {
            if (!text && !calls.length) {
                const why = choice.finish_reason === 'length'
                    ? 'yanıt uzunluk sınırına takıldı (finish_reason=length), model yalnızca düşündü'
                    : `boş yanıt (finish_reason=${choice.finish_reason || 'yok'}${resp.choices ? '' : ', choices alanı yok'})`;
                throw new ProviderError(502, why);
            }
            return { text, model: resp.model || cfg.model, usage, toolsUsed };
        }
        // Asistan mesajı tam haliyle (reasoning_content / reasoning_details dahil) geçmişe eklenir.
        const assistant = Object.assign({}, msg, { role: 'assistant', tool_calls: calls });
        if (assistant.content == null) assistant.content = '';
        messages.push(assistant);
        for (const c of calls) {
            const name = c.function && c.function.name;
            const tool = tools.find(t => t.name === name);
            toolsUsed.add(name);
            const result = tool ? await tool.run(parseArgs(c.function.arguments)) : 'Bilinmeyen araç';
            messages.push({ role: 'tool', tool_call_id: c.id, content: clip(result) });
        }
    }
}

const RUNNERS = { openai: runOpenAI, anthropic: runAnthropic, gemini: runGemini, openai_compatible: runCompatible };

async function runChat(cfg, params, fetchImpl = fetch) {
    const runner = RUNNERS[cfg.provider];
    if (!runner) throw new ProviderError(400, 'bilinmeyen sağlayıcı');
    return runner(cfg, Object.assign({ history: [], tools: [], webSearch: false }, params), fetchImpl);
}

// ---------------- Ses (OpenAI) ----------------
const STT_LANG = { tr: 'tr', en: 'en', zh: 'zh' };

async function transcribe(voiceKey, audio, mime, lang, fetchImpl = fetch) {
    const ext = /ogg/.test(mime) ? 'ogg' : /mp4|m4a|aac/.test(mime) ? 'm4a' : /wav/.test(mime) ? 'wav' : /mpeg|mp3/.test(mime) ? 'mp3' : 'webm';
    const form = new FormData();
    form.append('file', new Blob([audio], { type: mime || 'audio/webm' }), `speech.${ext}`);
    form.append('model', 'gpt-4o-mini-transcribe');
    if (STT_LANG[lang]) form.append('language', STT_LANG[lang]);
    let res;
    try {
        res = await fetchImpl(`${DEFAULT_URLS.openai}/audio/transcriptions`, {
            method: 'POST', headers: { Authorization: `Bearer ${voiceKey}` }, body: form, signal: AbortSignal.timeout(CALL_TIMEOUT_MS)
        });
    } catch (err) {
        throw new ProviderError(504, err && err.message);
    }
    const text = await res.text();
    if (!res.ok) throw new ProviderError(res.status, text);
    try { return String(JSON.parse(text).text || '').trim(); } catch (_) { return ''; }
}

async function speak(voiceKey, text, voice, fetchImpl = fetch) {
    let res;
    try {
        res = await fetchImpl(`${DEFAULT_URLS.openai}/audio/speech`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${voiceKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice, input: text, response_format: 'mp3', instructions: 'Speak warmly and naturally, like a friendly expert colleague.' }),
            signal: AbortSignal.timeout(CALL_TIMEOUT_MS)
        });
    } catch (err) {
        throw new ProviderError(504, err && err.message);
    }
    if (!res.ok) throw new ProviderError(res.status, await res.text());
    return Buffer.from(await res.arrayBuffer());
}

// MiniMax seslendirme (T2A v2, eşzamanlı HTTP). Yanıttaki ses hex kodludur; mp3 Buffer olarak döner.
// opts: { key, host, model, voiceId, lang }  host: https://api.minimax.io veya https://api.minimaxi.com (bölgeye göre)
const MINIMAX_LANG_BOOST = { tr: 'Turkish', en: 'English', zh: 'Chinese' };
const MINIMAX_ERR_STATUS = { 1002: 429, 1039: 429, 1004: 401, 2013: 400, 1042: 400, 1001: 504 };
async function speakMinimax(opts, text, fetchImpl = fetch) {
    const data = await postJson(`${opts.host}/v1/t2a_v2`, { Authorization: `Bearer ${opts.key}` }, {
        model: opts.model,
        text,
        stream: false,
        voice_setting: { voice_id: opts.voiceId, speed: 1, vol: 1, pitch: 0 },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
        language_boost: MINIMAX_LANG_BOOST[opts.lang] || 'auto',
        output_format: 'hex'
    }, fetchImpl, opts.key);
    const base = data && data.base_resp;
    if (base && Number(base.status_code) !== 0) {
        throw new ProviderError(MINIMAX_ERR_STATUS[base.status_code] || 502, scrubKey(`MiniMax ${base.status_code}: ${base.status_msg || ''}`, opts.key));
    }
    const hex = data && data.data && data.data.audio;
    if (typeof hex !== 'string' || !hex.length || hex.length % 2 || !/^[0-9a-fA-F]+$/.test(hex)) {
        throw new ProviderError(502, 'MiniMax ses verisi gelmedi');
    }
    const chars = Number(data.extra_info && data.extra_info.usage_characters);
    return { audio: Buffer.from(hex, 'hex'), characters: Number.isFinite(chars) ? chars : text.length };
}

// Google Gemini seslendirme. Dil metinden algılanır (Türkçe dahil); hız/ton stil metniyle verilir.
const GEMINI_BASE_STYLE = 'Speak in a warm, friendly and natural conversational tone, like a knowledgeable advisor chatting with a friend.';
const GEMINI_PACE_STYLE = { normal: '', slow: 'Speak slowly and clearly.', fast: 'Speak at a brisk but clear pace.' };
const GEMINI_TTS_MAX_CHARS = 4000;
function geminiStyle(opts) {
    return [GEMINI_BASE_STYLE, GEMINI_PACE_STYLE[opts.pace] || '', String(opts.style || '').replace(/[<>]/g, ' ').trim()]
        .filter(Boolean).join(' ');
}
// 16 bit mono PCM'i WAV kabına koyar (bazı modeller/akışlar ham audio/L16 döndürür).
function pcmToWav(pcm, sampleRate) {
    const rate = Number.isInteger(sampleRate) && sampleRate > 0 ? sampleRate : 24000;
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([h, pcm]);
}
async function speakGemini(opts, text, fetchImpl = fetch) {
    const clean = String(text == null ? '' : text).replace(/[<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, GEMINI_TTS_MAX_CHARS);
    if (!clean) throw new ProviderError(400, 'okunacak metin boş');
    const model = encodeURIComponent(opts.model);
    const data = await postJson(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        { 'x-goog-api-key': opts.key }, {
            contents: [{ role: 'user', parts: [{ text: clean, speech_metadata: { style: geminiStyle(opts) } }] }],
            generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { voice: opts.voice } }
            }
        }, fetchImpl, opts.key, 60000);
    const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
    const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
    const part = parts.find(p => p && p.inlineData && typeof p.inlineData.data === 'string');
    if (!part) {
        const why = (data && data.promptFeedback && data.promptFeedback.blockReason) || (cand && cand.finishReason) || 'yanıt boş';
        throw new ProviderError(502, scrubKey(`Gemini ses verisi gelmedi (${why})`, opts.key));
    }
    let audio = Buffer.from(part.inlineData.data, 'base64');
    if (!audio.length) throw new ProviderError(502, 'Gemini ses verisi boş');
    const mime = String(part.inlineData.mimeType || '').toLowerCase();
    if (audio.slice(0, 4).toString('latin1') !== 'RIFF') {
        if (mime && !/l16|pcm/.test(mime)) throw new ProviderError(502, scrubKey(`Gemini beklenmeyen ses biçimi: ${mime.slice(0, 60)}`, opts.key));
        const m = /rate=(\d+)/.exec(mime);
        audio = pcmToWav(audio, m ? Number(m[1]) : 24000);
    }
    return { audio, mime: 'audio/wav', characters: clean.length };
}

// ---------------- Konuşma tanıma (Gemini) ----------------
// Tarayıcıda konuşma tanıma yoksa (ör. Firefox) kayıt sunucuya gelir; OpenAI anahtarı yoksa Gemini yazıya çevirir.
// Hızlı ve ucuz olsun diye düşünmesi kapalı flash modeli kullanılır.
const GEMINI_STT_MODEL = 'gemini-2.5-flash';
const STT_LANG_NAME = { tr: 'Turkish', en: 'English', zh: 'Chinese' };
async function transcribeGemini(opts, audio, mime, lang, fetchImpl = fetch) {
    if (!audio || !audio.length) throw new ProviderError(400, 'ses kaydı boş');
    const langName = STT_LANG_NAME[lang] || 'Turkish';
    const data = await postJson(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_STT_MODEL}:generateContent`,
        { 'x-goog-api-key': opts.key }, {
            contents: [{ role: 'user', parts: [
                { inline_data: { mime_type: String(mime || 'audio/webm').split(';')[0], data: Buffer.from(audio).toString('base64') } },
                { text: `Transcribe this recording exactly as spoken. The speaker most likely speaks ${langName}. Return only the transcript text with normal punctuation, nothing else. If there is no intelligible speech, return nothing.` }
            ] }],
            generationConfig: { temperature: 0, maxOutputTokens: 1024, thinkingConfig: { thinkingBudget: 0 } }
        }, fetchImpl, opts.key, GEMINI_CALL_TIMEOUT_MS);
    const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
    const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
    return parts.filter(p => p && typeof p.text === 'string' && !p.thought).map(p => p.text).join('').trim();
}

module.exports = { runChat, geminiThinkingConfig, transcribe, transcribeGemini, speak, speakMinimax, speakGemini, pcmToWav, geminiStyle, ProviderError, isNewClaude, stripThink };
