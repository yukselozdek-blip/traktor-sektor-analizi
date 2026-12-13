// ============================================
// SESLİ GÖRÜŞMEDE TAM EKRAN GÖRSEL — tablo, çubuk/çizgi grafik, Türkiye il haritası
// ============================================
// Asistan satış verisine baktığında sunucu, sonucun yanında bir görsel tarifi gönderir
// (src/lib/sales-query.js salesVisual; rapor şablonuna göre). Bu dosya onu görüşmenin üstünde tam ekran çizer:
// sıralama -> çubuk grafik, aylar/yıllar -> çizgi grafik, iller -> il haritası, istenirse tablo, tek rakam -> büyük sayı.
// Birden çok görünüm (grafik, tablo, harita) varsa üstte sekmeler çıkar; sola/sağa kaydırınca değişir.
// Görüşme altta sürer: üst çubukta küçük küre ve durum yazısı görünür. "Gönder" düğmesi (ya da asistanın
// send_visual aracı) görseli tek bir resme çizer; e-postayla ya da WhatsApp ile gönderilir (opts.onShare). Kapatma: Kapat düğmesi, aşağı kaydırma, Esc
// ya da asistanın hide_visual aracı. Yeni sonuç gelince ekran yenilenir.
// Tarayıcıda window.VoiceVisual, testlerde require('../public/voice-visual.js') ile kullanılır.
// Saf yardımcılar (adlar, harita çizimi, tablo) DOM'a dokunmaz; createCard tarayıcı ister.
(function attachVoiceVisual(root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.VoiceVisual = api;
})(typeof self !== 'undefined' ? self : this, function voiceVisualFactory() {
    'use strict';

    const GEO_URL = '/tr-cities.json';
    const MAP_W = 900;
    const MAP_H = 420;
    const KINDS = ['bar', 'line', 'table', 'map', 'stat'];
    const VIEW_LABEL = { bar: 'Grafik', line: 'Grafik', table: 'Tablo', map: 'Harita', stat: 'Özet' };

    // ---- saf yardımcılar ----
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmtInt = n => (Number.isFinite(Number(n)) ? Math.round(Number(n)).toLocaleString('tr-TR') : '');
    const fmtPct = n => (Number.isFinite(Number(n)) ? Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '');

    // İl adı karşılaştırma anahtarı: Türkçe harfler ASCII, yalnız harf ve rakam. Haritadaki eski yazımlar eşlenir.
    const FOLD = { Ç: 'C', Ğ: 'G', İ: 'I', I: 'I', Ö: 'O', Ş: 'S', Ü: 'U', Â: 'A', Î: 'I', Û: 'U' };
    const PROVINCE_ALIASES = { AFYON: 'AFYONKARAHISAR', ICEL: 'MERSIN', KMARAS: 'KAHRAMANMARAS', KINKKALE: 'KIRIKKALE' };
    function provinceKey(name) {
        const k = String(name == null ? '' : name).toLocaleUpperCase('tr-TR')
            .replace(/[ÇĞİIÖŞÜÂÎÛ]/g, c => FOLD[c] || c)
            .replace(/[^A-Z0-9]/g, '');
        return PROVINCE_ALIASES[k] || k;
    }

    // GeoJSON illerini kartın boyutuna yansıtır (enlem düzeltmeli eşdikdörtgen; Türkiye için yeterli).
    function projectProvinces(geo, width, height) {
        const W = width || MAP_W;
        const H = height || MAP_H;
        const feats = (geo && Array.isArray(geo.features) ? geo.features : []).filter(f => f && f.geometry);
        const polysOf = g => (g.type === 'Polygon' ? [g.coordinates] : (g.type === 'MultiPolygon' ? g.coordinates : []));
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const f of feats) for (const poly of polysOf(f.geometry)) for (const ring of poly) for (const [x, y] of ring) {
            if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        if (!Number.isFinite(minX)) return { width: W, height: H, provinces: [] };
        const k = Math.cos(((minY + maxY) / 2) * Math.PI / 180);
        const pad = 6;
        const s = Math.min((W - 2 * pad) / ((maxX - minX) * k), (H - 2 * pad) / (maxY - minY));
        const ox = (W - (maxX - minX) * k * s) / 2;
        const oy = (H - (maxY - minY) * s) / 2;
        const px = x => ox + (x - minX) * k * s;
        const py = y => oy + (maxY - y) * s;
        const provinces = feats.map(f => {
            const name = (f.properties && (f.properties.name || f.properties.Name)) || '';
            let d = '';
            let cx = 0, cy = 0, n = 0;
            for (const poly of polysOf(f.geometry)) for (const ring of poly) {
                let last = null;
                const pts = [];
                for (const [x, y] of ring) {
                    const p = [px(x), py(y)];
                    // çok yakın noktalar atlanır: harita küçük, yol kısa kalsın
                    if (last && Math.abs(p[0] - last[0]) < 0.6 && Math.abs(p[1] - last[1]) < 0.6) continue;
                    pts.push(p); last = p;
                    cx += p[0]; cy += p[1]; n++;
                }
                if (pts.length >= 3) d += 'M' + pts.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('L') + 'Z';
            }
            return { name, key: provinceKey(name), d, cx: n ? cx / n : 0, cy: n ? cy / n : 0 };
        }).filter(p => p.d);
        return { width: W, height: H, provinces };
    }

    // Harita: sıralı veride renk koyuluğu satış adedine göre (5 kademe), il süzgecinde seçilen iller vurgulanır.
    function mapSvg(projected, spec) {
        const items = (spec && Array.isArray(spec.items)) ? spec.items : [];
        const byKey = new Map();
        for (const it of items) byKey.set(provinceKey(it.label), it);
        const max = Math.max(1, ...items.map(it => Number(it.value) || 0));
        const level = v => (v > 0 ? Math.min(5, 1 + Math.floor(4 * Math.sqrt(v / max))) : 0);
        const ranked = !!(spec && spec.ranked);
        const paths = projected.provinces.map(p => {
            const it = byKey.get(p.key);
            const lv = it ? (ranked ? level(Number(it.value) || 0) : 5) : 0;
            const tip = it ? `${p.name}${it.value ? `: ${fmtInt(it.value)} adet` : ''}` : p.name;
            return `<path class="vv-prov" data-level="${lv}" d="${p.d}"><title>${esc(tip)}</title></path>`;
        }).join('');
        // Öne çıkan illerin adı haritada yazılır: sıralıysa ilk 3, değilse seçilen iller (en çok 3).
        const marked = items.slice(0, 3)
            .map(it => projected.provinces.find(p => p.key === provinceKey(it.label))).filter(Boolean);
        const labels = marked.map(p => `<text class="vv-prov-label" x="${p.cx.toFixed(1)}" y="${p.cy.toFixed(1)}">${esc(p.name)}</text>`).join('');
        return `<svg class="vv-map" viewBox="0 0 ${projected.width} ${projected.height}" role="img" aria-label="${esc(spec && spec.title ? spec.title : 'Türkiye il haritası')}">${paths}${labels}</svg>`;
    }

    // Başlık: konu, dönem, toplam, pazar payı, geçen yıl değişimi.
    function headerHtml(spec) {
        const facts = [];
        if (Number(spec.total) > 0 && spec.kind !== 'stat') facts.push(`<span class="vv-fact"><strong>${fmtInt(spec.total)}</strong> adet</span>`);
        if (spec.share != null) facts.push(`<span class="vv-fact">Pazar payı <strong>%${fmtPct(spec.share)}</strong></span>`);
        if (spec.prev && spec.prev.total > 0 && Number(spec.total) > 0) {
            const ch = 100 * (spec.total - spec.prev.total) / spec.prev.total;
            const cls = ch > 0.05 ? 'is-up' : (ch < -0.05 ? 'is-down' : '');
            const txt = Math.abs(ch) < 0.05 ? 'değişim yok' : `%${fmtPct(Math.abs(ch))} ${ch > 0 ? 'artış' : 'düşüş'}`;
            facts.push(`<span class="vv-fact ${cls}" title="${esc(spec.prev.label)}: ${fmtInt(spec.prev.total)} adet">Geçen yıla göre <strong>${esc(txt)}</strong></span>`);
        }
        return `<div class="vv-head">
            <p class="vv-title">${esc(spec.title || 'Satış')}</p>
            ${spec.subject ? `<p class="vv-subject">${esc(spec.subject)}</p>` : ''}
            <p class="vv-period">${esc(spec.period || '')}${spec.group_title && spec.kind !== 'stat' ? ` · ${esc(spec.group_title)}` : ''}</p>
            ${facts.length ? `<div class="vv-facts">${facts.join('')}</div>` : ''}
        </div>`;
    }

    // Tek rakam: büyük sayı (geçen yıl ve pazar payı başlıkta).
    function statHtml(spec) {
        if (!(Number(spec.total) > 0)) return '';
        return `<div class="vv-stat"><strong>${fmtInt(spec.total)}</strong><span>adet</span></div>`;
    }

    function tableHtml(spec, maxRows) {
        const rows = (spec.items || []).slice(0, maxRows || 20);
        if (!rows.length) return '';
        const isTime = spec.group === 'month' || spec.group === 'year';
        const showShare = rows.some(r => r.share != null);
        return `<table class="vv-table">
            <thead><tr>${isTime ? '' : '<th scope="col">#</th>'}<th scope="col">${esc(spec.group_title || '')}</th><th scope="col" class="vv-num">Adet</th>${showShare ? '<th scope="col" class="vv-num">Pay</th>' : ''}</tr></thead>
            <tbody>${rows.map((r, i) => `<tr>${isTime ? '' : `<td class="vv-rank">${i + 1}</td>`}<td>${esc(r.label)}</td><td class="vv-num">${r.value != null ? fmtInt(r.value) : ''}</td>${showShare ? `<td class="vv-num">${r.share != null ? `%${fmtPct(r.share)}` : ''}</td>` : ''}</tr>`).join('')}</tbody>
        </table>`;
    }

    // Gelen tarif doğrulanır; bilinmeyen tür ya da boş veri gösterilmez.
    const cleanItems = list => (Array.isArray(list) ? list : []).slice(0, 100).map(it => ({
        label: String((it && it.label) || '').slice(0, 80),
        value: it && it.value != null && Number.isFinite(Number(it.value)) ? Number(it.value) : null,
        share: it && it.share != null && Number.isFinite(Number(it.share)) ? Number(it.share) : null
    })).filter(it => it.label);
    function normalizeSpec(spec) {
        if (!spec || typeof spec !== 'object' || !KINDS.includes(spec.kind)) return null;
        const items = cleanItems(spec.items);
        const map = spec.map && typeof spec.map === 'object' ? { ranked: !!spec.map.ranked, items: cleanItems(spec.map.items) } : null;
        // Haritanın verisi: ayrı harita bilgisi ya da (eski biçim) sıralamanın kendisi.
        const mapData = map && map.items.length ? map : (spec.kind === 'map' && items.length ? { ranked: !!spec.ranked, items } : null);
        let views = (Array.isArray(spec.views) ? spec.views : [spec.kind]).filter(v => KINDS.includes(v));
        views = [...new Set([spec.kind].concat(views))].filter(v => {
            if (v === 'map') return !!mapData;
            if (v === 'stat') return true;
            return items.length > 0;
        });
        if (!views.length) return null;
        return Object.assign({}, spec, { kind: views[0], views, items, map: mapData });
    }

    // Sekmeler: aynı rakamların grafik, tablo ve harita görünümleri.
    function tabsHtml(spec, active) {
        if (!spec.views || spec.views.length < 2) return '';
        return `<div class="vv-tabs" role="tablist">${spec.views.map(v => `<button type="button" role="tab" class="vv-tab${v === active ? ' is-active' : ''}" data-view="${esc(v)}" aria-selected="${v === active}">${esc(VIEW_LABEL[v] || v)}</button>`).join('')}</div>`;
    }

    // ---- gönderilecek resim (e-posta, WhatsApp) ----
    // Ekrandaki görsel tek bir resme çizilir: başlık, grafik(ler), harita; grafik yoksa tablo ya da büyük rakam.
    // Chart.js ve CSS'e bağlı değildir (canvas'a doğrudan çizilir), böylece her görünüm aynı resimde toplanır.
    const SNAP_W = 1080;
    const SNAP_PAD = 48;
    const SNAP_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
    const LEVEL_FILL = ['#1e293b', '#1e3a8a', '#1d4ed8', '#3b82f6', '#60a5fa', '#93c5fd'];

    // Resimde hangi bölümler olur: grafikler (çubuk/çizgi) ve harita; ikisi de yoksa tablo, o da yoksa büyük rakam.
    function snapshotSections(spec) {
        const views = (spec && spec.views) || [];
        const out = views.filter(v => v === 'bar' || v === 'line' || v === 'map');
        if (!out.length) out.push(views.includes('table') && spec.items && spec.items.length ? 'table' : 'stat');
        return [...new Set(out)];
    }
    // Bölüm yükseklikleri (piksel). Satır sayısı sınırlı: resim telefonda okunur kalsın.
    const SNAP_ROWS = 15;
    function sectionHeight(spec, section) {
        const n = Math.min(SNAP_ROWS, (spec.items || []).length);
        if (section === 'bar') return 40 + n * 52;
        if (section === 'line') return 500;
        if (section === 'map') {
            const m = spec.map || { items: [] };
            const list = Math.min(5, (m.ranked ? m.items : spec.items || []).length);
            return 40 + Math.round((SNAP_W - 2 * SNAP_PAD) * MAP_H / MAP_W) + (list ? 24 + list * 44 : 0);
        }
        if (section === 'table') return 40 + 52 + n * 50;
        return 220;
    }
    function snapshotLayout(spec) {
        const sections = snapshotSections(spec);
        let h = SNAP_PAD + 60 + (spec.subject ? 40 : 0) + (spec.period ? 38 : 0) + 56;
        const blocks = sections.map(sec => { const b = { section: sec, y: h, h: sectionHeight(spec, sec) }; h += b.h; return b; });
        h += 70 + SNAP_PAD;
        return { width: SNAP_W, height: h, sections: blocks };
    }

    function fitText(g, text, max) {
        let t = String(text == null ? '' : text);
        if (g.measureText(t).width <= max) return t;
        while (t.length > 1 && g.measureText(`${t}…`).width > max) t = t.slice(0, -1);
        return `${t}…`;
    }
    function factsText(spec) {
        const f = [];
        if (Number(spec.total) > 0 && spec.kind !== 'stat') f.push(`${fmtInt(spec.total)} adet`);
        if (spec.share != null) f.push(`Pazar payı %${fmtPct(spec.share)}`);
        if (spec.prev && spec.prev.total > 0 && Number(spec.total) > 0) {
            const ch = 100 * (spec.total - spec.prev.total) / spec.prev.total;
            f.push(Math.abs(ch) < 0.05 ? 'Geçen yıla göre değişim yok' : `Geçen yıla göre %${fmtPct(Math.abs(ch))} ${ch > 0 ? 'artış' : 'düşüş'}`);
        }
        return f.join('   ·   ');
    }

    function drawBars(g, spec, x, y, w) {
        const rows = (spec.items || []).slice(0, SNAP_ROWS);
        const max = Math.max(1, ...rows.map(r => Number(r.value) || 0));
        const labelW = 330, valueW = 190;
        const barW = w - labelW - valueW;
        g.textBaseline = 'middle';
        rows.forEach((r, i) => {
            const cy = y + 40 + i * 52 + 22;
            g.font = `${i === 0 ? 700 : 500} 26px ${SNAP_FONT}`;
            g.fillStyle = '#e2e8f0';
            g.textAlign = 'left';
            g.fillText(fitText(g, r.label, labelW - 16), x, cy);
            const bw = Math.max(4, Math.round(barW * (Number(r.value) || 0) / max));
            g.fillStyle = i === 0 ? '#60a5fa' : 'rgba(96, 165, 250, .6)';
            g.fillRect(x + labelW, cy - 16, bw, 32);
            g.fillStyle = '#f8fafc';
            g.font = `600 24px ${SNAP_FONT}`;
            g.fillText(`${fmtInt(r.value)}${r.share != null ? `  (%${fmtPct(r.share)})` : ''}`, x + labelW + bw + 12, cy);
        });
    }
    function drawLine(g, spec, x, y, w, h) {
        const rows = spec.items || [];
        if (!rows.length) return;
        const top = y + 40, bottom = y + h - 60, left = x + 110, right = x + w - 10;
        const max = Math.max(1, ...rows.map(r => Number(r.value) || 0));
        const step = Math.pow(10, Math.floor(Math.log10(max)));
        const yMax = Math.ceil(max / step) * step;
        g.font = `500 20px ${SNAP_FONT}`;
        g.textBaseline = 'middle';
        for (let i = 0; i <= 4; i++) {
            const v = yMax * i / 4;
            const yy = bottom - (bottom - top) * i / 4;
            g.strokeStyle = 'rgba(148, 163, 184, .2)'; g.lineWidth = 1;
            g.beginPath(); g.moveTo(left, yy); g.lineTo(right, yy); g.stroke();
            g.fillStyle = '#94a3b8'; g.textAlign = 'right';
            g.fillText(fmtInt(v), left - 12, yy);
        }
        const px = i => (rows.length === 1 ? (left + right) / 2 : left + (right - left) * i / (rows.length - 1));
        const py = v => bottom - (bottom - top) * (Number(v) || 0) / yMax;
        g.beginPath();
        rows.forEach((r, i) => (i ? g.lineTo(px(i), py(r.value)) : g.moveTo(px(i), py(r.value))));
        g.strokeStyle = '#60a5fa'; g.lineWidth = 4; g.stroke();
        g.fillStyle = '#93c5fd';
        if (rows.length <= 24) rows.forEach((r, i) => { g.beginPath(); g.arc(px(i), py(r.value), 5, 0, Math.PI * 2); g.fill(); });
        const every = Math.max(1, Math.ceil(rows.length / 8));
        g.fillStyle = '#cbd5e1'; g.textAlign = 'center'; g.textBaseline = 'top';
        rows.forEach((r, i) => { if (i % every === 0 || i === rows.length - 1) g.fillText(fitText(g, r.label, 140), px(i), bottom + 14); });
    }
    function drawTableRows(g, spec, rows, x, y, w, title) {
        const isTime = spec.group === 'month' || spec.group === 'year';
        const showShare = rows.some(r => r.share != null);
        g.textBaseline = 'middle';
        g.font = `600 20px ${SNAP_FONT}`;
        g.fillStyle = '#94a3b8';
        g.textAlign = 'left';
        g.fillText(title || spec.group_title || '', x + (isTime ? 0 : 56), y + 20);
        g.textAlign = 'right';
        g.fillText('Adet', x + w - (showShare ? 150 : 0), y + 20);
        if (showShare) g.fillText('Pay', x + w, y + 20);
        rows.forEach((r, i) => {
            const cy = y + 52 + i * 46 + 18;
            g.strokeStyle = 'rgba(148, 163, 184, .14)'; g.lineWidth = 1;
            g.beginPath(); g.moveTo(x, cy - 24); g.lineTo(x + w, cy - 24); g.stroke();
            g.font = `${i === 0 ? 700 : 500} 24px ${SNAP_FONT}`;
            g.textAlign = 'left';
            if (!isTime) { g.fillStyle = '#64748b'; g.fillText(String(i + 1), x, cy); }
            g.fillStyle = i === 0 ? '#ffffff' : '#e2e8f0';
            g.fillText(fitText(g, r.label, w - (showShare ? 420 : 280)), x + (isTime ? 0 : 56), cy);
            g.textAlign = 'right';
            g.fillText(r.value != null ? fmtInt(r.value) : '', x + w - (showShare ? 150 : 0), cy);
            if (showShare) g.fillText(r.share != null ? `%${fmtPct(r.share)}` : '', x + w, cy);
        });
    }
    function drawMapSection(g, spec, projected, x, y, w, win) {
        const m = spec.map || { ranked: false, items: [] };
        const mh = Math.round(w * MAP_H / MAP_W);
        const scale = w / MAP_W;
        const byKey = new Map();
        for (const it of m.items) byKey.set(provinceKey(it.label), it);
        const max = Math.max(1, ...m.items.map(it => Number(it.value) || 0));
        const level = v => (v > 0 ? Math.min(5, 1 + Math.floor(4 * Math.sqrt(v / max))) : 0);
        const P2D = win && win.Path2D;
        if (projected && P2D) {
            g.save();
            g.translate(x, y + 30);
            g.scale(scale, scale);
            for (const p of projected.provinces) {
                const it = byKey.get(p.key);
                const lv = it ? (m.ranked ? level(Number(it.value) || 0) : 5) : 0;
                const path = new P2D(p.d);
                g.fillStyle = LEVEL_FILL[lv];
                g.fill(path);
                g.strokeStyle = lv === 5 ? '#e0f2fe' : '#334155';
                g.lineWidth = (lv === 5 ? 1.2 : 0.6) / Math.max(scale, 0.5);
                g.stroke(path);
            }
            g.restore();
            g.font = `700 22px ${SNAP_FONT}`;
            g.textAlign = 'center'; g.textBaseline = 'middle';
            g.lineWidth = 5; g.strokeStyle = '#0f172a'; g.fillStyle = '#f8fafc';
            for (const it of m.items.slice(0, 3)) {
                const p = projected.provinces.find(q => q.key === provinceKey(it.label));
                if (!p) continue;
                const lx = x + p.cx * scale, ly = y + 30 + p.cy * scale;
                g.strokeText(p.name, lx, ly); g.fillText(p.name, lx, ly);
            }
        }
        const list = (m.ranked ? m.items : spec.items || []).slice(0, 5);
        if (list.length) drawTableRows(g, spec, list, x, y + 40 + mh, w, m.ranked ? 'İllere göre ilk 5' : (spec.group_title || ''));
    }

    // Resmi çizer ve canvas döner. opts: { doc, win, projected (harita için), host (alt satırdaki adres) }
    function renderSnapshot(rawSpec, opts) {
        const o = opts || {};
        const spec = rawSpec && rawSpec.views ? rawSpec : normalizeSpec(rawSpec);
        if (!spec) return null;
        const doc = o.doc || document;
        const win = o.win || (doc.defaultView || window);
        const lay = snapshotLayout(spec);
        const canvas = doc.createElement('canvas');
        canvas.width = lay.width;
        canvas.height = lay.height;
        const g = canvas.getContext('2d');
        if (!g) return null;
        const W = lay.width, x = SNAP_PAD, w = W - 2 * SNAP_PAD;
        const bg = g.createLinearGradient ? g.createLinearGradient(0, 0, 0, lay.height) : null;
        if (bg) { bg.addColorStop(0, '#0f1f3d'); bg.addColorStop(1, '#050914'); g.fillStyle = bg; } else g.fillStyle = '#070d1c';
        g.fillRect(0, 0, W, lay.height);
        let y = SNAP_PAD;
        g.textAlign = 'left'; g.textBaseline = 'top';
        g.fillStyle = '#60a5fa'; g.font = `700 20px ${SNAP_FONT}`;
        g.fillText('TRAKTÖR SEKTÖR ANALİZİ', x, y);
        y += 32;
        g.fillStyle = '#f8fafc'; g.font = `700 40px ${SNAP_FONT}`;
        g.fillText(fitText(g, spec.title || 'Satış', w), x, y);
        y += 54;
        if (spec.subject) { g.fillStyle = '#bfdbfe'; g.font = `600 28px ${SNAP_FONT}`; g.fillText(fitText(g, spec.subject, w), x, y); y += 40; }
        if (spec.period) {
            g.fillStyle = '#94a3b8'; g.font = `500 24px ${SNAP_FONT}`;
            g.fillText(fitText(g, `${spec.period}${spec.group_title && spec.kind !== 'stat' ? ` · ${spec.group_title}` : ''}`, w), x, y);
            y += 38;
        }
        const facts = factsText(spec);
        if (facts) { g.fillStyle = '#dbeafe'; g.font = `600 24px ${SNAP_FONT}`; g.fillText(fitText(g, facts, w), x, y); }
        for (const b of lay.sections) {
            if (b.section === 'bar') drawBars(g, spec, x, b.y, w);
            else if (b.section === 'line') drawLine(g, spec, x, b.y, w, b.h);
            else if (b.section === 'map') drawMapSection(g, spec, o.projected, x, b.y, w, win);
            else if (b.section === 'table') drawTableRows(g, spec, (spec.items || []).slice(0, SNAP_ROWS), x, b.y + 20, w);
            else if (Number(spec.total) > 0) {
                g.textAlign = 'left'; g.textBaseline = 'top';
                g.fillStyle = '#ffffff'; g.font = `800 110px ${SNAP_FONT}`;
                const t = fmtInt(spec.total);
                g.fillText(t, x, b.y + 40);
                g.fillStyle = '#94a3b8'; g.font = `600 30px ${SNAP_FONT}`;
                g.fillText('adet', x + g.measureText(t).width + 24, b.y + 110);
            }
        }
        g.textAlign = 'left'; g.textBaseline = 'alphabetic';
        g.fillStyle = '#64748b'; g.font = `500 20px ${SNAP_FONT}`;
        g.fillText(`Kaynak: ${spec.source || 'TÜİK tescil verisi'}${o.host ? `   ·   ${o.host}` : ''}`, x, lay.height - SNAP_PAD);
        return canvas;
    }
    // Sunucuya gidecek resim: PNG; çok büyükse JPEG. Gövde sınırı (1 MB) aşılmasın.
    const MAX_DATA_URL = 880000;
    function canvasDataUrl(canvas) {
        let url = canvas.toDataURL('image/png');
        if (url.length > MAX_DATA_URL) url = canvas.toDataURL('image/jpeg', 0.86);
        if (url.length > MAX_DATA_URL) url = canvas.toDataURL('image/jpeg', 0.7);
        return url.length > MAX_DATA_URL ? '' : url;
    }

    // ---- kart (tarayıcı) ----
    // host: kartın ekleneceği öğe (görüşme ekranı). opts.fetchGeo: harita verisini getiren işlev (test için).
    function createCard(host, opts) {
        const o = opts || {};
        const doc = host.ownerDocument || document;
        const win = doc.defaultView || window;
        let geoPromise = null;
        let chart = null;
        let gen = 0;
        const el = doc.createElement('section');
        el.className = 'voice-visual';
        el.hidden = true;
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-label', 'Rakamların görünümü');
        el.innerHTML = `<div class="vv-bar">
                <span class="vv-mini-orb" aria-hidden="true"></span>
                <span class="vv-status" aria-live="polite"></span>
                ${o.onShare ? '<button type="button" class="vv-send" aria-expanded="false" aria-label="Görseli gönder"><i class="fas fa-paper-plane" aria-hidden="true"></i><span>Gönder</span></button>' : ''}
                <button type="button" class="vv-close" aria-label="Görseli kapat"><i class="fas fa-xmark" aria-hidden="true"></i><span>Kapat</span></button>
            </div>
            ${o.onShare ? `<div class="vv-share" hidden>
                <p class="vv-share-title">Bu görseli gönder</p>
                <button type="button" class="vv-share-btn" data-share="email-self" disabled><i class="fas fa-envelope" aria-hidden="true"></i><span>E-postama gönder</span><small class="vv-share-me"></small></button>
                <form class="vv-share-form" novalidate>
                    <label class="vv-share-label" for="vvShareTo">Başka bir e-posta adresine</label>
                    <div class="vv-share-row">
                        <input id="vvShareTo" class="vv-share-input" type="email" inputmode="email" autocomplete="email" placeholder="ornek@firma.com" maxlength="254" disabled>
                        <button type="submit" class="vv-share-btn is-small" disabled>Gönder</button>
                    </div>
                </form>
                <a class="vv-share-btn is-wa" data-share="whatsapp" href="#" target="_blank" rel="noopener noreferrer" aria-disabled="true"><i class="fab fa-whatsapp" aria-hidden="true"></i><span>WhatsApp ile gönder</span></a>
                <button type="button" class="vv-share-btn is-ghost" data-share="native" hidden><i class="fas fa-share-nodes" aria-hidden="true"></i><span>Diğer uygulamalarla paylaş</span></button>
                <p class="vv-share-status" role="status" aria-live="polite"></p>
            </div>` : ''}
            <div class="vv-scroll"><div class="vv-body"></div><p class="vv-source">Kaynak: TÜİK tescil verisi</p></div>`;
        host.appendChild(el);
        const body = el.querySelector('.vv-body');
        const status = el.querySelector('.vv-status');
        el.querySelector('.vv-close').addEventListener('click', () => close('user'));

        // ---- gönderme paneli ----
        // Panel açılınca resim çizilir ve paylaşım hazırlanır (o.onShare('prepare')); hazır olunca e-posta düğmeleri
        // açılır, WhatsApp düğmesi gerçek bir bağlantı olur (dokununca doğrudan açılsın, tarayıcı engellemesin).
        const share = el.querySelector('.vv-share');
        const sendBtn = el.querySelector('.vv-send');
        let shareState = null; // { token, url, waUrl, me, mailReady, file }
        let shareGen = 0;
        function shareStatus(text, tone) {
            if (!share) return;
            const p = share.querySelector('.vv-share-status');
            p.textContent = text || '';
            p.dataset.tone = tone || '';
        }
        function applyShareState() {
            if (!share) return;
            const st = shareState;
            const mailOk = !!(st && st.mailReady);
            const selfBtn = share.querySelector('[data-share="email-self"]');
            selfBtn.disabled = !mailOk;
            share.querySelector('.vv-share-me').textContent = st && st.me ? st.me : '';
            share.querySelector('.vv-share-input').disabled = !mailOk;
            share.querySelector('.vv-share-form [type="submit"]').disabled = !mailOk;
            const wa = share.querySelector('[data-share="whatsapp"]');
            if (st && st.waUrl) { wa.href = st.waUrl; wa.removeAttribute('aria-disabled'); } else { wa.href = '#'; wa.setAttribute('aria-disabled', 'true'); }
            const nav = win.navigator;
            const native = share.querySelector('[data-share="native"]');
            native.hidden = !(st && st.file && nav && nav.canShare && nav.share && (() => { try { return nav.canShare({ files: [st.file] }); } catch (_) { return false; } })());
            if (st && !mailOk && !st.error) shareStatus('E-posta gönderimi henüz açık değil. WhatsApp ile gönderebilirsiniz.', 'warn');
        }
        // Paylaşımı hazırlar (bir görsel için bir kez). Döner: Promise<shareState|null>.
        let preparing = null;
        function prepareShare() {
            if (!share || !current) return Promise.resolve(null);
            if (shareState && shareState.forGen === shareGen) return Promise.resolve(shareState);
            if (preparing && preparing.forGen === shareGen) return preparing.promise;
            const my = shareGen;
            shareStatus('Hazırlanıyor…');
            const promise = snapshot().then(snap => o.onShare('prepare', { image: snap.dataUrl, blob: snap.blob }))
                .then(st => {
                    if (my !== shareGen) return null;
                    shareState = Object.assign({ forGen: my }, st || {});
                    if (shareState.error) shareStatus(shareState.error, 'error');
                    else shareStatus('');
                    applyShareState();
                    return shareState;
                })
                .catch(err => {
                    if (my === shareGen) shareStatus((err && err.message) || 'Gönderim hazırlanamadı.', 'error');
                    return null;
                })
                .finally(() => { if (preparing && preparing.forGen === my) preparing = null; });
            preparing = { forGen: my, promise };
            return promise;
        }
        function openShare(focus) {
            if (!share || el.hidden) return Promise.resolve(null);
            share.hidden = false;
            el.classList.add('is-sharing');
            if (sendBtn) sendBtn.setAttribute('aria-expanded', 'true');
            share.querySelectorAll('.is-pulse').forEach(n => n.classList.remove('is-pulse'));
            const p = prepareShare();
            p.then(() => {
                if (focus === 'email') { const i = share.querySelector('.vv-share-input'); if (i && !i.disabled) i.focus(); }
                if (focus === 'whatsapp') share.querySelector('[data-share="whatsapp"]').classList.add('is-pulse');
            });
            return p;
        }
        function closeShare() {
            if (!share) return;
            share.hidden = true;
            el.classList.remove('is-sharing');
            if (sendBtn) sendBtn.setAttribute('aria-expanded', 'false');
        }
        function resetShare() {
            shareGen++;
            shareState = null;
            if (!share) return;
            closeShare();
            shareStatus('');
            share.querySelector('.vv-share-input').value = '';
            applyShareState();
        }
        // E-posta: to boşsa kullanıcının kendi adresi. Döner: Promise<{ ok, text }>
        function sendEmail(to) {
            return prepareShare().then(st => {
                if (!st || st.error) return { ok: false, text: (st && st.error) || 'Gönderim hazırlanamadı.' };
                shareStatus('Gönderiliyor…');
                return o.onShare('email', { token: st.token, to: to || '' }).then(r => {
                    const res = r || { ok: false, text: 'E-posta gönderilemedi.' };
                    shareStatus(res.text, res.ok ? 'ok' : 'error');
                    return res;
                });
            });
        }
        if (share) {
            sendBtn.addEventListener('click', () => (share.hidden ? openShare() : closeShare()));
            share.querySelector('[data-share="email-self"]').addEventListener('click', () => sendEmail(''));
            share.querySelector('.vv-share-form').addEventListener('submit', e => {
                e.preventDefault();
                const input = share.querySelector('.vv-share-input');
                const to = String(input.value || '').trim();
                if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) { shareStatus('E-posta adresini kontrol edin.', 'error'); input.focus(); return; }
                sendEmail(to);
            });
            share.querySelector('[data-share="whatsapp"]').addEventListener('click', e => {
                if (!shareState || !shareState.waUrl) { e.preventDefault(); prepareShare(); return; }
                shareStatus('WhatsApp açılıyor. Kişiyi seçip gönderin.', 'ok');
                if (o.onShare) o.onShare('whatsapp', { token: shareState.token });
            });
            share.querySelector('[data-share="native"]').addEventListener('click', () => {
                const nav = win.navigator;
                if (!shareState || !shareState.file || !nav.share) return;
                nav.share({ files: [shareState.file], title: shareState.title || '', text: shareState.url || '' })
                    .catch(() => { /* kullanıcı vazgeçti */ });
            });
        }

        // Aşağı kaydırınca kapanır (telefon). İçerik kaydırması (tablo) bozulmasın diye yalnız üst çubuktan ve başlıktan.
        let startY = null, dy = 0;
        const onStart = e => {
            const t = e.touches ? e.touches[0] : e;
            if (!e.target.closest('.vv-bar, .vv-head') || e.target.closest('.vv-close')) return;
            startY = t.clientY; dy = 0; el.classList.add('is-dragging');
        };
        const onMove = e => {
            if (startY == null) return;
            const t = e.touches ? e.touches[0] : e;
            dy = Math.max(0, t.clientY - startY);
            el.style.transform = `translateY(${dy}px)`;
        };
        const onEnd = () => {
            if (startY == null) return;
            startY = null;
            el.classList.remove('is-dragging');
            el.style.transform = '';
            if (dy > 90) close('user');
        };
        el.addEventListener('touchstart', onStart, { passive: true });
        el.addEventListener('touchmove', onMove, { passive: true });
        el.addEventListener('touchend', onEnd);
        el.addEventListener('touchcancel', onEnd);
        const onKey = e => {
            if (e.key !== 'Escape' || el.hidden) return;
            const sh = el.querySelector('.vv-share');
            if (sh && !sh.hidden) { sh.hidden = true; el.classList.remove('is-sharing'); return; }
            close('user');
        };
        doc.addEventListener('keydown', onKey);

        function loadGeo() {
            if (!geoPromise) {
                const fetcher = o.fetchGeo || (() => win.fetch(GEO_URL).then(r => { if (!r.ok) throw new Error('geo'); return r.json(); }));
                geoPromise = Promise.resolve().then(fetcher).then(projectProvincesCached).catch(err => { geoPromise = null; throw err; });
            }
            return geoPromise;
        }
        let projected = null;
        function projectProvincesCached(geo) { projected = projected || projectProvinces(geo, MAP_W, MAP_H); return projected; }

        function destroyChart() { if (chart) { try { chart.destroy(); } catch (_) { /* yok say */ } chart = null; } }

        function drawChart(spec) {
            const Chart = win.Chart;
            if (!Chart || !win.HTMLCanvasElement) return false;
            const isLine = spec.kind === 'line';
            const rows = spec.items;
            const box = doc.createElement('div');
            box.className = `vv-chart ${isLine ? 'is-line' : 'is-bar'}`;
            if (!isLine) box.style.height = `${Math.min(Math.round((win.innerHeight || 800) * 0.68), 48 + rows.length * 42)}px`;
            const canvas = doc.createElement('canvas');
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', rows.map(r => `${r.label}: ${fmtInt(r.value)}`).join(', '));
            box.appendChild(canvas);
            content.appendChild(box);
            const text = '#e2e8f0';
            const grid = 'rgba(148, 163, 184, .16)';
            const plugins = win.ChartDataLabels && !isLine ? [win.ChartDataLabels] : [];
            chart = new Chart(canvas, {
                type: isLine ? 'line' : 'bar',
                data: {
                    labels: rows.map(r => r.label),
                    datasets: [{
                        data: rows.map(r => r.value),
                        backgroundColor: isLine ? 'rgba(96, 165, 250, .18)' : rows.map((_, i) => (i === 0 ? '#60a5fa' : 'rgba(96, 165, 250, .55)')),
                        borderColor: '#60a5fa',
                        borderWidth: isLine ? 2.5 : 0,
                        borderRadius: isLine ? 0 : 6,
                        fill: isLine,
                        tension: 0.3,
                        pointRadius: isLine ? (rows.length > 18 ? 0 : 3) : 0,
                        pointHitRadius: 12
                    }]
                },
                plugins,
                options: {
                    indexAxis: isLine ? 'x' : 'y',
                    responsive: true,
                    maintainAspectRatio: false,
                    animation: { duration: win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 500 },
                    layout: { padding: { right: isLine ? 8 : 70 } },
                    plugins: {
                        legend: { display: false },
                        tooltip: { callbacks: { label: c => `${fmtInt(c.parsed[isLine ? 'y' : 'x'])} adet${rows[c.dataIndex] && rows[c.dataIndex].share != null ? ` (%${fmtPct(rows[c.dataIndex].share)})` : ''}` } },
                        datalabels: isLine ? { display: false } : {
                            anchor: 'end', align: 'end', clamp: true, color: text, font: { size: 14, weight: '600' },
                            formatter: v => fmtInt(v)
                        }
                    },
                    scales: isLine ? {
                        x: { ticks: { color: text, font: { size: 13 }, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 }, grid: { display: false } },
                        y: { beginAtZero: true, ticks: { color: text, font: { size: 13 }, maxTicksLimit: 6, callback: v => fmtInt(v) }, grid: { color: grid } }
                    } : {
                        x: { beginAtZero: true, display: false },
                        y: { ticks: { color: text, font: { size: 14 }, callback(v) { const l = this.getLabelForValue(v); return l.length > 26 ? `${l.slice(0, 25)}…` : l; } }, grid: { display: false } }
                    }
                }
            });
            return true;
        }

        // Harita: il kırılımında iller koyuluğa göre; il süzgecinde seçilen il vurgulanır ve altında sıralamanın ilk 5'i.
        function drawMap(spec, my) {
            const m = spec.map || { ranked: false, items: [] };
            const box = doc.createElement('div');
            box.className = 'vv-map-box is-loading';
            content.appendChild(box);
            const listSrc = m.ranked ? Object.assign({}, spec, { group_title: 'İllere göre', items: m.items.slice(0, 5) })
                : (spec.items.length ? Object.assign({}, spec, { items: spec.items.slice(0, 5) }) : null);
            const list = listSrc ? tableHtml(listSrc, 5) : '';
            loadGeo().then(p => {
                if (my !== gen) return;
                box.classList.remove('is-loading');
                box.innerHTML = mapSvg(p, { ranked: m.ranked, items: m.items, title: spec.title });
                if (list) box.insertAdjacentHTML('afterend', list);
            }).catch(() => {
                if (my !== gen) return;
                box.remove();
                content.insertAdjacentHTML('beforeend', tableHtml(m.ranked ? Object.assign({}, spec, { items: m.items }) : spec, 10));
            });
        }

        // Ekrandaki tarifi resme çizer. Harita varsa önce il sınırları yüklenir. Döner: Promise<{ dataUrl, blob }>
        function snapshot() {
            const spec = current;
            if (!spec) return Promise.reject(new Error('Ekranda görsel yok.'));
            const needMap = snapshotSections(spec).includes('map');
            return (needMap ? loadGeo().catch(() => null) : Promise.resolve(null)).then(p => {
                const canvas = renderSnapshot(spec, { doc, win, projected: p, host: win.location && win.location.host });
                if (!canvas) throw new Error('Resim çizilemedi.');
                const dataUrl = canvasDataUrl(canvas);
                return new Promise(resolve => {
                    if (!canvas.toBlob) return resolve({ dataUrl, blob: null });
                    canvas.toBlob(b => resolve({ dataUrl, blob: b }), 'image/png');
                });
            });
        }

        let current = null; // gösterilen tarif
        let view = null;    // açık görünüm
        let content = body;

        // Görünümü çizer (başlık aynı kalır, sekme ve içerik değişir).
        function render(v) {
            const spec = current;
            if (!spec) return;
            const my = ++gen;
            view = spec.views.includes(v) ? v : spec.views[0];
            destroyChart();
            const vs = Object.assign({}, spec, { kind: view });
            body.innerHTML = headerHtml(vs) + tabsHtml(spec, view) + '<div class="vv-view"></div>';
            content = body.querySelector('.vv-view');
            if (view === 'bar' || view === 'line') {
                if (!drawChart(vs)) content.insertAdjacentHTML('beforeend', tableHtml(spec, 20));
            } else if (view === 'map') {
                drawMap(spec, my);
            } else if (view === 'table') {
                content.insertAdjacentHTML('beforeend', tableHtml(spec, 30));
            } else if (view === 'stat') {
                content.insertAdjacentHTML('beforeend', statHtml(spec));
            }
            el.dataset.kind = view;
            el.querySelector('.vv-scroll').scrollTop = 0;
            return my;
        }
        body.addEventListener('click', e => {
            const b = e.target.closest('.vv-tab');
            if (b && b.dataset.view !== view) render(b.dataset.view);
        });
        // Sola/sağa kaydırınca sonraki/önceki görünüm (dikey kaydırma içeriği kaydırır).
        let sx = null, sy = null;
        const scroller = el.querySelector('.vv-scroll');
        scroller.addEventListener('touchstart', e => { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; }, { passive: true });
        scroller.addEventListener('touchend', e => {
            if (sx == null || !current || current.views.length < 2) { sx = null; return; }
            const t = e.changedTouches[0];
            const dx = t.clientX - sx, dy2 = t.clientY - sy;
            sx = null;
            if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy2) * 1.5) return;
            const i = current.views.indexOf(view);
            const next = current.views[(i + (dx < 0 ? 1 : -1) + current.views.length) % current.views.length];
            render(next);
        });

        function show(rawSpec) {
            const spec = normalizeSpec(rawSpec);
            if (!spec) return false;
            current = spec;
            resetShare();
            // Önce görünür olur, sonra çizilir: gizli kutuda grafik sıfır boyutlu kalmasın.
            const wasHidden = el.hidden;
            el.hidden = false;
            const my = render(spec.views[0]);
            if (wasHidden || !el.classList.contains('is-open')) {
                // bir sonraki karede açılır: kayarak gelsin
                (win.requestAnimationFrame || (f => setTimeout(f, 16)))(() => { if (my === gen) el.classList.add('is-open'); });
            }
            if (o.onChange) o.onChange(true, 'show');
            return true;
        }

        // by: 'user' (düğme, kaydırma, Esc), 'assistant' (hide_visual) ya da 'system' (görüşme bitti).
        function close(by) {
            if (el.hidden) return false;
            gen++;
            resetShare();
            el.classList.remove('is-open');
            const done = () => { if (!el.classList.contains('is-open')) { el.hidden = true; destroyChart(); body.innerHTML = ''; current = null; } };
            setTimeout(done, 260);
            if (o.onChange) o.onChange(false, by || 'system');
            return true;
        }

        // Görüşmenin durumu üst çubukta: küçük küre (data-phase) ve kısa yazı.
        function setStatus(phase, text) {
            el.dataset.phase = phase || '';
            status.textContent = text || '';
        }

        function destroy() {
            gen++;
            destroyChart();
            doc.removeEventListener('keydown', onKey);
            el.remove();
        }

        return { show, close, destroy, setStatus, openShare, closeShare, sendEmail, snapshot, showView: v => (current ? (render(v), view) : null), get view() { return view; }, get open() { return !el.hidden; }, element: el };
    }

    return { provinceKey, projectProvinces, mapSvg, headerHtml, statHtml, tableHtml, tabsHtml, normalizeSpec, createCard,
        snapshotSections, snapshotLayout, renderSnapshot, canvasDataUrl, GEO_URL, MAP_W, MAP_H };
});
