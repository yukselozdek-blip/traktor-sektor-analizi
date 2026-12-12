'use strict';
// Telefon özeti: /api/dashboard/mobile-summary hesabı (saf işlev, DB gerektirmez) ve uç nokta (DB varsa).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { buildMobileSummary, shiftMonth } = require('../src/routes/mobile-summary');
const { startServer, SKIP_DB, SKIP_REASON } = require('./helpers');

function totalsFor(map) {
    return Object.entries(map).map(([k, total]) => {
        const [year, month] = k.split('-').map(Number);
        return { year, month, total: String(total) }; // pg SUM metin döndürür
    });
}

describe('buildMobileSummary', () => {
    it('ayı geriye kaydırırken yıl değiştirir', () => {
        assert.deepEqual(shiftMonth(2025, 1, -1), { year: 2024, month: 12 });
        assert.deepEqual(shiftMonth(2025, 3, -11), { year: 2024, month: 4 });
        assert.deepEqual(shiftMonth(2024, 12, 1), { year: 2025, month: 1 });
    });

    it('son ay toplamını önceki ay, geçen yılın aynı ayı ve yılbaşından bugüne ile karşılaştırır', () => {
        const d = buildMobileSummary({
            year: 2025, month: 3,
            totals: totalsFor({ '2024-1': 100, '2024-2': 100, '2024-3': 200, '2024-12': 50, '2025-1': 120, '2025-2': 160, '2025-3': 240 })
        });
        assert.equal(d.period.label, 'Mart 2025');
        assert.equal(d.market.month_total, 240);
        assert.equal(d.market.prev_month.label, 'Şubat 2025');
        assert.equal(d.market.prev_month.total, 160);
        assert.equal(d.market.prev_month.change_pct, 50);
        assert.equal(d.market.same_month_last_year.total, 200);
        assert.equal(d.market.same_month_last_year.change_pct, 20);
        assert.equal(d.market.ytd.label, 'Ocak–Mart');
        assert.equal(d.market.ytd.total, 520);
        assert.equal(d.market.ytd.prev_total, 400);
        assert.equal(d.market.ytd.change_pct, 30);
        assert.equal(d.trend.length, 12);
        assert.deepEqual(d.trend.map(t => `${t.year}-${t.month}`).slice(0, 2), ['2024-4', '2024-5']);
        assert.equal(d.trend[11].total, 240);
        assert.equal(d.trend[0].has_data, false);
        assert.equal(d.trend[8].label, 'Ara');
        assert.equal(d.trend[8].total, 50);
    });

    it('Ocak ayında önceki ay geçen yılın Aralık ayıdır; önceki değer yoksa değişim boş kalır', () => {
        const d = buildMobileSummary({ year: 2026, month: 1, totals: totalsFor({ '2025-12': 80, '2026-1': 100 }) });
        assert.equal(d.market.prev_month.label, 'Aralık 2025');
        assert.equal(d.market.prev_month.change_pct, 25);
        assert.equal(d.market.same_month_last_year.total, 0);
        assert.equal(d.market.same_month_last_year.change_pct, null);
        assert.equal(d.market.ytd.label, 'Ocak');
    });

    it('ilk 5 markayı satışa göre sıralar, pay ve geçen yıla göre değişimi hesaplar', () => {
        const brands = [
            ['A', 50, 40], ['B', 30, 30], ['C', 10, 0], ['D', 5, 10], ['E', 3, 3], ['F', 2, 1], ['G', 0, 9]
        ];
        const monthBrands = [];
        brands.forEach(([name, now, last], i) => {
            if (now) monthBrands.push({ brand_id: i + 1, name, color: '#123456', year: 2025, total: String(now) });
            if (last) monthBrands.push({ brand_id: i + 1, name, color: '#123456', year: 2024, total: String(last) });
        });
        const d = buildMobileSummary({ year: 2025, month: 6, totals: totalsFor({ '2025-6': 100, '2024-6': 93 }), monthBrands });
        assert.equal(d.top_brands.length, 5);
        assert.deepEqual(d.top_brands.map(b => b.name), ['A', 'B', 'C', 'D', 'E']);
        assert.deepEqual(d.top_brands.map(b => b.rank), [1, 2, 3, 4, 5]);
        assert.equal(d.top_brands[0].share_pct, 50);
        assert.equal(d.top_brands[0].change_pct, 25);
        assert.equal(d.top_brands[2].change_pct, null, 'geçen yıl satışı yoksa değişim boş');
        assert.equal(d.top_brands[3].change_pct, -50);
    });

    it('odak markanın bu ayki sırasını, payını ve yılbaşından bugününü verir', () => {
        const monthBrands = [
            { brand_id: 1, name: 'A', color: '#111111', year: 2025, total: '60' },
            { brand_id: 2, name: 'B', color: '#222222', year: 2025, total: '40' },
            { brand_id: 2, name: 'B', color: '#222222', year: 2024, total: '50' }
        ];
        const ytdBrands = [{ brand_id: 2, year: 2025, total: '150' }, { brand_id: 2, year: 2024, total: '120' }];
        const d = buildMobileSummary({
            year: 2025, month: 2, totals: totalsFor({ '2025-1': 200, '2025-2': 100, '2024-1': 150, '2024-2': 150 }),
            monthBrands, ytdBrands, focusBrandId: 2, focusBrandName: 'B'
        });
        assert.equal(d.focus.name, 'B');
        assert.equal(d.focus.month_sales, 40);
        assert.equal(d.focus.month_rank, 2);
        assert.equal(d.focus.brand_count, 2);
        assert.equal(d.focus.month_share_pct, 40);
        assert.equal(d.focus.month_change_pct, -20);
        assert.equal(d.focus.ytd_sales, 150);
        assert.equal(d.focus.ytd_change_pct, 25);
        assert.equal(d.focus.ytd_share_pct, 50);
    });

    it('odak markanın bu ay satışı yoksa sırası boş, adı korunur', () => {
        const d = buildMobileSummary({ year: 2025, month: 2, totals: totalsFor({ '2025-2': 10 }), monthBrands: [], focusBrandId: 9, focusBrandName: 'Z' });
        assert.equal(d.focus.name, 'Z');
        assert.equal(d.focus.month_sales, 0);
        assert.equal(d.focus.month_rank, null);
        assert.equal(d.focus.month_share_pct, 0);
    });

    it('veri yoksa boş özet döner', () => {
        const d = buildMobileSummary({ year: NaN, month: NaN });
        assert.deepEqual(d, { period: null, market: null, trend: [], top_brands: [], focus: null });
    });
});

