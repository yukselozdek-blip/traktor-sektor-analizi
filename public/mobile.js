// ============================================
// MOBİL YARDIMCILAR — telefon düzeni, sesli sohbet hata metinleri, iOS ses kilidi, özet biçimleri
// ============================================
// Tarayıcıda window.MobileKit olarak, testlerde require('../public/mobile.js') ile kullanılır.
// Yalnızca saf işlevler: DOM'a dokunmaz (window/navigator parametre olarak verilir).
(function attachMobileKit(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MobileKit = api;
})(typeof self !== 'undefined' ? self : this, function mobileKitFactory() {
    'use strict';

    // Kenar çubuğunun masaüstü/mobil eşiği (app_v3.js isDesktopSidebarMode: >= 768) ile aynı.
    const PHONE_QUERY = '(max-width: 767.98px)';

    function isPhone(win) {
        if (!win) return false;
        try {
            if (typeof win.matchMedia === 'function') return !!win.matchMedia(PHONE_QUERY).matches;
        } catch (_) { /* yok say */ }
        return Number(win.innerWidth) > 0 && Number(win.innerWidth) < 768;
    }

    function isIOS(nav) {
        if (!nav) return false;
        const ua = String(nav.userAgent || '');
        if (/iP(hone|ad|od)/.test(ua)) return true;
        // iPadOS 13+ masaüstü Safari gibi görünür
        return nav.platform === 'MacIntel' && Number(nav.maxTouchPoints) > 1;
    }

    // Sesli sohbette kullanıcıya gösterilen sade Türkçe uyarılar.
    function voiceErrorText(code, ctx) {
        const ios = !!(ctx && ctx.ios);
        switch (code) {
            case 'insecure': return 'Mikrofon yalnızca güvenli (https) bağlantıda çalışır. Adresin https:// ile başladığından emin olun.';
            case 'not-allowed': return ios
                ? 'Mikrofon izni kapalı. iPhone’da Ayarlar > Safari > Mikrofon bölümünden izin verip sayfayı yenileyin.'
                : 'Mikrofon izni kapalı. Adres çubuğundaki kilit simgesine dokunup mikrofona izin verin, sonra tekrar deneyin.';
            case 'no-speech': return 'Ses duyamadım. Telefonu biraz daha yakın tutup tekrar deneyin.';
            case 'audio-capture': return 'Mikrofon bulunamadı ya da başka bir uygulama kullanıyor. Diğer uygulamaları kapatıp tekrar deneyin.';
            case 'network': return 'Konuşmayı tanımak için internet gerekiyor. Bağlantınızı kontrol edip tekrar deneyin.';
            case 'offline': return 'İnternet bağlantısı yok. Bağlantı gelince tekrar deneyin.';
            case 'timeout': return 'Cevap çok gecikti. Bağlantınızı kontrol edip tekrar sorun.';
            case 'fetch': return 'Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edip tekrar deneyin.';
            case 'autoplay-call': return 'Telefonunuz sesi kendiliğinden çalmadı. Cevabı dinlemek için ortadaki düğmeye dokunun.';
            case 'autoplay': return 'Telefonunuz sesi kendiliğinden çalmadı. Dinlemek için cevabın altındaki hoparlöre dokunun.';
            case 'unsupported': return 'Bu tarayıcı konuşmayı tanımıyor. Sorunuzu aşağıya yazabilirsiniz.';
            case 'too-long': return 'Kayıt çok uzun oldu. Daha kısa sorun.';
            case 'start-failed': return 'Mikrofon başlatılamadı. Tekrar dokunun.';
            default: return 'Konuşma tanınamadı. Tekrar deneyin ya da yazarak sorun.';
        }
    }

    // Web Speech API hata adını uyarı koduna çevirir ('aborted' sessizdir: null).
    function speechErrorCode(name) {
        switch (name) {
            case 'not-allowed':
            case 'service-not-allowed': return 'not-allowed';
            case 'no-speech': return 'no-speech';
            case 'audio-capture': return 'audio-capture';
            case 'network': return 'network';
            case 'aborted': return null;
            default: return 'other';
        }
    }

    // getUserMedia hata adını uyarı koduna çevirir.
    function mediaErrorCode(err) {
        const name = err && err.name;
        if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') return 'not-allowed';
        if (name === 'NotFoundError' || name === 'NotReadableError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') return 'audio-capture';
        return 'start-failed';
    }

    // İstek hatasının bağlantı kaynaklı olup olmadığını söyler; değilse null (sunucunun mesajı gösterilir).
    function classifyRequestError(err, online) {
        if (online === false) return 'offline';
        if (!err) return null;
        const msg = String(err.message || '');
        if (err.name === 'AbortError' || /zaman aşımı/i.test(msg)) return 'timeout';
        if (err.status) return null;
        if (err.name === 'TypeError' || /Failed to fetch|NetworkError|Load failed|network/i.test(msg)) return 'fetch';
        return null;
    }

    // iOS Safari sesi yalnızca dokunuşla başlatılmış bir öğede çalar. Dokunuş anında bu sessiz WAV
    // (blob: adresinden, CSP media-src ile uyumlu) çalınıp durdurularak ses öğesinin kilidi açılır.
    function silentWavBytes(samples) {
        const n = Math.max(1, Math.min(8000, Number(samples) || 800));
        const rate = 8000;
        const buf = new ArrayBuffer(44 + n * 2);
        const v = new DataView(buf);
        const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
        str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
        str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
        str(36, 'data'); v.setUint32(40, n * 2, true);
        return new Uint8Array(buf);
    }

    // Oturum içi sohbet geçmişi (sessionStorage): yalnızca metin alanları, sınırlı boyut.
    const HISTORY_MAX = 40;
    function cleanMessage(m) {
        if (!m || (m.role !== 'user' && m.role !== 'bot')) return null;
        const text = typeof m.text === 'string' ? m.text.slice(0, 4000) : '';
        if (!text) return null;
        const out = { role: m.role, text };
        if (typeof m.speech === 'string' && m.speech) out.speech = m.speech.slice(0, 4000);
        if (m.error) out.error = true;
        if (m.used && typeof m.used === 'object') out.used = { app_data: !!m.used.app_data, web: !!m.used.web };
        return out;
    }
    function serializeHistory(messages) {
        const list = (Array.isArray(messages) ? messages : []).map(cleanMessage).filter(Boolean);
        return JSON.stringify(list.slice(-HISTORY_MAX));
    }
    function parseHistory(json) {
        try {
            const arr = JSON.parse(String(json || '[]'));
            return Array.isArray(arr) ? arr.map(cleanMessage).filter(Boolean).slice(-HISTORY_MAX) : [];
        } catch (_) { return []; }
    }

    // ---- Özet ekranı biçimleri ----
    function formatCount(n) {
        const v = Math.round(Number(n) || 0);
        try { return v.toLocaleString('tr-TR'); } catch (_) { return String(v); }
    }
    // Değişim yüzdesi: { text: '+%12,3', tone: 'up' | 'down' | 'flat' | 'none' }
    function formatChange(p) {
        if (p === null || p === undefined || !Number.isFinite(Number(p))) return { text: '—', tone: 'none' };
        const v = Number(p);
        const abs = Math.abs(v).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
        if (v > 0) return { text: `+%${abs}`, tone: 'up' };
        if (v < 0) return { text: `−%${abs}`, tone: 'down' };
        return { text: '%0,0', tone: 'flat' };
    }
    function formatShare(p) {
        if (p === null || p === undefined || !Number.isFinite(Number(p))) return '—';
        return '%' + Number(p).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    }
    // 12 aylık eğilim çubukları: yüksekliği en büyük aya göre yüzde.
    function trendBars(trend) {
        const list = Array.isArray(trend) ? trend : [];
        const max = list.reduce((m, t) => Math.max(m, Number(t.total) || 0), 0);
        return list.map((t, i) => ({
            label: String(t.label || ''),
            total: Number(t.total) || 0,
            pct: max > 0 && Number(t.total) > 0 ? Math.max(3, Math.round((Number(t.total) * 100) / max)) : 0,
            has_data: t.has_data !== false,
            is_last: i === list.length - 1
        }));
    }

    return {
        PHONE_QUERY, isPhone, isIOS,
        voiceErrorText, speechErrorCode, mediaErrorCode, classifyRequestError,
        silentWavBytes, serializeHistory, parseHistory, HISTORY_MAX,
        formatCount, formatChange, formatShare, trendBars
    };
});
