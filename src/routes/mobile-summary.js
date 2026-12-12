'use strict';
const { logRouteError } = require('../lib/log-error');
// Telefon özeti (/api/dashboard/mobile-summary): son veri ayının en önemli rakamları tek yanıtta.
// Kaynak sales_view (Toplam Pazar ve Tarihsel Gelişim ile aynı model yılı kuralı: N ve N-1).
// /api/dashboard ön ekiyle kullanıcıya özel yanıt önbelleğine girer; veri içe aktarılınca temizlenir.

const MONTHS_TR = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];
const MONTHS_TR_SHORT = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const TOP_BRANDS = 5;

function pct(curr, prev) {
    if (!(prev > 0)) return null;
    return Math.round(((curr - prev) * 1000) / prev) / 10;
}
function share(part, total) {
    if (!(total > 0)) return null;
    return Math.round((part * 1000) / total) / 10;
}
function shiftMonth(year, month, delta) {
    const idx = year * 12 + (month - 1) + delta;
    return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}
function monthLabel(year, month) { return `${MONTHS_TR[month - 1]} ${year}`; }
const num = v => Number(v) || 0;

function emptySummary() {
    return { period: null, market: null, trend: [], top_brands: [], focus: null };
}

// Saf hesap (DB'siz test edilir).
// totals: [{ year, month, total }] (son iki yıl, aylık pazar)
// monthBrands: [{ brand_id, name, color, year, total }] (son ay ve geçen yılın aynı ayı, marka bazında)
// ytdBrands: [{ brand_id, year, total }] (iki yılın Ocak..son ay toplamı, marka bazında)
function buildMobileSummary({ year, month, totals = [], monthBrands = [], ytdBrands = [], focusBrandId = null, focusBrandName = null }) {
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return emptySummary();
    const totalOf = (y, m) => {
        const r = totals.find(t => num(t.year) === y && num(t.month) === m);
        return r ? num(r.total) : 0;
    };
    const hasMonth = (y, m) => totals.some(t => num(t.year) === y && num(t.month) === m);

    const monthTotal = totalOf(year, month);
    const prev = shiftMonth(year, month, -1);
    const prevTotal = totalOf(prev.year, prev.month);
    const lastYearTotal = totalOf(year - 1, month);
    let ytd = 0, ytdPrev = 0;
    for (let m = 1; m <= month; m++) { ytd += totalOf(year, m); ytdPrev += totalOf(year - 1, m); }

    const trend = [];
    for (let i = 11; i >= 0; i--) {
        const p = shiftMonth(year, month, -i);
        trend.push({ year: p.year, month: p.month, label: MONTHS_TR_SHORT[p.month - 1], total: totalOf(p.year, p.month), has_data: hasMonth(p.year, p.month) });
    }

    // Marka sıralaması: son ay
    const byBrand = new Map();
    for (const r of monthBrands) {
        const id = num(r.brand_id);
        if (!byBrand.has(id)) byBrand.set(id, { brand_id: id, name: r.name || '', color: r.color || null, sales: 0, last_year: 0 });
        const b = byBrand.get(id);
        if (num(r.year) === year) b.sales += num(r.total);
        else if (num(r.year) === year - 1) b.last_year += num(r.total);
    }
    const ranked = [...byBrand.values()].filter(b => b.sales > 0)
        .sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name, 'tr'));
    ranked.forEach((b, i) => {
        b.rank = i + 1;
        b.share_pct = share(b.sales, monthTotal);
        b.change_pct = pct(b.sales, b.last_year);
    });
    const brandView = b => ({ brand_id: b.brand_id, name: b.name, color: b.color, rank: b.rank, sales: b.sales, share_pct: b.share_pct, change_pct: b.change_pct });

    let focus = null;
    const fid = focusBrandId ? num(focusBrandId) : 0;
    if (fid) {
        const b = ranked.find(x => x.brand_id === fid) || byBrand.get(fid);
        let fy = 0, fyPrev = 0;
        for (const r of ytdBrands) {
            if (num(r.brand_id) !== fid) continue;
            if (num(r.year) === year) fy += num(r.total);
            else if (num(r.year) === year - 1) fyPrev += num(r.total);
        }
        const sales = b ? b.sales : 0;
        focus = {
            brand_id: fid,
            name: (b && b.name) || focusBrandName || '',
            color: (b && b.color) || null,
            month_sales: sales,
            month_share_pct: share(sales, monthTotal),
            month_rank: b && b.rank ? b.rank : null,
            brand_count: ranked.length,
            month_change_pct: b ? pct(b.sales, b.last_year) : null,
            ytd_sales: fy,
            ytd_prev: fyPrev,
            ytd_change_pct: pct(fy, fyPrev),
            ytd_share_pct: share(fy, ytd)
        };
    }

    return {
        period: { year, month, label: monthLabel(year, month), month_name: MONTHS_TR[month - 1] },
        market: {
            month_total: monthTotal,
            prev_month: { year: prev.year, month: prev.month, label: monthLabel(prev.year, prev.month), total: prevTotal, change_pct: pct(monthTotal, prevTotal) },
            same_month_last_year: { year: year - 1, month, label: monthLabel(year - 1, month), total: lastYearTotal, change_pct: pct(monthTotal, lastYearTotal) },
            ytd: { months: month, label: month === 1 ? MONTHS_TR[0] : `${MONTHS_TR[0]}–${MONTHS_TR[month - 1]}`, total: ytd, prev_total: ytdPrev, change_pct: pct(ytd, ytdPrev) }
        },
        trend,
        top_brands: ranked.slice(0, TOP_BRANDS).map(brandView),
        focus
    };
}

