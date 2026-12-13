'use strict';
// ============================================
// SESLİ SOHBETTEKİ GÖRSELİ GÖNDERME (e-posta, WhatsApp) — saf yardımcılar
// ============================================
// Sesli görüşmede açılan tablo/grafik/harita tarifini sunucu üretir (sales-query salesVisual). Müşteri "bunu bana
// gönder" deyince tarayıcı görseli resme çizer ve tarifle birlikte geri yollar; sunucu bir paylaşım kaydı açar,
// e-postayı gönderir ya da WhatsApp'ta paylaşılacak bağlantıyı verir.
//
// Güvenlik:
// - Tarif sunucunun kendi ürettiği veridir: gönderirken HMAC imzası eklenir, geri gelince doğrulanır. Böylece
//   herkese açık paylaşım sayfasında başkasının yazdığı serbest metin yer almaz.
// - Resim yalnız PNG/JPEG, boyut ve en-boy sınırlı. Sayfa ve e-posta tüm metni kaçışlar.
// - Paylaşım bağlantısı tahmin edilemeyen jetonla açılır, süresi dolunca kapanır.
const crypto = require('crypto');

const SHARE_DAYS = 30;
const MAX_IMAGE_BYTES = 660 * 1024;
const MAX_IMAGE_W = 2400;
const MAX_IMAGE_H = 4800;
const MAX_ROWS_EMAIL = 30;
const SPEC_KINDS = ['bar', 'line', 'table', 'map', 'stat'];

// ---- imza ----
function signingKey(secret) {
    return crypto.createHmac('sha256', String(secret || '')).update('visual-share-v1').digest();
}
function signatureOf(secret, uid, json) {
    return crypto.createHmac('sha256', signingKey(secret)).update(`${uid}.${json}`).digest('base64url');
}
// Sunucunun ürettiği görsel tarifine kullanıcıya bağlı imza ekler. Tarif yoksa olduğu gibi döner.
function signVisual(visual, uid, secret) {
    if (!visual || typeof visual !== 'object' || uid == null) return visual || null;
    const { sig: _drop, ...rest } = visual;
    return Object.assign({}, rest, { sig: signatureOf(secret, uid, JSON.stringify(rest)) });
}
// Geri gelen tarif bu kullanıcıya sunucunun verdiği tarif mi? Doğruysa imzasız tarifi, değilse null döner.
function verifyVisual(spec, uid, secret) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec) || typeof spec.sig !== 'string' || uid == null) return null;
    const { sig, ...rest } = spec;
    const expected = signatureOf(secret, uid, JSON.stringify(rest));
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    if (!SPEC_KINDS.includes(rest.kind)) return null;
    return rest;
}

// ---- resim ----
// "data:image/png;base64,..." ya da "data:image/jpeg;base64,...". Geçersizse { error }.
function parseImageDataUrl(dataUrl) {
    if (dataUrl == null || dataUrl === '') return { image: null };
    if (typeof dataUrl !== 'string') return { error: 'Resim biçimi geçersiz' };
    const m = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!m) return { error: 'Resim biçimi geçersiz' };
    const buf = Buffer.from(m[2], 'base64');
    if (!buf.length) return { error: 'Resim boş' };
    if (buf.length > MAX_IMAGE_BYTES) return { error: 'Resim çok büyük' };
    if (m[1] === 'image/png') {
        const sigOk = buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a && buf.toString('ascii', 12, 16) === 'IHDR';
        if (!sigOk) return { error: 'Resim biçimi geçersiz' };
        const w = buf.readUInt32BE(16);
        const h = buf.readUInt32BE(20);
        if (!w || !h || w > MAX_IMAGE_W || h > MAX_IMAGE_H) return { error: 'Resim boyutu geçersiz' };
    } else if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) {
        return { error: 'Resim biçimi geçersiz' };
    }
    return { image: buf, mime: m[1] };
}

function newToken() {
    return crypto.randomBytes(18).toString('base64url');
}

