'use strict';
// Sesli asistan: ayar şifreleme/doğrulama yardımcıları (DB gerektirmez) ve uçların yetki, doğrulama,
// temel mod (anahtarsız) ve yönetim paneli anahtar maskesi davranışı (DB gerektirir).
// Hiçbir test gerçek bir sağlayıcıya istek göndermez: anahtar girilen durumda asistan kapalı tutulur.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, SKIP_DB, SKIP_REASON } = require('./helpers');
const { encrypt, decrypt, validateBaseUrl, redactSecrets, createAiSettingsStore } = require('../src/lib/ai-settings');
const { toSpeechText, buildSystemPrompt } = require('../src/lib/voice-text');

describe('ai-settings yardımcıları', () => {
    it('şifreleme gidiş-dönüş çalışır, her seferinde farklı çıktı üretir, bozuk veri null döner', () => {
        const a = encrypt('sk-test-1234567890');
        const b = encrypt('sk-test-1234567890');
        assert.notEqual(a, b);
        assert.ok(!a.includes('sk-test'));
        assert.equal(decrypt(a), 'sk-test-1234567890');
        assert.equal(decrypt('bozuk.veri.burada'), null);
        assert.equal(decrypt(a.slice(0, -4) + 'AAAA'), null);
        assert.equal(decrypt(''), null);
    });

    it('uç nokta adresi yalnızca herkese açık https adreslerini kabul eder', () => {
        assert.ok(validateBaseUrl('https://api.example.com/v1'));
        for (const bad of ['http://api.example.com/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://10.0.0.5/v1',
            'https://user:pw@api.example.com', 'https://db.internal/v1', 'ftp://x.com', 'nonsense', '']) {
            assert.equal(validateBaseUrl(bad), null, bad);
        }
    });

    it('hata ayrıntılarında anahtar benzeri metinler gizlenir', () => {
        const out = redactSecrets('Incorrect API key provided: sk-proj-abcdefghijklmnop and Bearer abcdefghijkl');
        assert.ok(!out.includes('abcdefghijklmnop'));
        assert.ok(!out.includes('Bearer abcdefghijkl'));
    });

    it('validatePatch: geçersiz değerleri reddeder, boş anahtar mevcut anahtarı korur', () => {
        const store = createAiSettingsStore({ query: async () => ({ rows: [] }) });
        assert.ok(store.validatePatch({ provider: 'yok' }).error);
        assert.ok(store.validatePatch({ enabled: 'evet' }).error);
        assert.ok(store.validatePatch({ daily_limit: -1 }).error);
        assert.ok(store.validatePatch({ daily_limit: 1.5 }).error);
        assert.ok(store.validatePatch({ model: 'gpt 5; drop' }).error);
        assert.ok(store.validatePatch({ api_key: 'kısa' }).error);
        assert.ok(store.validatePatch({ api_key: 'iki parça anahtar 12345' }).error);
        assert.ok(store.validatePatch({ persona: 'x'.repeat(2001) }).error);
        const ok = store.validatePatch({ enabled: true, provider: 'anthropic', model: 'claude-sonnet-5-5', api_key: '', daily_limit: 0 });
        assert.equal(ok.error, undefined);
        assert.equal(ok.patch.api_key, undefined);
        assert.equal(ok.patch.provider, 'anthropic');
    });
});