function registerMobileSummary(app, ctx) {
    const { pool, authMiddleware } = ctx;

    app.get('/api/dashboard/mobile-summary', authMiddleware, async (req, res) => {
        try {
            // Marka kullanıcısı her zaman kendi markasını görür; yönetici isterse brand_id ile odak seçer.
            let focusBrandId = null;
            if (req.user.role === 'admin') {
                const q = parseInt(String(req.query.brand_id || ''), 10);
                focusBrandId = Number.isInteger(q) && q > 0 ? q : null;
            } else if (req.user.brand_id) {
                focusBrandId = Number(req.user.brand_id) || null;
            }

            const latestRes = await pool.query('SELECT MAX(year) AS max_year FROM sales_view');
            const year = parseInt(latestRes.rows[0]?.max_year, 10);
            if (!Number.isFinite(year)) return res.json(emptySummary());
            const monthRes = await pool.query('SELECT MAX(month) AS max_month FROM sales_view WHERE year = $1', [year]);
            const month = parseInt(monthRes.rows[0]?.max_month, 10);
            if (!Number.isFinite(month)) return res.json(emptySummary());

            const [totals, monthBrands, ytdBrands, focusName] = await Promise.all([
                pool.query(`SELECT year, month, SUM(quantity) AS total FROM sales_view
                            WHERE year IN ($1, $2) GROUP BY year, month`, [year - 1, year]),
                pool.query(`SELECT s.brand_id, b.name, b.primary_color AS color, s.year, SUM(s.quantity) AS total
                            FROM sales_view s JOIN brands b ON b.id = s.brand_id
                            WHERE s.month = $3 AND s.year IN ($1, $2)
                            GROUP BY s.brand_id, b.name, b.primary_color, s.year`, [year - 1, year, month]),
                focusBrandId
                    ? pool.query(`SELECT brand_id, year, SUM(quantity) AS total FROM sales_view
                                  WHERE brand_id = $1 AND year IN ($2, $3) AND month <= $4
                                  GROUP BY brand_id, year`, [focusBrandId, year - 1, year, month])
                    : Promise.resolve({ rows: [] }),
                focusBrandId ? pool.query('SELECT name FROM brands WHERE id = $1', [focusBrandId]) : Promise.resolve({ rows: [] })
            ]);

            res.json(buildMobileSummary({
                year, month,
                totals: totals.rows,
                monthBrands: monthBrands.rows,
                ytdBrands: ytdBrands.rows,
                focusBrandId,
                focusBrandName: focusName.rows[0]?.name || null
            }));
        } catch (err) {
            logRouteError(req, err, 'GET /api/dashboard/mobile-summary');
            res.status(500).json({ error: 'Sunucu hatası' });
        }
    });
}

module.exports = registerMobileSummary;
module.exports.buildMobileSummary = buildMobileSummary;
module.exports.shiftMonth = shiftMonth;