// ---- e-posta adresi ----
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
function cleanEmail(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    if (!s || s.length > 254 || /[\r\n,;<>\s]/.test(s) || !EMAIL_RE.test(s)) return null;
    return s;
}
// "yuksel@gmail.com" -> "yu***@gmail.com" (ekranda ve asistanın söylediği cevapta).
function maskEmail(email) {
    const s = String(email || '');
    const at = s.indexOf('@');
    if (at < 1) return '';
    const local = s.slice(0, at);
    return `${local.slice(0, Math.min(2, local.length))}***${s.slice(at)}`;
}

// ---- biçimlendirme ----
const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtInt = n => (Number.isFinite(Number(n)) ? Math.round(Number(n)).toLocaleString('tr-TR') : '');
const fmtPct = n => (Number.isFinite(Number(n)) ? Number(n).toLocaleString('tr-TR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '');
const fmtDate = d => new Date(d).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Istanbul' });

function rowsOf(spec) {
    const items = Array.isArray(spec.items) ? spec.items : [];
    if (items.length) return items;
    const m = spec.map && Array.isArray(spec.map.items) ? spec.map.items : [];
    return m.filter(it => it && it.value != null);
}

// Başlıktaki kısa bilgiler: toplam, pazar payı, geçen yıla göre.
function factsOf(spec) {
    const out = [];
    if (Number(spec.total) > 0) out.push(`Toplam ${fmtInt(spec.total)} adet`);
    if (spec.share != null) out.push(`Pazar payı %${fmtPct(spec.share)}`);
    if (spec.prev && Number(spec.prev.total) > 0 && Number(spec.total) > 0) {
        const ch = 100 * (spec.total - spec.prev.total) / spec.prev.total;
        out.push(Math.abs(ch) < 0.05 ? 'Geçen yıla göre değişim yok' : `Geçen yıla göre %${fmtPct(Math.abs(ch))} ${ch > 0 ? 'artış' : 'düşüş'}`);
    }
    return out;
}

function shareTitle(spec) {
    return String(spec.title || 'Satış').slice(0, 120);
}

// WhatsApp'ta paylaşım: numara yok, WhatsApp kişiyi kullanıcıya seçtirir.
function whatsappText(spec, url) {
    const head = [shareTitle(spec), spec.subject, spec.period].filter(Boolean).join(' · ');
    return `${head}\n${url}`;
}
function whatsappUrl(spec, url) {
    return `https://wa.me/?text=${encodeURIComponent(whatsappText(spec, url))}`;
}

function tableRowsHtml(spec, max, styles) {
    const rows = rowsOf(spec).slice(0, max);
    if (!rows.length) return '';
    const isTime = spec.group === 'month' || spec.group === 'year';
    const showShare = rows.some(r => r && r.share != null);
    const s = styles || {};
    const th = (t, num) => `<th style="${s.th || ''}${num ? 'text-align:right;' : 'text-align:left;'}">${esc(t)}</th>`;
    const td = (t, num) => `<td style="${s.td || ''}${num ? 'text-align:right;white-space:nowrap;' : ''}">${t}</td>`;
    const head = `<tr>${isTime ? '' : th('#')}${th(spec.group_title || '')}${th('Adet', true)}${showShare ? th('Pay', true) : ''}</tr>`;
    const body = rows.map((r, i) => `<tr>${isTime ? '' : td(String(i + 1))}${td(esc(r.label))}${td(r.value != null ? fmtInt(r.value) : '', true)}${showShare ? td(r.share != null ? `%${fmtPct(r.share)}` : '', true) : ''}</tr>`).join('');
    return `<table role="presentation" cellpadding="0" cellspacing="0" style="${s.table || ''}"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function textTable(spec, max) {
    const rows = rowsOf(spec).slice(0, max);
    const isTime = spec.group === 'month' || spec.group === 'year';
    return rows.map((r, i) => `${isTime ? '' : `${i + 1}. `}${r.label}: ${r.value != null ? `${fmtInt(r.value)} adet` : ''}${r.share != null ? ` (%${fmtPct(r.share)})` : ''}`).join('\n');
}

// E-posta: düz metin + HTML (satır içi stiller; resim bağlantıyla ve ek olarak).
// opts: { url, imageUrl, expiresAt, sender: { name, email } | null (kendine gönderim), hasImage }
function emailContent(spec, opts) {
    const o = opts || {};
    const title = shareTitle(spec);
    const subject = `Traktör Sektör Analizi: ${title}${spec.period ? ` (${spec.period})` : ''}`.slice(0, 180);
    const facts = factsOf(spec);
    const who = o.sender ? `${o.sender.name || o.sender.email}${o.sender.name && o.sender.email ? ` (${o.sender.email})` : ''}` : '';
    const intro = o.sender
        ? `${who} bu görseli Traktör Sektör Analizi uygulamasından sizinle paylaştı.`
        : 'Sesli asistanla konuşurken istediğiniz görsel ektedir.';
    const expires = o.expiresAt ? fmtDate(o.expiresAt) : '';
    const text = [
        intro, '',
        title, spec.subject || '', spec.period || '',
        facts.join(' · '), '',
        textTable(spec, MAX_ROWS_EMAIL), '',
        o.url ? `Çevrimiçi görüntüle: ${o.url}${expires ? ` (${expires} tarihine kadar açık)` : ''}` : '',
        `Kaynak: ${spec.source || 'TÜİK tescil verisi'}`
    ].filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n').trim();

    const tableStyles = {
        table: 'width:100%;border-collapse:collapse;font-size:15px;color:#0f172a;',
        th: 'padding:8px 10px;border-bottom:2px solid #cbd5e1;font-size:13px;color:#475569;font-weight:600;',
        td: 'padding:8px 10px;border-bottom:1px solid #e2e8f0;'
    };
    const statHtml = spec.kind === 'stat' && Number(spec.total) > 0
        ? `<p style="margin:16px 0;font-size:44px;font-weight:800;color:#0f172a;">${fmtInt(spec.total)} <span style="font-size:18px;font-weight:600;color:#475569;">adet</span></p>` : '';
    const image = o.imageUrl && o.hasImage
        ? `<p style="margin:18px 0;"><img src="${esc(o.imageUrl)}" alt="${esc(title)}" width="600" style="display:block;width:100%;max-width:600px;height:auto;border-radius:10px;border:0;"></p>`
        : '';
    const link = o.url
        ? `<p style="margin:20px 0;"><a href="${esc(o.url)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#1d4ed8;color:#ffffff;text-decoration:none;font-weight:600;">Çevrimiçi görüntüle</a>${expires ? `<br><span style="font-size:12px;color:#64748b;">Bağlantı ${esc(expires)} tarihine kadar açık.</span>` : ''}</p>`
        : '';
    const html = `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
<div style="max-width:640px;margin:0 auto;padding:24px 16px;">
<div style="background:#ffffff;border-radius:12px;padding:24px;">
<p style="margin:0 0 4px;font-size:13px;font-weight:700;color:#1d4ed8;letter-spacing:.3px;">TRAKTÖR SEKTÖR ANALİZİ</p>
<p style="margin:0 0 18px;font-size:14px;color:#475569;">${esc(intro)}</p>
<h1 style="margin:0;font-size:22px;line-height:1.3;color:#0f172a;">${esc(title)}</h1>
${spec.subject ? `<p style="margin:4px 0 0;font-size:15px;font-weight:600;color:#1e40af;">${esc(spec.subject)}</p>` : ''}
${spec.period ? `<p style="margin:4px 0 0;font-size:14px;color:#64748b;">${esc(spec.period)}${spec.group_title && spec.kind !== 'stat' ? ` · ${esc(spec.group_title)}` : ''}</p>` : ''}
${facts.length ? `<p style="margin:12px 0 0;font-size:14px;color:#0f172a;">${facts.map(esc).join(' &middot; ')}</p>` : ''}
${statHtml}${image}
${spec.kind === 'stat' ? '' : `<div style="margin-top:16px;">${tableRowsHtml(spec, MAX_ROWS_EMAIL, tableStyles)}</div>`}
${link}
<p style="margin:16px 0 0;font-size:12px;color:#94a3b8;">Kaynak: ${esc(spec.source || 'TÜİK tescil verisi')}</p>
</div></div></body></html>`;
    return { subject, text, html };
}

// Herkese açık paylaşım sayfası (/paylasim/:token). Betik yok; resim ve tablo.
// opts: { imagePath, imageAbs, pageAbs, expiresAt, hasImage }
function sharePageHtml(spec, opts) {
    const o = opts || {};
    const title = shareTitle(spec);
    const facts = factsOf(spec);
    const expires = o.expiresAt ? fmtDate(o.expiresAt) : '';
    const desc = [spec.subject, spec.period, facts[0]].filter(Boolean).join(' · ');
    const tableStyles = {
        table: 'width:100%;border-collapse:collapse;font-size:16px;',
        th: 'padding:8px 10px;border-bottom:1px solid rgba(148,163,184,.3);font-size:13px;color:#94a3b8;font-weight:600;',
        td: 'padding:10px;border-bottom:1px solid rgba(148,163,184,.14);'
    };
    return `<!DOCTYPE html>
<html lang="tr"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)} · Traktör Sektör Analizi</title>
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:site_name" content="Traktör Sektör Analizi">
${o.hasImage && o.imageAbs ? `<meta property="og:image" content="${esc(o.imageAbs)}">` : ''}
${o.pageAbs ? `<meta property="og:url" content="${esc(o.pageAbs)}">` : ''}
<style>
body{margin:0;background:#070d1c;color:#e2e8f0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;}
main{max-width:920px;margin:0 auto;padding:24px 16px 40px;}
.brand{margin:0 0 18px;font-size:13px;font-weight:700;letter-spacing:.4px;color:#60a5fa;}
h1{margin:0;font-size:26px;line-height:1.25;color:#f8fafc;}
.sub{margin:4px 0 0;font-size:16px;font-weight:600;color:#bfdbfe;}
.per{margin:4px 0 0;font-size:15px;color:#94a3b8;}
.facts{margin:12px 0 0;font-size:15px;color:#dbeafe;}
img{display:block;width:100%;height:auto;margin:20px 0;border-radius:12px;}
.stat{margin:24px 0;font-size:64px;font-weight:800;color:#fff;}
.stat span{font-size:20px;color:#94a3b8;font-weight:600;}
.foot{margin-top:24px;font-size:12px;color:#64748b;}
</style>
</head><body><main>
<p class="brand">TRAKTÖR SEKTÖR ANALİZİ</p>
<h1>${esc(title)}</h1>
${spec.subject ? `<p class="sub">${esc(spec.subject)}</p>` : ''}
${spec.period ? `<p class="per">${esc(spec.period)}${spec.group_title && spec.kind !== 'stat' ? ` · ${esc(spec.group_title)}` : ''}</p>` : ''}
${facts.length ? `<p class="facts">${facts.map(esc).join(' · ')}</p>` : ''}
${o.hasImage && o.imagePath ? `<img src="${esc(o.imagePath)}" alt="${esc(title)}">` : ''}
${spec.kind === 'stat' && Number(spec.total) > 0 ? `<p class="stat">${fmtInt(spec.total)} <span>adet</span></p>` : tableRowsHtml(spec, 100, tableStyles)}
<p class="foot">Kaynak: ${esc(spec.source || 'TÜİK tescil verisi')}${expires ? ` · Bu sayfa ${esc(expires)} tarihine kadar açık.` : ''}</p>
</main></body></html>`;
}

function goneHtml() {
    return `<!DOCTYPE html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>Paylaşım bulunamadı · Traktör Sektör Analizi</title></head>
<body style="margin:0;background:#070d1c;color:#e2e8f0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;"><main style="max-width:640px;margin:0 auto;padding:48px 16px;">
<p style="font-size:13px;font-weight:700;color:#60a5fa;">TRAKTÖR SEKTÖR ANALİZİ</p><h1 style="font-size:24px;">Bu paylaşım bulunamadı</h1>
<p style="color:#94a3b8;">Bağlantının süresi dolmuş ya da bağlantı hatalı olabilir. Görseli paylaşan kişiden yeniden göndermesini isteyebilirsiniz.</p></main></body></html>`;
}

module.exports = {
    SHARE_DAYS, MAX_IMAGE_BYTES, signVisual, verifyVisual, parseImageDataUrl, newToken, cleanEmail, maskEmail,
    emailContent, sharePageHtml, goneHtml, whatsappUrl, whatsappText, shareTitle, factsOf
};
