'use strict';
// Sesli sohbetteki görseli gönderme (/api/visual-share*) ve herkese açık paylaşım sayfası (/paylasim/:token).
//
// Akış: sesli görüşmede açılan görseli tarayıcı resme çizer, sunucunun imzaladığı görsel tarifiyle birlikte
// POST /api/visual-share'e yollar. Sunucu paylaşım kaydı açar ve bağlantıyı verir:
// - E-posta: POST /api/visual-share/:token/email (alıcı boşsa kullanıcının kendi adresi). Resim ek olarak gider.
// - WhatsApp: tarayıcı bağlantıyı wa.me ile açar; kişi WhatsApp'ta alıcıyı seçip gönderir (otomatik mesaj yok).
// Paylaşım sayfası 30 gün açık kalır; tahmin edilemeyen jetonla açılır, arama motorlarına kapalıdır.
//
// Sınırlar: sesli asistan paketi (Enterprise), dakikalık hız sınırı, günde en çok 100 paylaşım ve 20 e-posta.
const rateLimit = require('express-rate-limit');
const { logRouteError } = require('../lib/log-error');
const { getBaseUrl } = require('../lib/app-url');
const mailer = require('../lib/mailer');
const vs = require('../lib/visual-share');

const MAX_SHARES_PER_DAY = 100;
const MAX_EMAILS_PER_DAY = 20;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,40}$/;

