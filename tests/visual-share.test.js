'use strict';
// Sesli sohbetteki görseli e-posta / WhatsApp ile gönderme.
// - Saf yardımcılar (imza, resim doğrulama, e-posta ve sayfa içeriği): DB gerektirmez.
// - Rotalar sahte uygulama ve sahte veritabanıyla: DB gerektirmez, gerçek e-posta gitmez.
// - Uçtan uca (gerçek sunucu + Postgres, e-posta dosyaya yazılır): CI'da.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vs = require('../src/lib/visual-share');
const VV = require('../public/voice-visual.js');
const { startServer, SKIP_DB, SKIP_REASON, JWT_SECRET } = require('./helpers');

const SECRET = 'test-secret-for-visual-share';
const SPEC = () => ({
    template: 'market_share', title: 'Pazar payı', subject: 'Konya', period: '2025', total: 1200, share: null,
    prev: { total: 1000, label: '2024' }, group: 'brand', group_title: 'Markalara göre', unit: 'adet', source: 'TÜİK tescil verisi',
    kind: 'bar', views: ['bar', 'table', 'map'],
    items: [{ label: 'NEW HOLLAND', value: 500, share: 41.7 }, { label: 'TÜMOSAN', value: 400, share: 33.3 }, { label: '<script>x</script>', value: 300, share: 25 }],
    ranked: false, map: { ranked: false, items: [{ label: 'KONYA', value: 1200, share: null }] }
});

// En küçük geçerli PNG başlığı (imza + IHDR); içerik doğrulanmaz, yalnız başlık ve boyut.
function fakePng(w, h, extra = 0) {
    const b = Buffer.alloc(33 + extra);
    b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4);
    b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii');
    b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return `data:image/png;base64,${b.toString('base64')}`;
}

describe('görsel paylaşımı: imza', () => {
    it('sunucunun imzaladığı tarif aynı kullanıcı için doğrulanır, JSON gidiş-dönüşünden sonra da', () => {
        const signed = vs.signVisual(SPEC(), 7, SECRET);
        assert.equal(typeof signed.sig, 'string');
        const back = JSON.parse(JSON.stringify(signed));
        const ok = vs.verifyVisual(back, 7, SECRET);
        assert.ok(ok);
        assert.equal(ok.sig, undefined);
        assert.equal(ok.title, 'Pazar payı');
    });

    it('değiştirilmiş tarif, başka kullanıcı, başka anahtar ve imzasız tarif reddedilir', () => {
        const signed = vs.signVisual(SPEC(), 7, SECRET);
        assert.equal(vs.verifyVisual(Object.assign({}, signed, { title: 'Sahte başlık' }), 7, SECRET), null);
        const items = JSON.parse(JSON.stringify(signed));
        items.items[0].value = 999999;
        assert.equal(vs.verifyVisual(items, 7, SECRET), null);
        assert.equal(vs.verifyVisual(signed, 8, SECRET), null);
        assert.equal(vs.verifyVisual(signed, 7, 'baska-anahtar'), null);
        assert.equal(vs.verifyVisual(SPEC(), 7, SECRET), null);
        assert.equal(vs.verifyVisual(null, 7, SECRET), null);
        assert.equal(vs.verifyVisual(vs.signVisual(Object.assign(SPEC(), { kind: 'script' }), 7, SECRET), 7, SECRET), null);
        assert.equal(vs.signVisual(null, 7, SECRET), null);
    });
});

