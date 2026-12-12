// ============================================
// CANLI SESLİ GÖRÜŞME (tarayıcı) — Gemini Live API
// ============================================
// Bir kez dokununca görüşme açılır ve "Bitir"e kadar açık kalır: mikrofon sesi 16 kHz parçalar halinde
// akar, cevap 24 kHz ses olarak akar ve hemen çalınır. Kullanıcı konuşmaya başlayınca model susar.
// Tarayıcıda window.VoiceLive, testlerde require('../public/voice-live.js') ile kullanılır.
// Saf yardımcılar (örnekleme, base64, ileti ayrıştırma) DOM'a dokunmaz; createLiveSession tarayıcı ister.
(function attachVoiceLive(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.VoiceLive = api;
})(typeof self !== 'undefined' ? self : this, function voiceLiveFactory() {
    'use strict';

    const IN_RATE = 16000;
    const OUT_RATE = 24000;
    const SPEECH_RMS = 0.02;          // bu düzeyin üstü "konuşuyor" sayılır (yalnız ekrandaki durum için)
    const END_SILENCE_MS = 900;       // konuşma bitince "düşünüyorum"a geçiş
    const THINK_WATCHDOG_MS = 15000;  // cevap gelmezse yeniden dinlemeye dön
    const SETUP_TIMEOUT_MS = 12000;
    const NUDGE_AFTER_MS = 25000;     // uzun sessizlikte nazikçe yol göster
    const MAX_NUDGES = 2;
    const MAX_RECONNECTS = 3;

    // ---- saf yardımcılar ----

    // Float32 [-1,1] örnekleri hedef hıza indirip 16 bit tamsayıya çevirir. Kesirli oranda ortalama alır.
    function createDownsampler(fromRate, toRate) {
        const to = toRate || IN_RATE;
        const ratio = fromRate / to;
        let t = 0;
        let sum = 0;
        let cnt = 0;
        return function downsample(input) {
            const out = new Int16Array(Math.ceil(input.length / ratio) + 2);
            let n = 0;
            for (let i = 0; i < input.length; i++) {
                sum += input[i];
                cnt++;
                t += 1;
                if (t >= ratio) {
                    t -= ratio;
                    let v = sum / cnt;
                    sum = 0;
                    cnt = 0;
                    if (v > 1) v = 1; else if (v < -1) v = -1;
                    out[n++] = v < 0 ? v * 0x8000 : v * 0x7fff;
                }
            }
            return out.subarray(0, n);
        };
    }

    function rmsOfInt16(arr) {
        if (!arr || !arr.length) return 0;
        let s = 0;
        for (let i = 0; i < arr.length; i++) { const v = arr[i] / 32768; s += v * v; }
        return Math.sqrt(s / arr.length);
    }

    function bytesToBase64(bytes) {
        if (typeof btoa === 'function') {
            let bin = '';
            const step = 0x8000;
            for (let i = 0; i < bytes.length; i += step) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
            return btoa(bin);
        }
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }

    function base64ToBytes(b64) {
        if (typeof atob === 'function') {
            const bin = atob(b64);
            const out = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
            return out;
        }
        return new Uint8Array(Buffer.from(b64, 'base64'));
    }

    // 16 bit PCM (küçük sonlu) -> base64
    function int16ToBase64(int16) {
        const bytes = new Uint8Array(int16.length * 2);
        const dv = new DataView(bytes.buffer);
        for (let i = 0; i < int16.length; i++) dv.setInt16(i * 2, int16[i], true);
        return bytesToBase64(bytes);
    }

    // base64 16 bit PCM (küçük sonlu) -> Float32 [-1,1]
    function base64ToFloat32(b64) {
        const bytes = base64ToBytes(b64);
        const n = Math.floor(bytes.length / 2);
        const dv = new DataView(bytes.buffer, bytes.byteOffset, n * 2);
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = dv.getInt16(i * 2, true) / 32768;
        return out;
    }

    function decodeFrame(raw) {
        if (typeof raw === 'string') return raw;
        try {
            if (typeof TextDecoder === 'function') return new TextDecoder('utf-8').decode(raw);
            return Buffer.from(raw).toString('utf8');
        } catch (_) { return ''; }
    }

    // Sunucu iletisini sıralı olaylara çevirir. Bilinmeyen alanlar yok sayılır.
    function parseServerMessage(raw) {
        let msg = raw;
        if (typeof raw === 'string' || (raw && typeof raw.byteLength === 'number')) {
            try { msg = JSON.parse(decodeFrame(raw)); } catch (_) { return []; }
        }
        if (!msg || typeof msg !== 'object') return [];
        const ev = [];
        if (msg.setupComplete) ev.push({ type: 'setup' });
        const sc = msg.serverContent;
        if (sc) {
            if (sc.interrupted) ev.push({ type: 'interrupted' });
            if (sc.inputTranscription && sc.inputTranscription.text) ev.push({ type: 'inputText', text: String(sc.inputTranscription.text) });
            const parts = (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) ? sc.modelTurn.parts : [];
            for (const p of parts) {
                const d = p && p.inlineData;
                if (d && d.data && /^audio\//.test(String(d.mimeType || 'audio/pcm'))) {
                    const m = /rate=(\d+)/.exec(String(d.mimeType || ''));
                    ev.push({ type: 'audio', data: d.data, rate: m ? Number(m[1]) : OUT_RATE });
                }
            }
            if (sc.outputTranscription && sc.outputTranscription.text) ev.push({ type: 'outputText', text: String(sc.outputTranscription.text) });
            if (sc.turnComplete) ev.push({ type: 'turnComplete' });
        }
        if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
            ev.push({ type: 'toolCall', calls: msg.toolCall.functionCalls.filter(c => c && c.id && c.name) });
        }
        if (msg.toolCallCancellation && Array.isArray(msg.toolCallCancellation.ids)) ev.push({ type: 'toolCancel', ids: msg.toolCallCancellation.ids });
        if (msg.goAway) ev.push({ type: 'goAway', timeLeft: msg.goAway.timeLeft || '' });
        const su = msg.sessionResumptionUpdate;
        if (su && su.resumable && su.newHandle) ev.push({ type: 'resume', handle: String(su.newHandle) });
        if (msg.error) ev.push({ type: 'error', message: String(msg.error.message || msg.error) });
        return ev;
    }

    function audioMessage(int16) {
        return JSON.stringify({ realtimeInput: { audio: { data: int16ToBase64(int16), mimeType: 'audio/pcm;rate=16000' } } });
    }
    function textMessage(text) {
        return JSON.stringify({ realtimeInput: { text: String(text) } });
    }
    function toolResponseMessage(responses) {
        return JSON.stringify({ toolResponse: { functionResponses: responses } });
    }

    // ---- görüşme ----
    // opts.requestSession(modelIndex, resumeHandle) -> sunucu yanıtı {token, ws_url, setup, has_fallback, greeting, silence_note}
    // opts.runTool(name, args) -> metin sonuç
    // opts.onState(state): connecting | listening | hearing | thinking | tool | speaking | reconnecting | ended
    // opts.onCaption(text, who): 'user' | 'bot'
    // opts.onEnd(reason, err): görüşme kendiliğinden bittiyse (bağlanamadı, koptu, mikrofon izni yok)
    // start() tıklama içinde, beklemeden çağrılmalı (ses bağlamı ancak dokunuşla açılır).
    function createLiveSession(opts) {
        const o = opts || {};
        const s = {
            state: 'idle', stopped: false, ctx: null, stream: null, src: null, cap: null, sink: null,
            outGain: null, analyser: null, anData: null, ws: null, resp: null, modelIndex: 0,
            setupDone: false, everSetup: false, handle: '', reconnects: 0, setupTimer: null,
            playHead: 0, sources: new Set(), turnDone: false, micLevel: 0,
            loudRun: 0, lastLoud: 0, thinkTimer: null, lastActivity: 0, nudges: 0, nudgeTimer: null,
            cancelled: new Set(), userText: '', botText: '', botFresh: true, greeted: false
        };

        function setState(st) {
            if (s.stopped && st !== 'ended') return;
            if (s.state === st) return;
            s.state = st;
            if (st !== 'thinking') clearTimeout(s.thinkTimer);
            if (st === 'thinking') {
                clearTimeout(s.thinkTimer);
                s.thinkTimer = setTimeout(() => { if (s.state === 'thinking') setState('listening'); }, THINK_WATCHDOG_MS);
            }
            if (st === 'listening') s.lastActivity = Date.now();
            try { if (o.onState) o.onState(st); } catch (_) { /* yok say */ }
        }
        function caption(text, who) { try { if (o.onCaption) o.onCaption(text, who); } catch (_) { /* yok say */ } }

        function send(str) {
            const ws = s.ws;
            if (ws && ws.readyState === 1) { try { ws.send(str); return true; } catch (_) { return false; } }
            return false;
        }

        function stopPlayback() {
            s.sources.forEach(src => { try { src.onended = null; src.stop(); } catch (_) { /* yok say */ } });
            s.sources.clear();
            s.playHead = 0;
        }

        function afterPlayback() {
            if (s.sources.size === 0 && s.turnDone && s.state === 'speaking') setState('listening');
        }

        function playChunk(b64, rate) {
            if (!s.ctx) return;
            const f32 = base64ToFloat32(b64);
            if (!f32.length) return;
            const buf = s.ctx.createBuffer(1, f32.length, rate || OUT_RATE);
            buf.getChannelData(0).set(f32);
            const src = s.ctx.createBufferSource();
            src.buffer = buf;
            src.connect(s.outGain);
            const now = s.ctx.currentTime;
            const at = Math.max(now + 0.04, s.playHead);
            src.start(at);
            s.playHead = at + buf.duration;
            s.sources.add(src);
            src.onended = () => { s.sources.delete(src); afterPlayback(); };
        }

        function onPcm(int16, rms) {
            const level = typeof rms === 'number' ? rms : rmsOfInt16(int16);
            s.micLevel = s.micLevel * 0.6 + level * 0.4;
            if (s.setupDone) send(audioMessage(int16));
            // Ekrandaki durum için basit ses algılama; asıl karar modelin kendi algılamasında.
            const now = Date.now();
            if (level > SPEECH_RMS) {
                s.loudRun++;
                s.lastLoud = now;
                if (s.loudRun >= 3 && s.state === 'listening') { s.nudges = 0; setState('hearing'); }
            } else {
                s.loudRun = 0;
                if (s.state === 'hearing' && now - s.lastLoud > END_SILENCE_MS) setState('thinking');
            }
        }

        function onEvent(e) {
            switch (e.type) {
                case 'setup': {
                    clearTimeout(s.setupTimer);
                    s.setupDone = true;
                    s.everSetup = true;
                    s.reconnects = 0;
                    if (!s.greeted && s.resp && s.resp.greeting) {
                        s.greeted = true;
                        send(textMessage(s.resp.greeting));
                        setState('thinking');
                    } else {
                        setState('listening');
                    }
                    break;
                }
                case 'interrupted':
                    stopPlayback();
                    s.turnDone = false;
                    if (s.state === 'speaking') setState('hearing');
                    break;
                case 'inputText':
                    s.userText = (s.state === 'hearing' || s.state === 'thinking') ? (s.userText + e.text) : e.text;
                    caption(s.userText.trim(), 'user');
                    s.botFresh = true;
                    if (s.state === 'listening') setState('hearing');
                    break;
                case 'audio':
                    if (s.state !== 'speaking') {
                        s.turnDone = false;
                        setState('speaking');
                    }
                    playChunk(e.data, e.rate);
                    break;
                case 'outputText':
                    if (s.botFresh) { s.botText = ''; s.botFresh = false; s.userText = ''; }
                    s.botText += e.text;
                    caption(s.botText.trim(), 'bot');
                    break;
                case 'turnComplete':
                    s.turnDone = true;
                    s.botFresh = true;
                    if (s.state === 'speaking') afterPlayback();
                    else if (s.state === 'thinking' || s.state === 'tool') setState('listening');
                    break;
                case 'toolCall':
                    runTools(e.calls);
                    break;
                case 'toolCancel':
                    e.ids.forEach(id => s.cancelled.add(id));
                    break;
                case 'resume':
                    s.handle = e.handle;
                    break;
                default:
                    break;
            }
        }

        async function runTools(calls) {
            if (!calls || !calls.length) return;
            setState('tool');
            const responses = [];
            for (const c of calls) {
                let result;
                try { result = await o.runTool(c.name, c.args || {}); } catch (err) { result = 'Veri sorgusu şu an çalışmadı.'; }
                if (s.stopped) return;
                if (s.cancelled.has(c.id)) continue;
                responses.push({ id: c.id, name: c.name, response: { result: String(result || '') } });
            }
            if (responses.length) send(toolResponseMessage(responses));
            if (s.state === 'tool') setState('thinking');
        }

        function nudgeTick() {
            if (s.stopped) return;
            const note = s.resp && s.resp.silence_note;
            if (note && s.setupDone && s.state === 'listening' && s.nudges < MAX_NUDGES && Date.now() - s.lastActivity > NUDGE_AFTER_MS) {
                s.nudges++;
                s.lastActivity = Date.now();
                if (send(textMessage(note))) setState('thinking');
            }
        }

        function fail(reason, err) {
            if (s.stopped) return;
            const cb = o.onEnd;
            stop();
            try { if (cb) cb(reason, err || null); } catch (_) { /* yok say */ }
        }

        async function connect(modelIndex, resumeHandle) {
            let resp;
            try { resp = await o.requestSession(modelIndex, resumeHandle || ''); } catch (err) {
                if (resumeHandle) return fail('dropped', err);
                return fail('session', err);
            }
            if (s.stopped) return;
            if (!resp || !resp.token || !resp.ws_url || !resp.setup) return fail('session');
            s.resp = resp;
            s.modelIndex = modelIndex;
            s.setupDone = false;
            let ws;
            try {
                ws = new WebSocket(`${resp.ws_url}?access_token=${encodeURIComponent(resp.token)}`);
            } catch (err) { return fail('connect', err); }
            ws.binaryType = 'arraybuffer';
            s.ws = ws;
            s.setupTimer = setTimeout(() => { if (!s.setupDone && s.ws === ws) { try { ws.close(); } catch (_) { /* yok say */ } } }, SETUP_TIMEOUT_MS);
            ws.onopen = () => { if (s.ws === ws) ws.send(JSON.stringify({ setup: resp.setup })); };
            ws.onmessage = ev => { if (s.ws === ws && !s.stopped) parseServerMessage(ev.data).forEach(onEvent); };
            ws.onerror = () => { /* kapanışta ele alınır */ };
            ws.onclose = () => {
                if (s.ws !== ws || s.stopped) return;
                clearTimeout(s.setupTimer);
                s.ws = null;
                const wasSetup = s.setupDone;
                s.setupDone = false;
                stopPlayback();
                if (!wasSetup && !s.everSetup) {
                    // Bu model bağlanmadı: varsa ikinci modeli dene.
                    if (resp.has_fallback) return connect(modelIndex + 1, '');
                    return fail('connect');
                }
                if (s.reconnects < MAX_RECONNECTS) {
                    s.reconnects++;
                    setState('reconnecting');
                    return connect(s.modelIndex, s.handle);
                }
                fail('dropped');
            };
        }

        function setupCapture(ctx, stream) {
            const src = ctx.createMediaStreamSource(stream);
            const sink = ctx.createGain();
            sink.gain.value = 0;
            sink.connect(ctx.destination);
            s.src = src;
            s.sink = sink;
            const viaProcessor = () => {
                const proc = ctx.createScriptProcessor(4096, 1, 1);
                const down = createDownsampler(ctx.sampleRate, IN_RATE);
                proc.onaudioprocess = ev => {
                    const pcm = down(ev.inputBuffer.getChannelData(0));
                    for (let i = 0; i < pcm.length; i += 800) onPcm(pcm.subarray(i, i + 800));
                };
                src.connect(proc);
                proc.connect(sink);
                s.cap = proc;
            };
            if (ctx.audioWorklet && typeof AudioWorkletNode === 'function' && o.workletUrl) {
                return ctx.audioWorklet.addModule(o.workletUrl).then(() => {
                    const node = new AudioWorkletNode(ctx, 'pcm-capture');
                    node.port.onmessage = ev => { if (!s.stopped) onPcm(new Int16Array(ev.data.pcm), ev.data.rms); };
                    src.connect(node);
                    node.connect(sink);
                    s.cap = node;
                }, viaProcessor);
            }
            viaProcessor();
            return Promise.resolve();
        }

        function start() {
            const AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
            if (!AC || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof WebSocket !== 'function') {
                return Promise.resolve(fail('unsupported'));
            }
            // iPhone: sessiz düğmesi açıkken de duyulsun, yankı giderme çalışsın.
            try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch (_) { /* yok say */ }
            try { s.ctx = new AC(); } catch (err) { return Promise.resolve(fail('unsupported', err)); }
            const resumed = s.ctx.resume ? s.ctx.resume() : null;
            if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {});
            s.outGain = s.ctx.createGain();
            s.analyser = s.ctx.createAnalyser();
            s.analyser.fftSize = 512;
            s.analyser.smoothingTimeConstant = 0.5;
            s.anData = new Uint8Array(s.analyser.fftSize);
            s.outGain.connect(s.analyser);
            s.analyser.connect(s.ctx.destination);
            setState('connecting');
            return navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 }
            }).then(stream => {
                if (s.stopped) { stream.getTracks().forEach(t => t.stop()); return null; }
                s.stream = stream;
                return setupCapture(s.ctx, stream).then(() => {
                    if (s.stopped) return null;
                    s.nudgeTimer = setInterval(nudgeTick, 1000);
                    return connect(0, '');
                });
            }, err => fail('mic', err));
        }

        function stop() {
            if (s.stopped) return;
            s.stopped = true;
            clearTimeout(s.setupTimer);
            clearTimeout(s.thinkTimer);
            clearInterval(s.nudgeTimer);
            const ws = s.ws;
            s.ws = null;
            if (ws) {
                try { if (ws.readyState === 1) ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); } catch (_) { /* yok say */ }
                try { ws.close(); } catch (_) { /* yok say */ }
            }
            stopPlayback();
            try { if (s.cap) { if (s.cap.port) s.cap.port.onmessage = null; s.cap.onaudioprocess = null; s.cap.disconnect(); } } catch (_) { /* yok say */ }
            try { if (s.src) s.src.disconnect(); } catch (_) { /* yok say */ }
            if (s.stream) s.stream.getTracks().forEach(t => { try { t.stop(); } catch (_) { /* yok say */ } });
            if (s.ctx && s.ctx.close) { const p = s.ctx.close(); if (p && typeof p.catch === 'function') p.catch(() => {}); }
            s.ctx = null;
            setState('ended');
        }

        // Kürenin parlaklığı için 0..1 ses düzeyi: konuşurken modelin sesi, dinlerken mikrofon.
        function level() {
            if (s.state === 'speaking' && s.analyser) {
                s.analyser.getByteTimeDomainData(s.anData);
                let sum = 0;
                for (let i = 0; i < s.anData.length; i++) { const v = (s.anData[i] - 128) / 128; sum += v * v; }
                return Math.min(1, Math.sqrt(sum / s.anData.length) * 4.5);
            }
            if (s.state === 'listening' || s.state === 'hearing') return Math.min(1, s.micLevel * 6);
            return 0;
        }

        return {
            start, stop, level,
            get state() { return s.state; },
            get active() { return !s.stopped && s.state !== 'idle'; }
        };
    }

    return {
        IN_RATE, OUT_RATE,
        createDownsampler, rmsOfInt16, int16ToBase64, base64ToFloat32, parseServerMessage,
        audioMessage, textMessage, toolResponseMessage, createLiveSession
    };
});
