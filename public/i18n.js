/* Dil desteği (Türkçe / English / 中文).
 *
 * Uygulama metinleri kaynak kodda Türkçe yazılı kalır. Türkçe dışında bir dil seçildiğinde bu betik
 * /i18n/<dil>.js sözlüğünü yükler ve sayfadaki metin düğümlerini, title/placeholder/aria-label/alt
 * niteliklerini, Chart.js etiketlerini ve alert/confirm iletilerini sözlükten çevirir. Dinamik olarak
 * eklenen içerik MutationObserver ile yakalanır. Türkçe seçiliyken hiçbir şeye dokunulmaz.
 *
 * Seçim localStorage'da ('app_lang') saklanır; ?lang=en|zh|tr bağlantı parametresi seçimi değiştirir.
 * Dil seçici, sayfadaki [data-i18n-switcher] öğesine yerleşir; yoksa sağ altta sabit durur.
 * Çevrilmemesi gereken alanlar [data-i18n-skip] ile işaretlenebilir.
 */
(function () {
    'use strict';

    var STORAGE_KEY = 'app_lang';
    var LANGS = {
        tr: { label: 'Türkçe', short: 'TR', locale: 'tr-TR', html: 'tr' },
        en: { label: 'English', short: 'EN', locale: 'en-US', html: 'en' },
        zh: { label: '中文', short: '中文', locale: 'zh-CN', html: 'zh-CN' }
    };
    var DICT_VERSION = '2';

    function readStored() {
        try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
    }
    function writeStored(v) {
        try { localStorage.setItem(STORAGE_KEY, v); } catch (e) { /* özel mod */ }
    }

    var lang = 'tr';
    try {
        var q = new URLSearchParams(location.search).get('lang');
        if (q && LANGS[q]) { lang = q; writeStored(q); }
        else if (LANGS[readStored()]) lang = readStored();
    } catch (e) { /* eski tarayıcı */ }

    var root = document.documentElement;
    root.setAttribute('lang', LANGS[lang].html);
    root.setAttribute('data-lang', lang);

    var dict = null;          // tam eşleşme sözlüğü
    var templates = [];       // {0} yer tutuculu kalıplar
    var cache = new Map();
    var ready = lang === 'tr';

    // ---------------- Çeviri çekirdeği ----------------
    var HAS_LETTER = /[A-Za-zÀ-ÖØ-öø-ɏ]/;
    var PCT_RE = /(^|[\s(\[+\-−±:])%\s?(\d[\d.,]*)/g;

    function fixPercent(s) {
        return s.indexOf('%') === -1 ? s : s.replace(PCT_RE, '$1$2%');
    }

    function lookup(core, depth) {
        if (!dict) return null;
        if (Object.prototype.hasOwnProperty.call(dict, core)) return dict[core];
        var norm = core.replace(/\s+/g, ' ');
        if (norm !== core && Object.prototype.hasOwnProperty.call(dict, norm)) return dict[norm];
        if (depth > 1) return null;
        // Sondaki noktalama: "Yıl:" -> "Year:"
        var p = norm.match(/^([\s\S]*?)(\s*(?:[:：.…!?]+|\.\.\.))$/);
        if (p && p[1] && Object.prototype.hasOwnProperty.call(dict, p[1])) return dict[p[1]] + p[2];
        // Kalıplar
        for (var i = 0; i < templates.length; i++) {
            var t = templates[i];
            if (t.hint && norm.indexOf(t.hint) === -1) continue;
            var m = t.re.exec(norm);
            if (!m) continue;
            return t.out.replace(/\{(\d)\}/g, function (_, n) {
                var v = m[t.order[+n] + 1];
                if (v === undefined) return '';
                var tv = translateCore(v.trim(), depth + 1);
                return tv == null ? v : tv;
            });
        }
        // Sayı ile başlayan/biten metin: "1.234 adet" -> "1.234 units"
        var num = norm.match(/^([+\-−]?[\d][\d.,]*%?\s+)(\D[\s\S]*)$/) || norm.match(/^([\s\S]*\D)(\s+[+\-−]?%?\d[\d.,]*%?)$/);
        if (num) {
            var numFirst = /^[+\-−]?\d/.test(num[1]);
            var word = translateCore((numFirst ? num[2] : num[1]).trim(), depth + 1);
            if (word != null) return numFirst ? num[1] + word : word + num[2];
        }
        // "Etiket: değer" biçimi
        var kv = norm.match(/^([^:]{1,60}):\s+(.+)$/);
        if (kv) {
            var a = translateCore(kv[1], depth + 1);
            var b = translateCore(kv[2], depth + 1);
            if (a != null || b != null) return (a == null ? kv[1] : a) + ': ' + (b == null ? kv[2] : b);
        }
        // "A · B" biçimi
        if (norm.indexOf(' · ') !== -1) {
            var parts = norm.split(' · '), changed = false;
            for (var j = 0; j < parts.length; j++) {
                var tp = translateCore(parts[j], depth + 1);
                if (tp != null) { parts[j] = tp; changed = true; }
            }
            if (changed) return parts.join(' · ');
        }
        return null;
    }

    function translateCore(core, depth) {
        if (!core || !HAS_LETTER.test(core)) return null;
        if (depth === 0 && cache.has(core)) return cache.get(core);
        var r = lookup(core, depth || 0);
        if (depth === 0) {
            if (cache.size > 20000) cache.clear();
            cache.set(core, r);
        }
        return r;
    }

    // Metni çevirir; çeviri yoksa (yüzde biçimi dışında) olduğu gibi döndürür.
    function t(s) {
        if (lang === 'tr' || s == null) return s;
        s = String(s);
        var m = s.match(/^(\s*)([\s\S]*?)(\s*)$/);
        var core = m[2];
        if (!core) return s;
        var r = ready ? translateCore(core, 0) : null;
        return m[1] + fixPercent(r == null ? core : r) + m[3];
    }

    // ---------------- DOM ----------------
    var SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, CODE: 1, PRE: 1, TEMPLATE: 1, SVG: 0 };
    var ATTRS = ['title', 'placeholder', 'aria-label', 'alt', 'data-tooltip'];
    var done = new WeakMap();

    function skipped(el) {
        for (var n = el; n && n.nodeType === 1; n = n.parentNode) {
            if (SKIP_TAGS[n.nodeName]) return true;
            if (n.hasAttribute('data-i18n-skip') || n.isContentEditable) return true;
        }
        return false;
    }

    function translateText(node) {
        var v = node.nodeValue;
        if (!v || done.get(node) === v) return;
        var parent = node.parentNode;
        if (!parent || parent.nodeType !== 1 || skipped(parent)) return;
        var out = t(v);
        if (out !== v) node.nodeValue = out;
        done.set(node, out);
    }

    function translateAttrs(el) {
        for (var i = 0; i < ATTRS.length; i++) {
            var a = ATTRS[i];
            var v = el.getAttribute(a);
            if (!v) continue;
            var out = t(v);
            if (out !== v) el.setAttribute(a, out);
        }
        if (el.nodeName === 'INPUT' && /^(button|submit|reset)$/i.test(el.type) && el.value) {
            var ov = t(el.value);
            if (ov !== el.value) el.value = ov;
        }
        if (el.nodeName === 'OPTGROUP' && el.label) {
            var ol = t(el.label);
            if (ol !== el.label) el.label = ol;
        }
    }

    function walk(rootNode) {
        if (!rootNode) return;
        if (rootNode.nodeType === 3) { translateText(rootNode); return; }
        if (rootNode.nodeType !== 1 && rootNode.nodeType !== 11) return;
        if (rootNode.nodeType === 1) {
            if (skipped(rootNode)) return;
            translateAttrs(rootNode);
        }
        var tw = document.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
            acceptNode: function (n) {
                if (n.nodeType === 1 && (SKIP_TAGS[n.nodeName] || n.hasAttribute('data-i18n-skip'))) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        var n;
        while ((n = tw.nextNode())) {
            if (n.nodeType === 3) translateText(n);
            else translateAttrs(n);
        }
    }

    function translateTitle() {
        var out = t(document.title);
        if (out !== document.title) document.title = out;
    }

    function startObserver() {
        var pending = [];
        var scheduled = false;
        function flush() {
            scheduled = false;
            var list = pending; pending = [];
            for (var i = 0; i < list.length; i++) {
                var m = list[i];
                if (m.type === 'childList') {
                    for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
                } else if (m.type === 'characterData') {
                    translateText(m.target);
                } else if (m.type === 'attributes' && m.target.nodeType === 1 && !skipped(m.target)) {
                    translateAttrs(m.target);
                }
            }
            translateTitle();
        }
        var obs = new MutationObserver(function (muts) {
            for (var i = 0; i < muts.length; i++) pending.push(muts[i]);
            if (!scheduled) { scheduled = true; (window.queueMicrotask || setTimeout)(flush); }
        });
        obs.observe(document.documentElement, {
            childList: true, subtree: true, characterData: true,
            attributes: true, attributeFilter: ATTRS.concat(['value'])
        });
    }

    // ---------------- Sayı ve tarih biçimi ----------------
    function mapLocale(loc) {
        if (loc == null) return LANGS[lang].locale;
        var first = Array.isArray(loc) ? loc[0] : loc;
        if (typeof first === 'string' && /^tr(-|$)/i.test(first)) return LANGS[lang].locale;
        return loc;
    }

    function patchLocales() {
        var numTLS = Number.prototype.toLocaleString;
        Number.prototype.toLocaleString = function (loc, opts) { return numTLS.call(this, mapLocale(loc), opts); };
        ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].forEach(function (k) {
            var orig = Date.prototype[k];
            Date.prototype[k] = function (loc, opts) { return orig.call(this, mapLocale(loc), opts); };
        });
        ['NumberFormat', 'DateTimeFormat'].forEach(function (k) {
            var Orig = Intl[k];
            if (!Orig) return;
            var Wrapped = function (loc, opts) { return new Orig(mapLocale(loc), opts); };
            Wrapped.prototype = Orig.prototype;
            Wrapped.supportedLocalesOf = Orig.supportedLocalesOf;
            Intl[k] = Wrapped;
        });
    }

    // ---------------- Diyaloglar ve grafikler ----------------
    function patchDialogs() {
        ['alert', 'confirm', 'prompt'].forEach(function (k) {
            var orig = window[k];
            if (typeof orig !== 'function') return;
            window[k] = function (msg) {
                var args = Array.prototype.slice.call(arguments);
                if (args.length) args[0] = t(msg);
                return orig.apply(window, args);
            };
        });
    }

    function tVal(v) {
        if (typeof v === 'string') return t(v);
        if (Array.isArray(v)) return v.map(tVal);
        return v;
    }

    function registerChartPlugin() {
        if (!window.Chart || !window.Chart.register || registerChartPlugin.done) return;
        registerChartPlugin.done = true;
        window.Chart.register({
            id: 'appI18n',
            beforeUpdate: function (chart) {
                var d = chart.data || {};
                if (Array.isArray(d.labels)) d.labels = d.labels.map(tVal);
                (d.datasets || []).forEach(function (ds) { if (typeof ds.label === 'string') ds.label = t(ds.label); });
                var o = chart.options || {};
                var title = o.plugins && o.plugins.title;
                if (title && title.text) title.text = tVal(title.text);
                var sub = o.plugins && o.plugins.subtitle;
                if (sub && sub.text) sub.text = tVal(sub.text);
                var scales = o.scales || {};
                Object.keys(scales).forEach(function (k) {
                    var sc = scales[k];
                    if (sc && sc.title && sc.title.text) sc.title.text = tVal(sc.title.text);
                });
            },
            beforeTooltipDraw: function (chart, args) {
                var tip = args && args.tooltip;
                if (!tip) return;
                if (Array.isArray(tip.title)) tip.title = tip.title.map(tVal);
                (tip.body || []).forEach(function (b) { if (Array.isArray(b.lines)) b.lines = b.lines.map(tVal); });
                if (Array.isArray(tip.footer)) tip.footer = tip.footer.map(tVal);
            }
        });
    }

    // ---------------- Dil seçici ----------------
    function setLang(next) {
        if (!LANGS[next]) return;
        writeStored(next);
        var url;
        try {
            url = new URL(location.href);
            url.searchParams.delete('lang');
        } catch (e) { url = null; }
        if (next === lang) return;
        if (url) location.replace(url.toString()); else location.reload();
    }

    function buildSwitcher(host, floating) {
        var wrap = document.createElement('div');
        wrap.className = 'lang-switcher' + (floating ? ' lang-switcher--floating' : '');
        wrap.setAttribute('data-i18n-skip', '');
        var icon = document.createElement('i');
        icon.className = 'fas fa-globe';
        icon.setAttribute('aria-hidden', 'true');
        var sel = document.createElement('select');
        sel.setAttribute('aria-label', 'Dil / Language / 语言');
        sel.title = 'Dil / Language / 语言';
        Object.keys(LANGS).forEach(function (k) {
            var o = document.createElement('option');
            o.value = k;
            o.textContent = LANGS[k].label;
            if (k === lang) o.selected = true;
            sel.appendChild(o);
        });
        var cls = host.getAttribute && host.getAttribute('data-i18n-select-class');
        if (cls) sel.className = cls;
        sel.addEventListener('change', function () { setLang(sel.value); });
        wrap.appendChild(icon);
        wrap.appendChild(sel);
        host.appendChild(wrap);
    }

    function mountSwitchers() {
        var hosts = document.querySelectorAll('[data-i18n-switcher]');
        if (hosts.length) {
            for (var i = 0; i < hosts.length; i++) if (!hosts[i].querySelector('.lang-switcher')) buildSwitcher(hosts[i], false);
        } else if (document.body && !document.querySelector('.lang-switcher')) {
            buildSwitcher(document.body, true);
        }
    }

    var SWITCHER_CSS = '.lang-switcher{display:inline-flex;align-items:center;gap:6px;font-size:13px;color:inherit}' +
        '.lang-switcher select:not([class]){background:rgba(15,23,42,.55);color:#e2e8f0;border:1px solid rgba(148,163,184,.35);border-radius:8px;padding:6px 8px;font:inherit;cursor:pointer}' +
        '.lang-switcher select:focus-visible{outline:2px solid #f59e0b;outline-offset:2px}' +
        '.lang-switcher option{color:#0f172a;background:#fff}' +
        '.lang-switcher--floating{position:fixed;right:16px;bottom:16px;z-index:9999;background:rgba(15,23,42,.85);color:#e2e8f0;padding:6px 10px;border-radius:999px;box-shadow:0 6px 20px rgba(0,0,0,.25)}' +
        '.lang-switcher--floating select:not([class]){background:transparent;border:0;padding:2px 4px}';

    function injectCss() {
        var st = document.createElement('style');
        st.textContent = SWITCHER_CSS;
        (document.head || document.documentElement).appendChild(st);
    }

    function onDomReady(fn) {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
        else fn();
    }

    // ---------------- Açılış ----------------
    var api = {
        get lang() { return lang; },
        get locale() { return LANGS[lang].locale; },
        languages: LANGS,
        t: t,
        setLang: setLang,
        apply: function (node) { if (lang !== 'tr' && ready) walk(node || document.body); },
        // Sözlük dosyası bu fonksiyonu çağırır.
        register: function (code, entries) {
            if (code !== lang) return;
            dict = Object.create(null);
            templates = [];
            Object.keys(entries).forEach(function (k) {
                var v = entries[k];
                if (typeof v !== 'string' || !v) return;
                if (/\{\d\}/.test(k)) {
                    var order = [];
                    var parts = k.split(/(\{\d\})/);
                    var src = '^';
                    var hint = '';
                    var gi = 0;
                    for (var i = 0; i < parts.length; i++) {
                        var pm = parts[i].match(/^\{(\d)\}$/);
                        if (pm) {
                            if (order[+pm[1]] === undefined) order[+pm[1]] = gi;
                            gi++;
                            // Baştaki/sondaki yer tutucu boş kalabilir (ör. "...alıyor.{2}")
                            src += (i <= 1 || i >= parts.length - 2) ? '(.*?)' : '(.+?)';
                        }
                        else {
                            src += parts[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
                            if (parts[i].trim().length > hint.length) hint = parts[i].trim();
                        }
                    }
                    try { templates.push({ re: new RegExp(src + '$'), out: v, order: order, hint: hint.split(/\s+/)[0] || '' }); } catch (e) { /* geçersiz kalıp */ }
                } else {
                    dict[k] = v;
                }
            });
            // Önce uzun (daha belirgin) kalıplar denensin
            templates.sort(function (a, b) { return b.re.source.length - a.re.source.length; });
            cache.clear();
            ready = true;
        }
    };
    window.I18N = api;

    injectCss();
    onDomReady(mountSwitchers);

    if (lang === 'tr') return;

    patchLocales();
    patchDialogs();

    // Sözlük gelene kadar Türkçe metnin bir an görünmemesi için sayfayı gizle (en fazla 2,5 sn).
    root.style.visibility = 'hidden';
    var revealed = false;
    function reveal() { if (!revealed) { revealed = true; root.style.visibility = ''; } }
    setTimeout(reveal, 2500);

    var dictLoaded = false;
    var domReady = document.readyState !== 'loading';
    function begin() {
        if (!dictLoaded || !domReady) return;
        registerChartPlugin();
        walk(document.body);
        translateTitle();
        startObserver();
        reveal();
    }
    onDomReady(function () { domReady = true; registerChartPlugin(); begin(); });
    window.addEventListener('load', registerChartPlugin);

    var s = document.createElement('script');
    s.src = '/i18n/' + lang + '.js?v=' + DICT_VERSION;
    s.onload = function () { dictLoaded = true; begin(); };
    s.onerror = function () { reveal(); };
    (document.head || document.documentElement).appendChild(s);
})();