describe('görsel paylaşımı: resim ve adres doğrulama', () => {
    it('PNG ve JPEG kabul edilir; bozuk, büyük ya da aşırı boyutlu resim reddedilir; boş resim isteğe bağlı', () => {
        const ok = vs.parseImageDataUrl(fakePng(1080, 1400));
        assert.equal(ok.mime, 'image/png');
        assert.ok(Buffer.isBuffer(ok.image));
        const jpg = vs.parseImageDataUrl(`data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64')}`);
        assert.equal(jpg.mime, 'image/jpeg');
        assert.deepEqual(vs.parseImageDataUrl(''), { image: null });
        assert.deepEqual(vs.parseImageDataUrl(undefined), { image: null });
        assert.ok(vs.parseImageDataUrl(fakePng(5000, 100)).error);
        assert.ok(vs.parseImageDataUrl(fakePng(0, 100)).error);
        assert.ok(vs.parseImageDataUrl(fakePng(100, 100, vs.MAX_IMAGE_BYTES)).error, 'çok büyük');
        assert.ok(vs.parseImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=').error);
        assert.ok(vs.parseImageDataUrl(`data:image/png;base64,${Buffer.from('not a png at all, really not').toString('base64')}`).error);
        assert.ok(vs.parseImageDataUrl({}).error);
    });

    it('e-posta adresi doğrulanır ve ekranda maskelenir', () => {
        assert.equal(vs.cleanEmail(' Ali@Firma.COM '), 'ali@firma.com');
        for (const bad of ['', 'ali', 'ali@', 'a@b', 'a b@c.com', 'a@b.com\nBcc: x@y.com', 'a@b.com,c@d.com', `${'a'.repeat(250)}@b.com`]) {
            assert.equal(vs.cleanEmail(bad), null, bad);
        }
        assert.equal(vs.maskEmail('yuksel@gmail.com'), 'yu***@gmail.com');
        assert.equal(vs.maskEmail('a@b.com'), 'a***@b.com');
        assert.equal(vs.maskEmail('bozuk'), '');
    });
});

describe('görsel paylaşımı: içerik', () => {
    it('e-posta: konu, tablo, bağlantı ve süre; metinler kaçışlanır; kendine gönderimde gönderen satırı yok', () => {
        const c = vs.emailContent(SPEC(), { url: 'https://app.example.test/paylasim/abc', imageUrl: 'https://app.example.test/paylasim/abc/gorsel', hasImage: true, expiresAt: '2027-01-12T10:00:00Z' });
        assert.match(c.subject, /Pazar payı \(2025\)/);
        assert.ok(!c.html.includes('<script>'), 'kaçışlanmalı');
        assert.ok(c.html.includes('&lt;script&gt;'));
        assert.ok(c.html.includes('NEW HOLLAND'));
        assert.ok(c.html.includes('https://app.example.test/paylasim/abc/gorsel'));
        assert.ok(c.html.includes('Çevrimiçi görüntüle'));
        assert.match(c.html, /Geçen yıla göre %20,0 artış/);
        assert.match(c.text, /1\. NEW HOLLAND: 500 adet \(%41,7\)/);
        assert.match(c.text, /2027 tarihine kadar açık/);
        assert.match(c.text, /Sesli asistanla konuşurken/);
    });

    it('e-posta: başkasına gönderimde gönderen adıyla anılır; bağlantı yoksa düğme ve resim yok', () => {
        const c = vs.emailContent(SPEC(), { url: '', imageUrl: '', hasImage: true, sender: { name: 'Yüksel Ö.', email: 'y@firma.com' } });
        assert.match(c.html, /Yüksel Ö\. \(y@firma\.com\) bu görseli/);
        assert.ok(!c.html.includes('Çevrimiçi görüntüle'));
        assert.ok(!c.html.includes('<img'));
        const stat = vs.emailContent({ kind: 'stat', views: ['stat'], items: [], title: 'Toplam', period: 'Ekim 2025', total: 4321 }, {});
        assert.match(stat.html, /4\.321/);
    });

    it('paylaşım sayfası: arama motorlarına kapalı, önizleme bilgileri var, metinler kaçışlanır', () => {
        const h = vs.sharePageHtml(SPEC(), { hasImage: true, imagePath: '/paylasim/abc/gorsel', imageAbs: 'https://x.test/paylasim/abc/gorsel', pageAbs: 'https://x.test/paylasim/abc', expiresAt: new Date() });
        assert.match(h, /<meta name="robots" content="noindex, nofollow">/);
        assert.match(h, /property="og:image" content="https:\/\/x\.test\/paylasim\/abc\/gorsel"/);
        assert.ok(!h.includes('<script>'));
        assert.ok(!/<script/i.test(h), 'sayfada betik yok');
        assert.ok(h.includes('TÜMOSAN'));
        const noImg = vs.sharePageHtml(SPEC(), { hasImage: false });
        assert.ok(!noImg.includes('<img'));
        assert.match(vs.goneHtml(), /bulunamadı/);
    });

    it('WhatsApp bağlantısı numarasız açılır, metin ve adres kodlanır', () => {
        const u = vs.whatsappUrl(SPEC(), 'https://app.example.test/paylasim/abc');
        assert.ok(u.startsWith('https://wa.me/?text='));
        const text = decodeURIComponent(u.slice('https://wa.me/?text='.length));
        assert.equal(text, 'Pazar payı · Konya · 2025\nhttps://app.example.test/paylasim/abc');
    });
});

describe('görsel paylaşımı: tarayıcıdaki resim çizimi', () => {
    it('resimde grafik ve harita bölümleri yer alır; grafik yoksa tablo, o da yoksa büyük rakam', () => {
        assert.deepEqual(VV.snapshotSections(VV.normalizeSpec(SPEC())), ['bar', 'map']);
        assert.deepEqual(VV.snapshotSections(VV.normalizeSpec(Object.assign(SPEC(), { kind: 'table', views: ['table'], map: null }))), ['table']);
        assert.deepEqual(VV.snapshotSections(VV.normalizeSpec({ kind: 'stat', views: ['stat'], items: [], total: 5 })), ['stat']);
        const lay = VV.snapshotLayout(VV.normalizeSpec(SPEC()));
        assert.equal(lay.width, 1080);
        assert.ok(lay.height > 600 && lay.height < 4800, String(lay.height));
        assert.equal(lay.sections.length, 2);
    });

    it('resim çizimi tarayıcı olmadan sahte tuvalde hatasız çalışır (harita verisi yoksa harita atlanır)', () => {
        const calls = [];
        const ctx2d = new Proxy({}, {
            get(t, k) {
                if (k === 'measureText') return s => ({ width: String(s).length * 12 });
                if (k === 'createLinearGradient') return () => ({ addColorStop() {} });
                if (k in t) return t[k];
                return (...a) => { calls.push([k, a]); };
            },
            set(t, k, v) { t[k] = v; return true; }
        });
        const doc = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx2d }) };
        for (const spec of [SPEC(), Object.assign(SPEC(), { kind: 'line', views: ['line'], group: 'month', items: [{ label: 'Oca', value: 10 }, { label: 'Şub', value: 30 }] }), { kind: 'stat', views: ['stat'], items: [], total: 42, title: 'Toplam' }]) {
            const canvas = VV.renderSnapshot(spec, { doc, win: {}, projected: null, host: 'app.example.test' });
            assert.ok(canvas && canvas.height > 0);
        }
        assert.ok(calls.some(c => c[0] === 'fillText' && c[1][0] === 'NEW HOLLAND'));
        assert.ok(calls.some(c => c[0] === 'fillText' && /app\.example\.test/.test(c[1][0])));
        assert.equal(VV.renderSnapshot({ kind: 'yok' }, { doc }), null);
    });
});

