'use strict';
// Yönetim paneli: aylık TÜİK traktör tescil dosyasının yüklenmesi (/api/admin/console/tuik/*). Yalnızca superuser.
//
// Akış: dosya seçilir → POST /preview (hiçbir şey yazılmaz; doğrulama, eşleşmeyen marka/tipler, karşılaştırma) →
// eşleşmeyenler için kural tanımlanır (sonraki aylarda otomatik uygulanır) → POST /commit ile aynı dosya yeniden
// gönderilir; sunucu önizlemedeki özetle aynı olduğunu (sha256, adet, eşleşmeyen sayısı) kontrol edip tek işlemde yazar.
// Sunucu durum tutmaz: dosya her iki istekte de gövdede gelir (application/octet-stream, en fazla 15 MB).
const express = require('express');
const { requirePermission, requireSuperuser } = require('../middleware/permissions');
const { logRouteError } = require('../lib/log-error');
const { memoShared } = require('../lib/shared-memo');
const TM = require('../lib/tuik-monthly');
const TDB = require('../lib/tuik-monthly-db');

const ID_RE = /^\d{1,9}$/;
const SHA_RE = /^[a-f0-9]{64}$/;

function fileNameOf(req) {
    const raw = req.get('X-File-Name') || '';
    let name = raw;
    try { name = decodeURIComponent(raw); } catch (_) { /* olduğu gibi */ }
    return TM.cleanText(name).replace(/[\\/]/g, '_').slice(0, 200);
}

function bodyBuffer(req) {
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
        throw TM.userError('Dosya gönderilmedi. Dosya ham gövde olarak (application/octet-stream) gönderilmeli.', 400);
    }
    return req.body;
}

function sendError(req, res, err, label) {
    if (err && err.type === 'entity.too.large') {
        return res.status(413).json({ error: `Dosya çok büyük (en fazla ${Math.round(TM.MAX_FILE_BYTES / 1048576)} MB).` });
    }
    if (err && err.expose && err.status) {
        const body = { error: err.message };
        if (err.summary) body.summary = err.summary;
        return res.status(err.status).json(body);
    }
    if (err && err.code === '55P03') return res.status(409).json({ error: 'Başka bir TÜİK içe aktarması sürüyor. Biraz sonra yeniden deneyin.' });
    logRouteError(req, err, label);
    return res.status(500).json({ error: 'Sunucu hatası' });
}

module.exports = function registerTuikImport(app, { pool, authMiddleware }) {
    const guard = [authMiddleware, requirePermission(null), requireSuperuser];
    const rawParser = express.raw({ type: 'application/octet-stream', limit: TM.MAX_FILE_BYTES });
    // Ham gövde ayrıştırıcı; "çok büyük" gibi hataları anlaşılır yanıta çevirir
    function tuikRawBody(req, res, next) {
        rawParser(req, res, err => (err ? sendError(req, res, err, 'tuik upload body') : next()));
    }
    const ctx = req => ({ user: req.user, ip: req.ip });

    // Durum: veritabanındaki son ay, ay sayısı, son yüklemeler
    app.get('/api/admin/console/tuik/status', ...guard, async (req, res) => {
        try {
            res.json(await TDB.status(pool));
        } catch (err) { sendError(req, res, err, 'GET /api/admin/console/tuik/status'); }
    });

    // Önizleme: hiçbir şey yazmaz
    app.post('/api/admin/console/tuik/preview', ...guard, tuikRawBody, async (req, res) => {
        try {
            const buf = bodyBuffer(req);
            const { summary } = await TDB.analyze(pool, buf, { fileName: fileNameOf(req) });
            res.json({ summary });
        } catch (err) { sendError(req, res, err, 'POST /api/admin/console/tuik/preview'); }
    });

    // Yazma: önizlemedeki özet beklenen değer olarak gönderilir
    app.post('/api/admin/console/tuik/commit', ...guard, tuikRawBody, async (req, res) => {
        try {
            const buf = bodyBuffer(req);
            const sha = String(req.query.sha || '');
            if (!SHA_RE.test(sha)) throw TM.userError('Önizleme kimliği (sha) eksik. Önce önizleme yapın.', 400);
            const num = v => (v === undefined || v === '' ? null : (/^\d{1,9}$/.test(String(v)) ? Number(v) : NaN));
            const importedUnits = num(req.query.units);
            const unmatchedCount = num(req.query.unmatched);
            if (Number.isNaN(importedUnits) || Number.isNaN(unmatchedCount) || importedUnits === null || unmatchedCount === null) {
                throw TM.userError('Önizleme özeti eksik. Önce önizleme yapın.', 400);
            }
            const out = await TDB.commit(pool, buf, {
                fileName: fileNameOf(req),
                ...ctx(req),
                expect: { sha256: sha, importedUnits, unmatchedCount },
                allowUnmatched: req.query.allow_unmatched === '1',
                onCommitted: () => {
                    const cache = app.locals && app.locals.responseCache;
                    if (cache && typeof cache.clear === 'function') cache.clear();
                    if (typeof memoShared.clear === 'function') memoShared.clear();
                }
            });
            res.json({ result: out.result });
        } catch (err) { sendError(req, res, err, 'POST /api/admin/console/tuik/commit'); }
    });

    // Eşleştirme için katalog: markalar ve (brand verilirse) o markanın TÜİK tip adları
    app.get('/api/admin/console/tuik/catalog', ...guard, async (req, res) => {
        try {
            res.json(await TDB.catalogInfo(pool, TM.cleanText(req.query.brand).slice(0, 200)));
        } catch (err) { sendError(req, res, err, 'GET /api/admin/console/tuik/catalog'); }
    });

    app.get('/api/admin/console/tuik/rules', ...guard, async (req, res) => {
        try {
            res.json(await TDB.listRules(pool));
        } catch (err) { sendError(req, res, err, 'GET /api/admin/console/tuik/rules'); }
    });

    app.post('/api/admin/console/tuik/rules/brand', ...guard, async (req, res) => {
        try {
            const b = req.body || {};
            const rule = await TDB.saveBrandRule(pool, { raw: b.raw, action: b.action, target: b.target, note: b.note }, ctx(req));
            res.json({ rule });
        } catch (err) { sendError(req, res, err, 'POST /api/admin/console/tuik/rules/brand'); }
    });

    app.post('/api/admin/console/tuik/rules/model', ...guard, async (req, res) => {
        try {
            const b = req.body || {};
            const teknik = b.teknik && typeof b.teknik === 'object' ? b.teknik : {};
            const rule = await TDB.saveModelRule(pool, { brand: b.brand, raw: b.raw, action: b.action, target: b.target, note: b.note, teknik }, ctx(req));
            res.json({ rule });
        } catch (err) { sendError(req, res, err, 'POST /api/admin/console/tuik/rules/model'); }
    });

    app.delete('/api/admin/console/tuik/rules/:kind/:id', ...guard, async (req, res) => {
        try {
            const { kind, id } = req.params;
            if (!['brand', 'model'].includes(kind) || !ID_RE.test(id)) throw TM.userError('Geçersiz kural.', 400);
            res.json(await TDB.deleteRule(pool, kind, Number(id), ctx(req)));
        } catch (err) { sendError(req, res, err, 'DELETE /api/admin/console/tuik/rules/:kind/:id'); }
    });
};