describe('GET /api/dashboard/mobile-summary', { skip: SKIP_DB && SKIP_REASON }, () => {
    let s, admin;
    before(async () => {
        s = await startServer();
        admin = await s.createUserWithToken({ role: 'admin' });
    });
    after(async () => { if (s) await s.stop(); });

    it('veri yokken 500 değil, boş özet döner', async () => {
        const r = await s.api('GET', '/api/dashboard/mobile-summary', { token: admin.token });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.market, null);
        assert.deepEqual(r.json.top_brands, []);
    });

    it('oturum olmadan 401 döner', async () => {
        const r = await s.api('GET', '/api/dashboard/mobile-summary');
        assert.equal(r.status, 401);
    });

    it('son ayın rakamlarını ve marka kullanıcısının kendi markasını verir', async () => {
        const b = await s.pool.query('SELECT id, name FROM brands ORDER BY id LIMIT 3');
        assert.ok(b.rows.length >= 3, 'tohum markalar olmalı');
        const [b1, b2, b3] = b.rows;
        await s.pool.query(
            `INSERT INTO sales_data (brand_id, year, month, quantity, data_source) VALUES
             ($1, 2025, 4, 30, 'test'), ($2, 2025, 4, 20, 'test'), ($3, 2025, 4, 10, 'test'),
             ($1, 2025, 5, 60, 'test'), ($2, 2025, 5, 30, 'test'), ($3, 2025, 5, 10, 'test'),
             ($1, 2024, 5, 50, 'test'), ($2, 2024, 5, 50, 'test')`,
            [b1.id, b2.id, b3.id]);
        // Yönetici: yanıt önbelleğini atlamak için farklı sorgu
        const r = await s.api('GET', `/api/dashboard/mobile-summary?brand_id=${b2.id}`, { token: admin.token });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.period.year, 2025);
        assert.equal(r.json.period.month, 5);
        assert.equal(r.json.market.month_total, 100);
        assert.equal(r.json.market.prev_month.total, 60);
        assert.equal(r.json.market.same_month_last_year.total, 100);
        assert.equal(r.json.market.same_month_last_year.change_pct, 0);
        assert.equal(r.json.top_brands[0].brand_id, b1.id);
        assert.equal(r.json.top_brands[0].share_pct, 60);
        assert.equal(r.json.focus.brand_id, b2.id);
        assert.equal(r.json.focus.month_rank, 2);

        const user = await s.createUser({ role: 'brand_user' });
        await s.pool.query('UPDATE users SET brand_id = $1 WHERE id = $2', [b3.id, user.id]);
        const login = await s.api('POST', '/api/auth/login', { body: { email: user.email, password: user.password } });
        assert.equal(login.status, 200, login.text);
        // Marka kullanıcısı başka markayı isteyemez: kendi markası odakta kalır
        const r2 = await s.api('GET', `/api/dashboard/mobile-summary?brand_id=${b1.id}`, { token: login.json.token });
        assert.equal(r2.status, 200, r2.text);
        assert.equal(r2.json.focus.brand_id, b3.id);
        assert.equal(r2.json.focus.month_sales, 10);
        assert.equal(r2.json.focus.month_rank, 3);
        assert.equal(r2.json.focus.ytd_sales, 20);
    });
});