describe('görsel paylaşımı: asistan aracı', () => {
    it('send_visual kanal ve alıcı alanlarıyla bildirilir, canlı görüşme talimatında anılır', () => {
        const live = require('../src/lib/voice-live');
        assert.equal(live.SEND_VISUAL_TOOL.name, 'send_visual');
        assert.deepEqual(live.SEND_VISUAL_TOOL.parameters.properties.channel.enum, ['email', 'whatsapp']);
        assert.deepEqual(live.SEND_VISUAL_TOOL.parameters.properties.recipient.enum, ['self', 'other']);
        const setup = live.buildLiveSetup({ model: 'm', lang: 'tr', latest: null, persona: '', voice: 'Sulafat', webSearch: false, queryTool: { name: 'q', description: 'd', parameters: { type: 'object', properties: {} } } });
        assert.match(setup.systemInstruction.parts[0].text, /send_visual/);
    });
});

// ---------- rotalar (sahte uygulama, sahte veritabanı) ----------
describe('görsel paylaşımı rotaları (DB gerektirmez)', () => {
    const register = require('../src/routes/visual-share');
    const routes = {};
    const fakeApp = {};
    for (const m of ['get', 'post']) fakeApp[m] = (p, ...h) => { routes[`${m.toUpperCase()} ${p}`] = h[h.length - 1]; };
    const noop = (req, res, next) => next();
    const shares = [];
    const sends = [];
    const mails = [];
    let mailReady = true;
    let mailOk = true;
    const pool = {
        async query(sql, v) {
            if (/FROM users WHERE id/.test(sql)) return { rows: v[0] === 7 ? [{ email: 'owner@firma.com', full_name: 'Sahip Kişi' }] : [] };
            if (/COUNT\(\*\)::int AS c FROM visual_shares/.test(sql)) return { rows: [{ c: shares.filter(s => s.user_id === v[0]).length }] };
            if (/COUNT\(\*\)::int AS c FROM visual_share_sends/.test(sql)) return { rows: [{ c: sends.filter(s => s.user_id === v[0]).length }] };
            if (/INSERT INTO visual_shares/.test(sql)) {
                const row = { id: shares.length + 1, token: v[0], user_id: v[1], title: v[2], spec: JSON.parse(v[3]), image: v[4], image_mime: v[5], expires_at: new Date(Date.now() + 30 * 864e5), views: 0 };
                shares.push(row);
                return { rows: [{ expires_at: row.expires_at }] };
            }
            if (/DELETE FROM visual_shares/.test(sql) || /UPDATE visual_shares SET views/.test(sql)) return { rows: [] };
            if (/FROM visual_shares WHERE token = \$1 AND user_id = \$2/.test(sql)) return { rows: shares.filter(s => s.token === v[0] && s.user_id === v[1]) };
            if (/SELECT image, image_mime FROM visual_shares/.test(sql)) return { rows: shares.filter(s => s.token === v[0] && s.image) };
            if (/FROM visual_shares WHERE token = \$1 AND expires_at/.test(sql)) return { rows: shares.filter(s => s.token === v[0]).map(s => Object.assign({}, s, { has_image: !!s.image })) };
            if (/INSERT INTO visual_share_sends/.test(sql)) { sends.push({ share_id: v[0], user_id: v[1], channel: v[2], recipient: v[3] }); return { rows: [] }; }
            throw new Error(`beklenmeyen sorgu: ${sql}`);
        }
    };
    register(fakeApp, {
        pool, authMiddleware: noop, requireFeature: () => noop, secret: SECRET, baseUrl: 'https://app.example.test',
        isMailConfigured: () => mailReady,
        sendMail: async m => { mails.push(m); return { sent: mailOk }; }
    });
    const call = async (key, req) => {
        const res = { statusCode: 200, headers: {}, body: undefined, type(t) { this.headers['content-type'] = t; return this; },
            status(c) { this.statusCode = c; return this; }, set(k, v) { if (typeof k === 'object') Object.assign(this.headers, k); else this.headers[k] = v; return this; },
            json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; }, end() { return this; } };
        await routes[key]({ ip: '127.0.0.1', protocol: 'https', get: () => 'app.example.test', body: {}, params: {}, ...req }, res);
        return res;
    };
    const signed = () => vs.signVisual(SPEC(), 7, SECRET);

    it('imzasız ya da başkasının tarifi reddedilir; bozuk resim 400', async () => {
        assert.equal((await call('POST /api/visual-share', { user: { id: 7 }, body: { spec: SPEC() } })).statusCode, 400);
        assert.equal((await call('POST /api/visual-share', { user: { id: 8 }, body: { spec: signed() } })).statusCode, 400);
        assert.equal((await call('POST /api/visual-share', { user: { id: 7 }, body: { spec: signed(), image: 'data:text/html;base64,PGI+' } })).statusCode, 400);
        assert.equal(shares.length, 0);
    });

    it('paylaşım açılır: bağlantı, WhatsApp metni, maskeli kendi adresi, e-posta durumu', async () => {
        const r = await call('POST /api/visual-share', { user: { id: 7 }, body: { spec: JSON.parse(JSON.stringify(signed())), image: fakePng(1080, 1500) } });
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
        assert.match(r.body.token, /^[A-Za-z0-9_-]{20,40}$/);
        assert.equal(r.body.path, `/paylasim/${r.body.token}`);
        assert.equal(r.body.url, `https://app.example.test/paylasim/${r.body.token}`);
        assert.equal(r.body.share_text, 'Pazar payı · Konya · 2025');
        assert.equal(r.body.me, 'ow***@firma.com');
        assert.equal(r.body.mail_ready, true);
        assert.equal(r.body.has_image, true);
        assert.equal(shares[0].spec.sig, undefined, 'imza saklanmaz');
    });

    it('e-posta: varsayılan alıcı kendi adresi; başka adreste yanıt adresi sahibin adresi; resim ek olarak', async () => {
        const token = shares[0].token;
        const r = await call('POST /api/visual-share/:token/email', { user: { id: 7 }, params: { token }, body: {} });
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
        assert.deepEqual(r.body, { ok: true, sent: true, self: true, to: 'ow***@firma.com' });
        assert.equal(mails[0].to, 'owner@firma.com');
        assert.equal(mails[0].replyTo, undefined);
        assert.equal(mails[0].attachments.length, 1);
        assert.equal(mails[0].attachments[0].contentType, 'image/png');
        assert.match(mails[0].html, /paylasim\/.+\/gorsel/);
        const o = await call('POST /api/visual-share/:token/email', { user: { id: 7 }, params: { token }, body: { to: 'Musteri@Ornek.com' } });
        assert.equal(o.statusCode, 200);
        assert.equal(o.body.to, 'musteri@ornek.com');
        assert.equal(mails[1].to, 'musteri@ornek.com');
        assert.equal(mails[1].replyTo, 'owner@firma.com');
        assert.match(mails[1].html, /Sahip Kişi/);
        assert.equal(sends.length, 2);
    });

    it('e-posta: geçersiz adres 400, başkasının paylaşımı 404, e-posta kapalıysa 503, gönderilemezse 502', async () => {
        const token = shares[0].token;
        assert.equal((await call('POST /api/visual-share/:token/email', { user: { id: 7 }, params: { token }, body: { to: 'a@b.com\nBcc: c@d.com' } })).statusCode, 400);
        assert.equal((await call('POST /api/visual-share/:token/email', { user: { id: 8 }, params: { token }, body: {} })).statusCode, 404);
        assert.equal((await call('POST /api/visual-share/:token/email', { user: { id: 7 }, params: { token: 'kisa' }, body: {} })).statusCode, 404);
        mailReady = false;
        const off = await call('POST /api/visual-share/:token/email', { user: { id: 7 }, params: { token }, body: {} });
        assert.equal(off.statusCode, 503);
        assert.equal(off.body.code, 'MAIL_NOT_CONFIGURED');
        mailReady = true; mailOk = false;
        assert.equal((await call('POST /api/visual-share/:token/email', { user: { id: 7 }, params: { token }, body: {} })).statusCode, 502);
        mailOk = true;
        assert.equal(sends.length, 2, 'başarısız gönderim kaydedilmez');
    });

    it('herkese açık sayfa ve resim oturumsuz açılır; bilinmeyen jeton 404', async () => {
        const token = shares[0].token;
        const page = await call('GET /paylasim/:token', { params: { token } });
        assert.equal(page.statusCode, 200);
        assert.match(page.body, /Pazar payı/);
        assert.match(page.body, /noindex/);
        assert.equal(page.headers['X-Robots-Tag'], 'noindex, nofollow');
        const img = await call('GET /paylasim/:token/gorsel', { params: { token } });
        assert.equal(img.statusCode, 200);
        assert.equal(img.headers['Content-Type'], 'image/png');
        assert.ok(Buffer.isBuffer(img.body));
        assert.equal((await call('GET /paylasim/:token', { params: { token: 'A'.repeat(24) } })).statusCode, 404);
        assert.equal((await call('GET /paylasim/:token/gorsel', { params: { token: '../etc' } })).statusCode, 404);
    });
});

