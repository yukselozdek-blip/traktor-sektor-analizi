'use strict';
const { logRouteError } = require('../lib/log-error');
// Health check, public legal pages, public reports and debug endpoints,
// moved verbatim from server.js. Registration order is preserved (called at the original position).
// WhatsApp kanalı (webhook ve n8n sorgu ucu) 2026-12'de kaldırıldı.
const { errMsg } = require('../config');

module.exports = function registerPublic(app, ctx) {
    const {
        pool, authMiddleware, adminOnly, getLatestSalesPeriod, getBrandCatalog, normalizeSearchText,
        buildBrandExecutiveData, renderBrandExecutiveHtml, buildBrandCompareExecutiveData, renderBrandCompareHtml,
        buildMarketOverviewData, renderMarketOverviewHtml, textToSql, buildSmartFallbackSql, executeSafeSql,
        interpretResults, buildCiroSql
    } = ctx;

    // ============================================
    // HEALTH CHECK
    // ============================================
    app.get('/health', async (req, res) => {
        try {
            await pool.query('SELECT 1');
            res.json({ status: 'ok', timestamp: new Date().toISOString(), service: 'traktor-sektor-analizi' });
        } catch {
            res.status(503).json({ status: 'error', message: 'Database bağlantı hatası' });
        }
    });

    // Hazırlık kontrolü (yük dengeleyici/izleme için): yalnızca durum, ayrıntı yok. Sonuç 2 sn önbelleklenir,
    // sık yoklamada veritabanı gereksiz yere yorulmaz. Kimlik doğrulaması istemez, sızıntı riski olmasın diye bilgi vermez.
    let readyCache = { at: 0, ok: true };
    app.get('/health/ready', async (req, res) => {
        res.set('Cache-Control', 'no-store');
        if (Date.now() - readyCache.at > 2000) {
            try {
                await Promise.race([pool.query('SELECT 1'), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 2000))]);
                readyCache = { at: Date.now(), ok: true };
            } catch (_) { readyCache = { at: Date.now(), ok: false }; }
        }
        res.status(readyCache.ok ? 200 : 503).json({ status: readyCache.ok ? 'ok' : 'fail' });
    });

    // Ayrıntılı sağlık (yalnızca yönetici): veritabanı gecikmesi, havuz, bellek, olay döngüsü gecikmesi, çalışma süresi.
    // Ayrıntılar saldırgana yol gösterebileceğinden herkese açık DEĞİLDİR.
    const SERVICE_STARTED_AT = Date.now();
    app.get('/health/deep', authMiddleware, adminOnly, async (req, res) => {
        const start = Date.now();
        const checks = {};
        let overall = 'ok';
        try {
            const t = Date.now();
            await Promise.race([pool.query('SELECT 1'), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
            checks.database = { status: 'ok', latency_ms: Date.now() - t, pool_total: pool.totalCount, pool_idle: pool.idleCount, pool_waiting: pool.waitingCount };
        } catch (e) {
            checks.database = { status: 'fail', error: String(e.message || e).slice(0, 120) };
            overall = 'fail';
        }
        const mem = process.memoryUsage();
        checks.memory = { rss_mb: Math.round(mem.rss / 1048576), heap_used_mb: Math.round(mem.heapUsed / 1048576), heap_total_mb: Math.round(mem.heapTotal / 1048576) };
        const lagStart = process.hrtime.bigint();
        await new Promise(r => setImmediate(r));
        checks.event_loop_lag_ms = Math.round(Number(process.hrtime.bigint() - lagStart) / 1e6);
        res.status(overall === 'ok' ? 200 : 503).json({
            status: overall,
            service: 'traktor-sektor-analizi',
            uptime_seconds: Math.floor((Date.now() - SERVICE_STARTED_AT) / 1000),
            node_version: process.version,
            checks,
            total_ms: Date.now() - start,
            timestamp: new Date().toISOString()
        });
    });

    app.get('/privacy-policy', (req, res) => {
        res.type('html').send(`<!doctype html>
<html lang="tr">
<head><meta charset="utf-8"><title>Privacy Policy</title></head>
<body style="font-family:Arial,sans-serif;max-width:900px;margin:40px auto;line-height:1.6;padding:0 16px;">
<h1>Gizlilik Politikasi</h1>
<p>Traktör Sektör Analizi hizmeti, kullanıcıların uygulamadaki yapay zekâ asistanına yazılı veya sesli olarak gönderdiği soruları yalnızca soru-cevap hizmeti sunmak amacıyla işler.</p>
<p>İşlenen veriler hesap bilgileri, soru içeriği, sorgu ve cevap kayıtları ile sınırlıdır. Bu veriler hizmet sunumu, güvenlik ve hata ayıklama amaçlarıyla kullanılır.</p>
<p>Veriler yetkisiz kişilerle paylaşılmaz; ancak yapay zekâ ve barındırma altyapı sağlayıcıları teknik işleme sürecinde kullanılabilir.</p>
<p>Veri silme talepleri icin <a href="/data-deletion">veri silme sayfasi</a> kullanilabilir.</p>
<p>Iletisim: yukselozdek@gmail.com</p>
</body></html>`);
    });

    app.get('/terms-of-service', (req, res) => {
        res.type('html').send(`<!doctype html>
<html lang="tr">
<head><meta charset="utf-8"><title>Terms of Service</title></head>
<body style="font-family:Arial,sans-serif;max-width:900px;margin:40px auto;line-height:1.6;padding:0 16px;">
<h1>Kullanim Kosullari</h1>
<p>Bu hizmet, traktör sektörü verileri üzerinde soru-cevap ve raporlama amaciyla sunulur.</p>
<p>Kullanici, hizmeti yasal amaçlarla kullanmayi kabul eder. Hizmet, mevcut veri kaynaklari ve üçüncü taraf servislerin sürekliligine baglidir.</p>
<p>Hizmet saglayici, veri kaynagi gecikmeleri veya üçüncü taraf servis kesintilerinden dogan dolayli zararlardan sorumlu tutulamaz.</p>
</body></html>`);
    });

    app.get('/data-deletion', (req, res) => {
        res.type('html').send(`<!doctype html>
<html lang="tr">
<head><meta charset="utf-8"><title>Data Deletion</title></head>
<body style="font-family:Arial,sans-serif;max-width:900px;margin:40px auto;line-height:1.6;padding:0 16px;">
<h1>Veri Silme Talebi</h1>
<p>Kullanici verilerinin silinmesini talep etmek icin yukselozdek@gmail.com adresine e-posta gönderebilir veya callback adresini kullanabilirsiniz.</p>
<p>Callback URL: <a href="/api/public/meta/data-deletion">/api/public/meta/data-deletion</a></p>
</body></html>`);
    });

    app.get('/api/public/meta/data-deletion', (req, res) => {
        res.json({
            url: 'https://affectionate-blessing-production-f2fe.up.railway.app/data-deletion',
            confirmation_code: 'sp-meta-deletion-request'
        });
    });

    app.post('/api/public/meta/data-deletion', (req, res) => {
        res.json({
            url: 'https://affectionate-blessing-production-f2fe.up.railway.app/data-deletion',
            confirmation_code: 'sp-meta-deletion-request'
        });
    });

    app.get('/public/reports/brand', async (req, res) => {
        try {
            const year = parseInt(req.query.year, 10);
            const brandKey = (req.query.brand || '').toString();
            const latestPeriod = await getLatestSalesPeriod();
            const brands = await getBrandCatalog();
            const brand = brands.find(item => item.slug === brandKey || normalizeSearchText(item.name) === normalizeSearchText(brandKey));
            if (!brand || !latestPeriod || !year) return res.status(404).send('Report not found');
            const report = await buildBrandExecutiveData(brand, year, latestPeriod);
            res.type('html').send(renderBrandExecutiveHtml(report));
        } catch (err) {
            console.error('Public brand report error:', err);
            res.status(500).send('Report error');
        }
    });

    app.get('/public/reports/compare', async (req, res) => {
        try {
            const year = parseInt(req.query.year, 10);
            const brand1Key = (req.query.brand1 || '').toString();
            const brand2Key = (req.query.brand2 || '').toString();
            const latestPeriod = await getLatestSalesPeriod();
            const brands = await getBrandCatalog();
            const brand1 = brands.find(item => item.slug === brand1Key || normalizeSearchText(item.name) === normalizeSearchText(brand1Key));
            const brand2 = brands.find(item => item.slug === brand2Key || normalizeSearchText(item.name) === normalizeSearchText(brand2Key));
            if (!brand1 || !brand2 || !latestPeriod || !year) return res.status(404).send('Report not found');
            const report = await buildBrandCompareExecutiveData([brand1, brand2], year, latestPeriod);
            res.type('html').send(renderBrandCompareHtml(report));
        } catch (err) {
            console.error('Public compare report error:', err);
            res.status(500).send('Report error');
        }
    });

    app.get('/public/reports/market', async (req, res) => {
        try {
            const year = parseInt(req.query.year, 10);
            const latestPeriod = await getLatestSalesPeriod();
            if (!latestPeriod || !year) return res.status(404).send('Report not found');
            const report = await buildMarketOverviewData(year, latestPeriod);
            res.type('html').send(renderMarketOverviewHtml(report));
        } catch (err) {
            console.error('Public market report error:', err);
            res.status(500).send('Report error');
        }
    });

    // ============================================
    // PUBLIC ASSISTANT ENDPOINTS
    // ============================================

    // Versiyon kontrolü (deploy doğrulama)
    app.get('/api/debug/version', authMiddleware, adminOnly, (req, res) => {
        res.json({ version: 'smart-fallback-v6-13patterns', deployed: new Date().toISOString() });
    });

    // Groq API test endpoint'i — Groq çalışıyor mu?
    app.get('/api/debug/groq-test', authMiddleware, adminOnly, async (req, res) => {
        const question = req.query.q || 'New Holland ile Massey Ferguson karşılaştır';
        try {
            const t0 = Date.now();
            const latestPeriod = await getLatestSalesPeriod();
            const conversationCtx = '';
            const sql = await textToSql(question, conversationCtx);
            const elapsed = Date.now() - t0;

            if (!sql) {
                // Fallback da dene
                const fallbackSql = buildSmartFallbackSql(question, latestPeriod);
                return res.json({
                    groqResult: 'FAILED',
                    groqError: ctx.lastGroqError || 'unknown',
                    elapsed: elapsed + 'ms',
                    fallbackSql: fallbackSql ? fallbackSql.substring(0, 300) : 'NO_FALLBACK',
                    groqApiKey: ctx.MINIMAX_API_KEY ? 'SET' : 'MISSING',
                    question
                });
            }

            // SQL'i çalıştır
            const result = await executeSafeSql(sql);
            const interpretation = await interpretResults(question, sql, result, '');

            res.json({
                groqResult: 'OK',
                sql: sql.substring(0, 300),
                elapsed: elapsed + 'ms',
                rowCount: result.rowCount || 0,
                error: result.error || null,
                interpretation: interpretation ? interpretation.substring(0, 200) + '...' : 'NULL (ham format)',
                question
            });
        } catch (err) {
            res.json({ error: errMsg(err), question });
        }
    });

    // Ciro motoru test endpoint'i
    app.get('/api/debug/ciro-test', authMiddleware, adminOnly, async (req, res) => {
        // 15 saniye genel timeout
        const timer = setTimeout(() => {
            if (!res.headersSent) res.status(504).json({ error: 'Endpoint timeout (15s)' });
        }, 15000);

        try {
            const brand = (req.query.brand || 'KUBOTA').toUpperCase();
            const year = parseInt(req.query.year) || 2023;
            const question = `${brand} markasının ${year} cirosu`;

            const latestPeriod = await getLatestSalesPeriod();
            const ciroSql = buildCiroSql(question, [], latestPeriod);

            if (!ciroSql) {
                clearTimeout(timer);
                return res.json({ error: 'buildCiroSql returned null', question, isCiroDetected: false });
            }

            const ciroResult = await executeSafeSql(ciroSql);

            // Timeout korumalı DB sorguları
            const teknikCheck = await Promise.race([
                pool.query('SELECT marka, COUNT(*) as model_count, AVG(fiyat_usd)::numeric(12,2) as avg_fiyat FROM teknik_veri WHERE UPPER(marka) ILIKE $1 AND fiyat_usd > 0 GROUP BY marka', [`%${brand}%`]),
                new Promise((_, rej) => setTimeout(() => rej(new Error('teknik_veri timeout')), 5000))
            ]).catch(e => ({ rows: [], error: e.message }));

            const brandsCheck = await Promise.race([
                pool.query('SELECT id, name FROM brands WHERE UPPER(name) ILIKE $1', [`%${brand}%`]),
                new Promise((_, rej) => setTimeout(() => rej(new Error('brands timeout')), 5000))
            ]).catch(e => ({ rows: [], error: e.message }));

            clearTimeout(timer);
            if (res.headersSent) return;

            return res.json({
                version: 'ciro-engine-v3',
                question,
                ciroSql: ciroSql.substring(0, 400),
                ciroResult: ciroResult.error ? { error: ciroResult.error } : { rows: ciroResult.rows, rowCount: ciroResult.rowCount },
                teknik_veri_check: teknikCheck.rows || [],
                teknik_veri_error: teknikCheck.error || null,
                brands_check: brandsCheck.rows || [],
                brands_error: brandsCheck.error || null
            });
        } catch (err) {
            logRouteError(req, err, 'GET /api/debug/ciro-test');
            clearTimeout(timer);
            if (!res.headersSent) res.status(500).json({ error: errMsg(err) });
        }
    });
};