module.exports = function registerVisualShare(app, ctx) {
    const { pool, authMiddleware, requireFeature } = ctx;
    const secret = ctx.secret || require('../config').JWT_SECRET;
    const sendMail = ctx.sendMail || mailer.sendMail;
    const isMailConfigured = ctx.isMailConfigured || mailer.isMailReady;
    const baseUrl = ctx.baseUrl ? () => ctx.baseUrl : getBaseUrl;
    const featureGate = () => requireFeature('voice_assistant');

    const userLimiter = (name, max, msg) => rateLimit({
        windowMs: 60 * 1000, max, standardHeaders: true, legacyHeaders: false,
        keyGenerator: req => `visual-share-${name}-${req.user.id}`,
        message: { ok: false, error: msg }
    });
    const createLimiter = userLimiter('create', 10, 'Çok sık paylaşım yapıldı. Bir dakika sonra tekrar deneyin.');
    const emailLimiter = userLimiter('email', 5, 'Çok sık e-posta gönderildi. Bir dakika sonra tekrar deneyin.');

    async function ownerOf(uid) {
        const r = await pool.query('SELECT email, full_name FROM users WHERE id = $1', [uid]);
        return r.rows[0] || null;
    }
    async function countSince(table, uid, extra) {
        const r = await pool.query(
            `SELECT COUNT(*)::int AS c FROM ${table} WHERE user_id = $1 AND created_at > NOW() - INTERVAL '24 hours'${extra || ''}`, [uid]);
        return (r.rows[0] && r.rows[0].c) || 0;
    }

    // Paylaşım kaydı açar. Gövde: { spec (sunucunun imzaladığı görsel tarifi), image (data:image/png;base64,...) }
    app.post('/api/visual-share', authMiddleware, featureGate(), createLimiter, async (req, res) => {
        const uid = req.user.id;
        try {
            const b = req.body || {};
            const spec = vs.verifyVisual(b.spec, uid, secret);
            if (!spec) return res.status(400).json({ ok: false, error: 'Görsel doğrulanamadı. Görseli yeniden açıp tekrar deneyin.' });
            const img = vs.parseImageDataUrl(b.image);
            if (img.error) return res.status(400).json({ ok: false, error: img.error });
            if (await countSince('visual_shares', uid) >= MAX_SHARES_PER_DAY) {
                return res.status(429).json({ ok: false, error: 'Bugünkü paylaşım sınırına ulaşıldı. Yarın yeniden deneyebilirsiniz.' });
            }
            const token = vs.newToken();
            const ins = await pool.query(
                `INSERT INTO visual_shares (token, user_id, title, spec, image, image_mime, expires_at)
                 VALUES ($1, $2, $3, $4::jsonb, $5, $6, NOW() + make_interval(days => $7)) RETURNING expires_at`,
                [token, uid, vs.shareTitle(spec), JSON.stringify(spec), img.image, img.image ? img.mime : null, vs.SHARE_DAYS]);
            // Süresi dolanlar temizlenir (cevabı bekletmez).
            pool.query('DELETE FROM visual_shares WHERE expires_at < NOW()').catch(() => {});
            const owner = await ownerOf(uid);
            const base = baseUrl(req);
            const path = `/paylasim/${token}`;
            res.json({
                ok: true, token, path,
                url: base ? `${base}${path}` : null,
                share_text: vs.whatsappText(spec, '').trim(),
                expires_at: ins.rows[0].expires_at,
                has_image: !!img.image,
                me: owner ? vs.maskEmail(owner.email) : '',
                mail_ready: !!isMailConfigured()
            });
        } catch (err) {
            logRouteError(req, err, 'POST /api/visual-share');
            res.status(500).json({ ok: false, error: 'Paylaşım hazırlanamadı' });
        }
    });

    // E-posta ile gönderir. Gövde: { to? } — boşsa kullanıcının kendi adresi.
    app.post('/api/visual-share/:token/email', authMiddleware, featureGate(), emailLimiter, async (req, res) => {
        const uid = req.user.id;
        try {
            const token = String(req.params.token || '');
            if (!TOKEN_RE.test(token)) return res.status(404).json({ ok: false, error: 'Paylaşım bulunamadı' });
            const r = await pool.query(
                `SELECT id, spec, image, image_mime, expires_at FROM visual_shares WHERE token = $1 AND user_id = $2 AND expires_at > NOW()`,
                [token, uid]);
            const share = r.rows[0];
            if (!share) return res.status(404).json({ ok: false, error: 'Paylaşım bulunamadı' });
            const owner = await ownerOf(uid);
            if (!owner) return res.status(404).json({ ok: false, error: 'Kullanıcı bulunamadı' });
            const b = req.body || {};
            const wanted = b.to == null || b.to === '' ? null : vs.cleanEmail(b.to);
            if (b.to != null && b.to !== '' && !wanted) return res.status(400).json({ ok: false, error: 'E-posta adresi geçersiz' });
            const own = String(owner.email || '').trim().toLowerCase();
            const to = wanted || own;
            const self = to === own;
            if (!isMailConfigured()) {
                return res.status(503).json({ ok: false, code: 'MAIL_NOT_CONFIGURED', error: 'E-posta gönderimi henüz açık değil.' });
            }
            if (await countSince('visual_share_sends', uid, " AND channel = 'email'") >= MAX_EMAILS_PER_DAY) {
                return res.status(429).json({ ok: false, error: 'Bugünkü e-posta sınırına ulaşıldı. Yarın yeniden deneyebilirsiniz.' });
            }
            const spec = share.spec || {};
            const base = baseUrl(req);
            const url = base ? `${base}/paylasim/${token}` : '';
            const hasImage = !!share.image;
            const content = vs.emailContent(spec, {
                url, imageUrl: url ? `${url}/gorsel` : '', hasImage, expiresAt: share.expires_at,
                sender: self ? null : { name: owner.full_name, email: owner.email }
            });
            const ext = share.image_mime === 'image/jpeg' ? 'jpg' : 'png';
            const sent = await sendMail({
                to, subject: content.subject, text: content.text, html: content.html,
                replyTo: self ? undefined : owner.email,
                attachments: hasImage ? [{ filename: `traktor-sektor-analizi.${ext}`, content: share.image, contentType: share.image_mime || 'image/png' }] : undefined
            });
            if (!sent || !sent.sent) {
                return res.status(502).json({ ok: false, error: 'E-posta gönderilemedi. Biraz sonra yeniden deneyin.' });
            }
            await pool.query('INSERT INTO visual_share_sends (share_id, user_id, channel, recipient) VALUES ($1, $2, $3, $4)',
                [share.id, uid, 'email', to]);
            res.json({ ok: true, sent: true, self, to: self ? vs.maskEmail(to) : to });
        } catch (err) {
            logRouteError(req, err, 'POST /api/visual-share/:token/email');
            res.status(500).json({ ok: false, error: 'E-posta gönderilemedi' });
        }
    });

    async function findPublic(token) {
        if (!TOKEN_RE.test(token)) return null;
        const r = await pool.query(
            `SELECT id, spec, image_mime, (image IS NOT NULL) AS has_image, expires_at FROM visual_shares WHERE token = $1 AND expires_at > NOW()`,
            [token]);
        return r.rows[0] || null;
    }
    const publicHeaders = res => res.set({
        'Cache-Control': 'private, max-age=300',
        'X-Robots-Tag': 'noindex, nofollow',
        'Referrer-Policy': 'no-referrer'
    });

    // Herkese açık paylaşım sayfası: başlık, resim, tablo. Oturum gerekmez.
    app.get('/paylasim/:token', async (req, res) => {
        try {
            const token = String(req.params.token || '');
            const share = await findPublic(token);
            publicHeaders(res);
            if (!share) return res.status(404).type('html').send(vs.goneHtml());
            pool.query('UPDATE visual_shares SET views = views + 1 WHERE id = $1', [share.id]).catch(() => {});
            const base = baseUrl(req) || `${req.protocol}://${req.get('host')}`;
            const path = `/paylasim/${token}`;
            res.type('html').send(vs.sharePageHtml(share.spec || {}, {
                hasImage: share.has_image, imagePath: `${path}/gorsel`, imageAbs: `${base}${path}/gorsel`,
                pageAbs: `${base}${path}`, expiresAt: share.expires_at
            }));
        } catch (err) {
            logRouteError(req, err, 'GET /paylasim/:token');
            res.status(500).type('html').send(vs.goneHtml());
        }
    });

    app.get('/paylasim/:token/gorsel', async (req, res) => {
        try {
            const token = String(req.params.token || '');
            if (!TOKEN_RE.test(token)) return res.status(404).end();
            const r = await pool.query(
                `SELECT image, image_mime FROM visual_shares WHERE token = $1 AND expires_at > NOW() AND image IS NOT NULL`, [token]);
            const row = r.rows[0];
            if (!row) return res.status(404).end();
            publicHeaders(res);
            res.set('Content-Type', row.image_mime === 'image/jpeg' ? 'image/jpeg' : 'image/png');
            res.send(row.image);
        } catch (err) {
            logRouteError(req, err, 'GET /paylasim/:token/gorsel');
            res.status(500).end();
        }
    });
};