describe('mailer: ek dosya ve yanıt adresi', () => {
    it('Brevo isteğine ek (base64) ve replyTo eklenir', async () => {
        process.env.BREVO_API_KEY = 'k';
        process.env.MAIL_FROM = 'Traktör Sektör Analizi <no-reply@tarimtraktor.com>';
        delete process.env.MAIL_OUTBOX_FILE;
        const orig = global.fetch;
        const calls = [];
        global.fetch = async (url, opts) => { calls.push({ url, opts }); return { ok: true }; };
        try {
            const { sendMail } = require('../src/lib/mailer');
            const r = await sendMail({ to: 'a@b.com', subject: 'S', html: '<p>x</p>', replyTo: 'c@d.com', attachments: [{ filename: 'g.png', content: Buffer.from('PNGDATA'), contentType: 'image/png' }] });
            assert.equal(r.sent, true);
            const body = JSON.parse(calls[0].opts.body);
            assert.deepEqual(body.replyTo, { email: 'c@d.com' });
            assert.deepEqual(body.attachment, [{ name: 'g.png', content: Buffer.from('PNGDATA').toString('base64') }]);
        } finally {
            global.fetch = orig;
            delete process.env.BREVO_API_KEY;
            delete process.env.MAIL_FROM;
        }
    });
});