describe('sesli asistan metin yardımcıları', () => {
    it('sesli okumaya uygun düz metin üretir', () => {
        const s = toSpeechText('## Başlık\n**Kalın** metin [kaynak](https://example.com/x) ve `kod`');
        assert.ok(!/[#*`[\]]/.test(s), s);
        assert.ok(!s.includes('https://'), s);
        assert.ok(s.includes('Kalın'));
    });

    it('sistem talimatı seçilen dili ve operatör notunu içerir', () => {
        assert.match(buildSystemPrompt('en', null, ''), /English/);
        assert.match(buildSystemPrompt('zh', null, ''), /Chinese/);
        assert.match(buildSystemPrompt('tr', null, 'Fiyat tavsiyesi verme'), /Fiyat tavsiyesi verme/);
    });
});

describe('sesli asistan uçları', { skip: SKIP_DB && SKIP_REASON }, () => {
    let s, planAi, planNo, admin, viewer;
    const FAKE_KEY = 'test-only-not-a-real-key-WXYZ9876';

    before(async () => {
        s = await startServer();
        const mk = async (slug, feats) => (await s.pool.query(
            `INSERT INTO subscription_plans (name, slug, price_monthly, plan_limits, feature_keys) VALUES ($1,$1,0,$2::jsonb,$3::jsonb) RETURNING id`,
            [slug, JSON.stringify({ ai_queries_monthly: 5 }), JSON.stringify(feats)])).rows[0].id;
        planAi = await mk('va-ai', ['ai_insights']);
        planNo = await mk('va-none', ['dashboard']);
        admin = await s.createUserWithToken({ role: 'admin' });
        viewer = await s.createUserWithToken({ role: 'admin' });
        await s.pool.query("UPDATE users SET staff_role = 'viewer' WHERE id = $1", [viewer.id]);
    });
    after(async () => { if (s) await s.stop(); });

    async function userOn(pid) {
        const u = await s.createUser({ role: 'brand_user' });
        await s.pool.query(`INSERT INTO subscriptions (user_id, plan_id, status, provider, current_period_start, current_period_end)
                            VALUES ($1,$2,'active','test',NOW(),NOW() + INTERVAL '30 days')`, [u.id, pid]);
        const res = await s.api('POST', '/api/auth/login', { body: { email: u.email, password: u.password } });
        return { ...u, token: res.json.token };
    }
    const ask = (u, body) => s.api('POST', '/api/voice/ask', { token: u.token, body });

    it('oturumsuz 401; AI özelliği olmayan pakette 402/403', async () => {
        assert.equal((await s.api('POST', '/api/voice/ask', { body: { text: 'merhaba' } })).status, 401);
        assert.equal((await s.api('GET', '/api/voice/config')).status, 401);
        const u = await userOn(planNo);
        const r = await ask(u, { text: 'merhaba' });
        assert.ok([402, 403].includes(r.status), String(r.status));
    });

    it('doğrulama: metin olmayan / boş / çok uzun soru 400', async () => {
        const u = await userOn(planAi);
        for (const t of [undefined, 123, {}, '', '   ', 'a'.repeat(601)]) {
            assert.equal((await ask(u, { text: t })).status, 400, JSON.stringify(t));
        }
    });

    it('anahtar yokken temel modda çalışır ve mevcut veri asistanıyla cevap verir', async () => {
        const u = await userOn(planAi);
        const cfg = await s.api('GET', '/api/voice/config', { token: u.token });
        assert.equal(cfg.status, 200, cfg.text);
        assert.equal(cfg.json.mode, 'basic');
        assert.equal(cfg.json.stt, 'browser');
        assert.equal(cfg.json.tts, 'browser');
        const r = await ask(u, { text: '2024 yılında en çok satan marka hangisi?', lang: 'tr' });
        assert.equal(r.status, 200, r.text);
        assert.equal(typeof r.json.answer, 'string');
        assert.ok(r.json.answer.length > 0);
    });

    it('sunucu ses uçları kapalıyken 409, bilinmeyen cevap 404; hatalı ses 400', async () => {
        const u = await userOn(planAi);
        const tr = await s.api('POST', '/api/voice/transcribe', { token: u.token, body: { audio: 'AAAA', mime: 'audio/webm' } });
        assert.equal(tr.status, 409, tr.text);
        const bad = await s.api('POST', '/api/voice/transcribe', { token: u.token, body: { audio: '<script>', mime: 'audio/webm' } });
        assert.equal(bad.status, 400);
        const badMime = await s.api('POST', '/api/voice/transcribe', { token: u.token, body: { audio: 'AAAA', mime: 'text/html' } });
        assert.equal(badMime.status, 400);
        const sp = await s.api('POST', '/api/voice/speak', { token: u.token, body: { answer_id: 'a'.repeat(24) } });
        assert.equal(sp.status, 404);
        assert.equal((await s.api('DELETE', '/api/voice/history', { token: u.token })).status, 200);
    });

    it('yönetim paneli: yetkisiz 403; anahtar kaydedilir ama asla geri gösterilmez', async () => {
        const u = await userOn(planAi);
        assert.equal((await s.api('GET', '/api/admin/console/ai-settings', { token: u.token })).status, 403);
        assert.equal((await s.api('GET', '/api/admin/console/ai-settings', { token: viewer.token })).status, 403);
        assert.equal((await s.api('PUT', '/api/admin/console/ai-settings', { token: viewer.token, body: { enabled: true } })).status, 403);

        const g = await s.api('GET', '/api/admin/console/ai-settings', { token: admin.token });
        assert.equal(g.status, 200, g.text);
        assert.equal(g.json.settings.api_key_set, false);
        assert.ok(Array.isArray(g.json.catalog.providers));

        const bad = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { provider: 'yok' } });
        assert.equal(bad.status, 400);
        const noUrl = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { enabled: true, provider: 'openai_compatible', model: 'm1', base_url: '' } });
        assert.equal(noUrl.status, 400);

        // Asistan kapalı tutulur: test hiçbir sağlayıcıya istek göndermez.
        const put = await s.api('PUT', '/api/admin/console/ai-settings', {
            token: admin.token,
            body: { enabled: false, provider: 'openai', model: 'gpt-5-mini', api_key: FAKE_KEY, daily_limit: 7, persona: 'Kısa cevap ver' }
        });
        assert.equal(put.status, 200, put.text);
        assert.ok(!put.text.includes(FAKE_KEY));
        assert.equal(put.json.settings.api_key_set, true);
        assert.equal(put.json.settings.api_key_masked, '••••9876');
        assert.equal(put.json.settings.daily_limit, 7);

        const g2 = await s.api('GET', '/api/admin/console/ai-settings', { token: admin.token });
        assert.ok(!g2.text.includes(FAKE_KEY));
        const row = (await s.pool.query('SELECT api_key_enc FROM ai_settings WHERE id = 1')).rows[0];
        assert.ok(row.api_key_enc && !row.api_key_enc.includes(FAKE_KEY));

        const audit = await s.api('GET', '/api/admin/console/audit?action=ai_settings.update', { token: admin.token });
        assert.equal(audit.status, 200, audit.text);
        assert.ok(!audit.text.includes(FAKE_KEY));

        // Kapalıyken müşteriler temel modda kalır.
        const cfg = await s.api('GET', '/api/voice/config', { token: u.token });
        assert.equal(cfg.json.mode, 'basic');

        // Boş anahtar alanı mevcut anahtarı korur; silme seçeneği temizler.
        const keep = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { api_key: '', model: 'gpt-5' } });
        assert.equal(keep.json.settings.api_key_set, true);
        const clear = await s.api('PUT', '/api/admin/console/ai-settings', { token: admin.token, body: { clear_api_key: true } });
        assert.equal(clear.json.settings.api_key_set, false);
    });
});
