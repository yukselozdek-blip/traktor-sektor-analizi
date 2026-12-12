'use strict';
// Türkçe okunuş sözlüğü (ai_pronunciations). Sesli okunacak metinde "term" geçtiğinde "say" okunur.
// Yönetim paneli (Yapay Zekâ Araçları) üzerinden eklenir/düzenlenir; sesli asistan önbellekten okur.
const { compileLexicon } = require('./tr-speech');

const MAX_TERM = 80;
const MAX_SAY = 160;
const MAX_ENTRIES = 2000;
const CACHE_MS = 30 * 1000;
// Terim: harf, rakam, boşluk ve . - / + & ' kullanılabilir. Okunuş: harf, rakam, boşluk ve noktalama.
const TERM_RE = /^[\p{L}\p{N}][\p{L}\p{N} .\-\/+&'’]*$/u;
const SAY_RE = /^[\p{L}\p{N} .,'’\-]+$/u;

function validateEntry(body, partial) {
    const b = body && typeof body === 'object' ? body : {};
    const out = {};
    if (b.term !== undefined || !partial) {
        const term = String(b.term == null ? '' : b.term).replace(/\s+/g, ' ').trim();
        if (!term) return { error: 'Terim boş olamaz' };
        if (term.length > MAX_TERM) return { error: `Terim en fazla ${MAX_TERM} karakter olabilir` };
        if (!TERM_RE.test(term)) return { error: 'Terim yalnızca harf, rakam, boşluk ve . - / + & \' içerebilir' };
        out.term = term;
    }
    if (b.say !== undefined || !partial) {
        const say = String(b.say == null ? '' : b.say).replace(/\s+/g, ' ').trim();
        if (!say) return { error: 'Okunuş boş olamaz' };
        if (say.length > MAX_SAY) return { error: `Okunuş en fazla ${MAX_SAY} karakter olabilir` };
        if (!SAY_RE.test(say)) return { error: 'Okunuş yalnızca harf, rakam, boşluk ve . , \' - içerebilir' };
        out.say = say;
    }
    if (b.enabled !== undefined) {
        if (typeof b.enabled !== 'boolean') return { error: 'enabled true/false olmalı' };
        out.enabled = b.enabled;
    }
    return { entry: out };
}

function createPronunciationStore(pool) {
    let cache = null;
    let cacheAt = 0;
    const invalidate = () => { cache = null; cacheAt = 0; };

    async function list() {
        try {
            const r = await pool.query('SELECT id, term, say, enabled, is_seed, updated_at FROM ai_pronunciations ORDER BY lower(term)');
            return r.rows;
        } catch (err) {
            if (err && err.code === '42P01') return []; // migration öncesi
            throw err;
        }
    }

    // Sesli okuma için derlenmiş sözlük (etkin kayıtlar). Hata olursa sözlüksüz devam edilir.
    async function compiled() {
        if (cache && Date.now() - cacheAt < CACHE_MS) return cache.value;
        let value = null;
        try {
            const rows = (await list()).filter(r => r.enabled);
            value = compileLexicon(rows);
        } catch (_) {
            value = null;
        }
        cache = { value };
        cacheAt = Date.now();
        return value;
    }

    async function create(entry, userId) {
        const count = (await pool.query('SELECT COUNT(*)::int AS c FROM ai_pronunciations')).rows[0].c;
        if (count >= MAX_ENTRIES) return { error: `Sözlükte en fazla ${MAX_ENTRIES} kayıt olabilir` };
        try {
            const r = await pool.query(
                `INSERT INTO ai_pronunciations (term, say, enabled, updated_by) VALUES ($1, $2, $3, $4)
                 RETURNING id, term, say, enabled, is_seed, updated_at`,
                [entry.term, entry.say, entry.enabled !== false, userId == null ? null : Number(userId)]
            );
            invalidate();
            return { row: r.rows[0] };
        } catch (err) {
            if (err && err.code === '23505') return { error: 'Bu terim sözlükte zaten var', conflict: true };
            throw err;
        }
    }

    async function update(id, entry, userId) {
        const sets = [];
        const vals = [];
        for (const k of ['term', 'say', 'enabled']) {
            if (entry[k] === undefined) continue;
            vals.push(entry[k]);
            sets.push(`${k} = $${vals.length}`);
        }
        if (!sets.length) return { error: 'Değişiklik yok' };
        vals.push(userId == null ? null : Number(userId));
        sets.push(`updated_by = $${vals.length}`);
        vals.push(Number(id));
        try {
            const r = await pool.query(
                `UPDATE ai_pronunciations SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length}
                 RETURNING id, term, say, enabled, is_seed, updated_at`, vals);
            invalidate();
            return r.rows[0] ? { row: r.rows[0] } : { notFound: true };
        } catch (err) {
            if (err && err.code === '23505') return { error: 'Bu terim sözlükte zaten var', conflict: true };
            throw err;
        }
    }

    async function remove(id) {
        const r = await pool.query('DELETE FROM ai_pronunciations WHERE id = $1 RETURNING id, term', [Number(id)]);
        invalidate();
        return r.rows[0] || null;
    }

    // Uygulama verisinden öneri: satışı en yüksek modellerin adlarından, harf + rakam içeren ve sözlükte olmayanlar.
    async function suggestFromData(limit) {
        const r = await pool.query(
            `SELECT b.name AS brand, tm.model_name AS model, COALESCE(SUM(sd.quantity), 0)::bigint AS qty
             FROM tractor_models tm
             JOIN brands b ON b.id = tm.brand_id
             LEFT JOIN sales_data sd ON sd.model_id = tm.id
             GROUP BY b.name, tm.model_name
             ORDER BY qty DESC, tm.model_name
             LIMIT 400`);
        return r.rows.map(x => ({ brand: x.brand, model: x.model, qty: Number(x.qty) }))
            .filter(x => /[A-Za-zÇĞİÖŞÜçğıöşü]/.test(x.model) && /\d/.test(x.model))
            .slice(0, Math.max(1, Math.min(Number(limit) || 30, 100)));
    }

    return { list, compiled, create, update, remove, suggestFromData, invalidate };
}

module.exports = { createPronunciationStore, validateEntry, MAX_TERM, MAX_SAY };