// ---------- uçtan uca (gerçek sunucu + Postgres) ----------
describe('görsel paylaşımı uçları', { skip: SKIP_DB && SKIP_REASON }, () => {
    let s, outbox, planVoice, planNo;
    before(async () => {
        outbox = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vshare-')), 'outbox.jsonl');
        s = await startServer({ env: { MAIL_OUTBOX_FILE: outbox, APP_BASE_URL: 'https://app.example.test' } });
        const mk = async (slug, feats) => (await s.pool.query(
            `INSERT INTO subscription_plans (name, slug, price_monthly, plan_limits, feature_keys) VALUES ($1,$1,0,$2::jsonb,$3::jsonb) RETURNING id`,
            [slug, JSON.stringify({ ai_queries_monthly: 5 }), JSON.stringify(feats)])).rows[0].id;
        planVoice = await mk('vs-voice', ['ai_insights', 'voice_assistant']);
        planNo = await mk('vs-none', ['dashboard']);
    });
    after(async () => { if (s) await s.stop(); });

    async function userOn(pid) {
        const u = await s.createUser({ role: 'brand_user' });
        await s.pool.query(`INSERT INTO subscriptions (user_id, plan_id, status, provider, current_period_start, current_period_end)
                            VALUES ($1,$2,'active','test',NOW(),NOW() + INTERVAL '30 days')`, [u.id, pid]);
        const res = await s.api('POST', '/api/auth/login', { body: { email: u.email, password: u.password } });
        return { ...u, token: res.json.token };
    }

    it('oturumsuz 401, sesli asistan paketi olmayan 402/403', async () => {
        assert.equal((await s.api('POST', '/api/visual-share', { body: {} })).status, 401);
        const u = await userOn(planNo);
        const r = await s.api('POST', '/api/visual-share', { token: u.token, body: { spec: vs.signVisual(SPEC(), u.id, JWT_SECRET) } });
        assert.ok([402, 403].includes(r.status), String(r.status));
    });

    it('paylaşım açılır, kendi adresine e-posta gider (ekli), sayfa ve resim herkese açık; süresi dolunca 404', async () => {
        const u = await userOn(planVoice);
        const spec = vs.signVisual(SPEC(), u.id, JWT_SECRET);
        const r = await s.api('POST', '/api/visual-share', { token: u.token, body: { spec, image: fakePng(1080, 1400) } });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.url, `https://app.example.test/paylasim/${r.json.token}`);
        assert.equal(r.json.mail_ready, true);
        const e = await s.api('POST', `/api/visual-share/${r.json.token}/email`, { token: u.token, body: {} });
        assert.equal(e.status, 200, e.text);
        assert.equal(e.json.self, true);
        const lines = fs.readFileSync(outbox, 'utf8').trim().split('\n').map(l => JSON.parse(l));
        const mail = lines[lines.length - 1];
        assert.equal(mail.to, u.email);
        assert.match(mail.subject, /Pazar payı/);
        assert.equal(mail.attachments.length, 1);
        const page = await s.api('GET', `/paylasim/${r.json.token}`);
        assert.equal(page.status, 200);
        assert.match(page.text, /NEW HOLLAND/);
        const img = await s.api('GET', `/paylasim/${r.json.token}/gorsel`);
        assert.equal(img.status, 200);
        assert.equal(img.headers.get('content-type'), 'image/png');
        const other = await userOn(planVoice);
        assert.equal((await s.api('POST', `/api/visual-share/${r.json.token}/email`, { token: other.token, body: {} })).status, 404);
        await s.pool.query(`UPDATE visual_shares SET expires_at = NOW() - INTERVAL '1 minute' WHERE token = $1`, [r.json.token]);
        assert.equal((await s.api('GET', `/paylasim/${r.json.token}`)).status, 404);
    });
});
