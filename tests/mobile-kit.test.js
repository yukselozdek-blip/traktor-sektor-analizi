'use strict';
// Telefon görünümü: public/mobile.js yardımcıları, PWA manifesti ve sayfa iskeleti (DB ve tarayıcı gerektirmez).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const kit = require('../public/mobile.js');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = f => fs.readFileSync(path.join(PUBLIC, f), 'utf8');

describe('MobileKit', () => {
    it('telefon genişliğini masaüstü kenar çubuğu eşiğiyle aynı ayırır', () => {
        assert.equal(kit.isPhone({ matchMedia: q => ({ matches: q === kit.PHONE_QUERY }) }), true);
        assert.equal(kit.isPhone({ matchMedia: () => ({ matches: false }) }), false);
        assert.equal(kit.isPhone({ innerWidth: 390 }), true);
        assert.equal(kit.isPhone({ innerWidth: 768 }), false);
        assert.equal(kit.isPhone(null), false);
    });

    it('iPhone ve iPadOS tarayıcılarını tanır', () => {
        assert.equal(kit.isIOS({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X)' }), true);
        assert.equal(kit.isIOS({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 }), true);
        assert.equal(kit.isIOS({ userAgent: 'Mozilla/5.0 (Linux; Android 14)', platform: 'Linux armv8l', maxTouchPoints: 5 }), false);
    });

    it('mikrofon izni için iPhone ve Android’e ayrı Türkçe yol tarif eder', () => {
        assert.match(kit.voiceErrorText('not-allowed', { ios: true }), /Ayarlar > Safari > Mikrofon/);
        assert.match(kit.voiceErrorText('not-allowed', { ios: false }), /kilit simgesine/);
        assert.match(kit.voiceErrorText('insecure'), /https/);
        assert.match(kit.voiceErrorText('autoplay'), /hoparlöre dokunun/);
        assert.match(kit.voiceErrorText('autoplay-call'), /ortadaki düğmeye dokunun/);
        assert.ok(kit.voiceErrorText('bilinmeyen').length > 10);
    });

    it('konuşma tanıma ve mikrofon hatalarını uyarı koduna çevirir', () => {
        assert.equal(kit.speechErrorCode('aborted'), null);
        assert.equal(kit.speechErrorCode('service-not-allowed'), 'not-allowed');
        assert.equal(kit.speechErrorCode('no-speech'), 'no-speech');
        assert.equal(kit.speechErrorCode('language-not-supported'), 'other');
        assert.equal(kit.mediaErrorCode({ name: 'NotAllowedError' }), 'not-allowed');
        assert.equal(kit.mediaErrorCode({ name: 'NotReadableError' }), 'audio-capture');
        assert.equal(kit.mediaErrorCode(null), 'start-failed');
    });

    it('bağlantı hatalarını sunucu hatalarından ayırır', () => {
        assert.equal(kit.classifyRequestError(new Error('x'), false), 'offline');
        assert.equal(kit.classifyRequestError(new Error('İstek zaman aşımına uğradı'), true), 'timeout');
        assert.equal(kit.classifyRequestError(new TypeError('Load failed'), true), 'fetch');
        const apiErr = Object.assign(new Error('Bu özellik paketinizde yok'), { status: 402 });
        assert.equal(kit.classifyRequestError(apiErr, true), null);
    });

    it('geçerli bir sessiz WAV üretir', () => {
        const b = kit.silentWavBytes(100);
        const s = (o, n) => String.fromCharCode(...b.slice(o, o + n));
        assert.equal(s(0, 4), 'RIFF');
        assert.equal(s(8, 4), 'WAVE');
        assert.equal(s(36, 4), 'data');
        assert.equal(b.length, 44 + 200);
        const v = new DataView(b.buffer);
        assert.equal(v.getUint32(4, true), b.length - 8);
        assert.ok(b.slice(44).every(x => x === 0));
    });

    it('sohbet geçmişini yalnızca metin alanlarıyla ve sınırlı saklar', () => {
        const msgs = [
            { role: 'user', text: 'Merhaba', idx: 0 },
            { role: 'bot', text: 'Selam', speech: 'Selam', answer_id: 'abc', used: { app_data: 1, web: 0 } },
            { role: 'system', text: 'yok sayılır' },
            { role: 'bot', text: '' }
        ];
        const parsed = kit.parseHistory(kit.serializeHistory(msgs));
        assert.deepEqual(parsed, [
            { role: 'user', text: 'Merhaba' },
            { role: 'bot', text: 'Selam', speech: 'Selam', used: { app_data: true, web: false } }
        ]);
        const many = Array.from({ length: 60 }, (_, i) => ({ role: 'user', text: `s${i}` }));
        const kept = kit.parseHistory(kit.serializeHistory(many));
        assert.equal(kept.length, kit.HISTORY_MAX);
        assert.equal(kept[kept.length - 1].text, 's59');
        assert.deepEqual(kit.parseHistory('bozuk{'), []);
        assert.deepEqual(kit.parseHistory(null), []);
    });

    it('özet rakamlarını Türkçe biçimler', () => {
        assert.equal(kit.formatCount(12345), '12.345');
        assert.deepEqual(kit.formatChange(12.3), { text: '+%12,3', tone: 'up' });
        assert.deepEqual(kit.formatChange(-4), { text: '−%4,0', tone: 'down' });
        assert.deepEqual(kit.formatChange(0), { text: '%0,0', tone: 'flat' });
        assert.deepEqual(kit.formatChange(null), { text: '—', tone: 'none' });
        assert.equal(kit.formatShare(33.333), '%33,3');
        assert.equal(kit.formatShare(null), '—');
    });

    it('eğilim çubuklarını en büyük aya göre ölçekler', () => {
        const bars = kit.trendBars([{ label: 'Oca', total: 0 }, { label: 'Şub', total: 1 }, { label: 'Mar', total: 200 }]);
        assert.deepEqual(bars.map(b => b.pct), [0, 3, 100]);
        assert.equal(bars[2].is_last, true);
        assert.deepEqual(kit.trendBars(null), []);
    });
});

describe('PWA manifesti ve telefon iskeleti', () => {
    it('manifest geçerli JSON ve ikon dosyaları var', () => {
        const m = JSON.parse(read('manifest.webmanifest'));
        assert.equal(m.lang, 'tr');
        assert.equal(m.display, 'standalone');
        assert.equal(m.scope, '/');
        assert.ok(m.start_url.startsWith('/'));
        const sizes = m.icons.map(i => i.sizes);
        assert.ok(sizes.includes('192x192') && sizes.includes('512x512'));
        assert.ok(m.icons.some(i => i.purpose === 'maskable'));
        for (const icon of [...m.icons, ...m.shortcuts.flatMap(s => s.icons || [])]) {
            assert.ok(fs.existsSync(path.join(PUBLIC, icon.src)), `ikon yok: ${icon.src}`);
        }
        assert.ok(m.shortcuts.some(s => s.url.endsWith('#/voice')), 'Sesli sohbet kısayolu olmalı');
        assert.ok(fs.existsSync(path.join(PUBLIC, 'img/app/apple-touch-icon.png')));
    });

    it('sayfalar manifesti ve ana ekran ikonunu bağlar', () => {
        for (const f of ['index.html', 'login.html', 'landing.html']) {
            const html = read(f);
            assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest">/, f);
            assert.match(html, /<link rel="apple-touch-icon" href="\/img\/app\/apple-touch-icon\.png">/, f);
            assert.match(html, /<meta name="theme-color"/, f);
        }
    });

    it('index.html telefon alt çubuğunu ve mobile.js’i app_v3.js’ten önce yükler', () => {
        const html = read('index.html');
        assert.match(html, /<nav class="mobile-tabbar" id="mobileTabbar"/);
        assert.match(html, /data-voice-open data-voice-dock-btn/);
        assert.match(html, /viewport-fit=cover/);
        const iKit = html.indexOf('mobile.js?v=');
        const iApp = html.indexOf('app_v3.js?v=');
        assert.ok(iKit > 0 && iKit < iApp, 'mobile.js app_v3.js’ten önce yüklenmeli');
    });

    it('özet ekranı sayfa yükleyicilerinde ve rapor kaydında tanımlı', () => {
        const app = read('app_v3.js');
        assert.equal((app.match(/mobile: loadMobileHomePage,/g) || []).length, 2);
        assert.match(app, /\/api\/dashboard\/mobile-summary/);
        assert.match(read('report_registry.js'), /\n {8}mobile: \{/);
    });
});
