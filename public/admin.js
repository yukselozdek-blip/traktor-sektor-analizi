/* Yönetim konsolu (/admin). Çerçevesiz düz JS. Satır içi olay yok (CSP): tüm etkileşim
   data-act / data-change / data-form öznitelikleri ve olay temsilcisi (delegation) ile çalışır. */
(function () {
    'use strict';

    var API = '/api/admin/console';
    var PAGE_SIZE = 50;

    var ROUTES = {
        overview: { title: 'Genel Bakış', perm: 'dashboard.view' },
        orgs: { title: 'Kurumlar', perm: 'orgs.read' },
        users: { title: 'Kullanıcılar', perm: 'users.read' },
        staff: { title: 'Ekip & Roller', perm: 'staff.manage' },
        features: { title: 'Özellikler', perm: 'orgs.read' },
        audit: { title: 'Denetim Kaydı', perm: 'audit.read' },
        ai: { title: 'Yapay Zekâ Araçları', perm: 'ai.manage' },
        tuik: { title: 'TÜİK Verisi', perm: '__superuser' }
    };
    var ROUTE_ORDER = ['overview', 'orgs', 'users', 'staff', 'features', 'audit', 'ai', 'tuik'];

    var STATUS_LABELS = { trial: 'Deneme', active: 'Aktif', suspended: 'Askıda', expired: 'Süresi doldu' };
    var STATUS_KIND = { trial: 'info', active: 'ok', suspended: 'danger', expired: 'muted' };
    var STATUS_OPTIONS = [['trial', 'Deneme'], ['active', 'Aktif'], ['suspended', 'Askıda'], ['expired', 'Süresi doldu']];
    var BILLING_OPTIONS = [['contract', 'Sözleşme'], ['invoice', 'Fatura'], ['card', 'Kart'], ['free', 'Ücretsiz']];
    var BILLING_LABELS = { contract: 'Sözleşme', invoice: 'Fatura', card: 'Kart', free: 'Ücretsiz' };
    var MEMBER_ROLE_OPTIONS = [['member', 'Üye'], ['org_admin', 'Kurum yöneticisi']];
    var JOINED_LABELS = { admin: 'Yönetici ekledi', domain: 'Alan adı', invitation: 'Davet', org_admin: 'Kurum yöneticisi' };
    var DEFAULT_ROLE_NAMES = {
        super_admin: 'Süper Yönetici',
        account_manager: 'Müşteri Yöneticisi',
        support: 'Destek',
        finance: 'Finans',
        viewer: 'Salt Okunur'
    };
    var LIMIT_LABELS = {
        max_rivals: 'En fazla rakip sayısı',
        history_months: 'Geçmiş veri (ay)',
        ai_queries_monthly: 'Aylık AI sorgusu',
        export_rows_monthly: 'Aylık dışa aktarma satırı',
        api_requests_monthly: 'Aylık API isteği',
        whatsapp_phones: 'WhatsApp telefon sayısı'
    };
    var TAB_DEFS = [
        { key: 'general', label: 'Genel & Sözleşme' },
        { key: 'members', label: 'Üyeler' },
        { key: 'domains', label: 'Alan adları' },
        { key: 'features', label: 'Özellik & Limitler' }
    ];
    var ROLE_KEY_RE = /^[a-z][a-z0-9_]{1,49}$/;

    var state = {
        me: null,
        perms: [],
        refs: { brands: null, plans: null, features: null, roles: null, catalog: null },
        filters: {
            orgs: { q: '', status: '' },
            users: { q: '', status: '', kind: '', page: 1 },
            audit: { action: '', actor: '', page: 1 }
        },
        orgId: null,
        org: null,
        orgTab: 'general',
        userDetail: null,
        ai: null,
        seq: 0,
        dlgSeq: 0
    };

    var viewEl = null;
    var regionEl = null;

    /* ---------- Yardımcılar ---------- */

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
        });
    }

    function arr(v) { return Array.isArray(v) ? v : []; }

    function pairOpts(pairs) {
        return pairs.map(function (p) { return { value: p[0], label: p[1] }; });
    }

    function listOf(d, keys) {
        if (Array.isArray(d)) return d;
        for (var i = 0; i < keys.length; i++) {
            if (d && Array.isArray(d[keys[i]])) return d[keys[i]];
        }
        return [];
    }

    function findById(list, id) {
        var found = arr(list).filter(function (x) { return String(x.id) === String(id); });
        return found[0] || null;
    }

    function uniq(list) {
        return list.filter(function (x, i) { return list.indexOf(x) === i; });
    }

    function fmtNum(n) { return Number(n || 0).toLocaleString('tr-TR'); }

    function fmtDate(v) {
        if (!v) return '—';
        var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
        if (m) return m[3] + '.' + m[2] + '.' + m[1];
        var d = new Date(v);
        return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('tr-TR');
    }

    function fmtDateTime(v) {
        if (!v) return '—';
        var d = new Date(v);
        if (isNaN(d.getTime())) return '—';
        return d.toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }

    function toDateInput(v) {
        var m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v || ''));
        return m ? m[1] : '';
    }

    function daysUntil(v) {
        var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
        if (!m) return null;
        var end = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        var now = new Date();
        now.setHours(0, 0, 0, 0);
        return Math.round((end - now) / 86400000);
    }

    function buildQuery(obj) {
        var p = new URLSearchParams();
        Object.keys(obj).forEach(function (k) {
            var v = obj[k];
            if (v === '' || v === null || v === undefined) return;
            p.set(k, String(v));
        });
        var s = p.toString();
        return s ? '?' + s : '';
    }

    function selectOptions(pairs, selected) {
        return pairs.map(function (p) {
            var v = String(p[0]);
            return '<option value="' + escapeHtml(v) + '"' + (v === String(selected == null ? '' : selected) ? ' selected' : '') + '>' + escapeHtml(p[1]) + '</option>';
        }).join('');
    }

    function badge(kind, text) {
        return '<span class="badge badge-' + kind + '">' + escapeHtml(text) + '</span>';
    }

    function statusBadge(s) {
        return badge(STATUS_KIND[s] || 'muted', STATUS_LABELS[s] || s || '—');
    }

    function effBadge(v) {
        return v ? badge('ok', 'Geçerli') : badge('danger', 'Geçerli değil');
    }

    function seatBar(used, limit) {
        var u = Number(used) || 0;
        var l = Number(limit) || 0;
        var pct = l > 0 ? Math.min(100, Math.round(u / l * 100)) : 0;
        var label = fmtNum(u) + ' / ' + fmtNum(l);
        return '<div class="seat"><span class="seat-text">' + escapeHtml(label) + '</span>' +
            '<div class="progress' + (l > 0 && u >= l ? ' is-full' : '') + '" role="progressbar" aria-label="Koltuk kullanımı" aria-valuemin="0" aria-valuemax="' + l + '" aria-valuenow="' + u + '" aria-valuetext="' + escapeHtml(label + ' koltuk kullanımda') + '">' +
            '<span style="width:' + pct + '%"></span></div></div>';
    }

    function emptyRow(cols, text) {
        return '<tr><td class="empty" colspan="' + cols + '">' + escapeHtml(text) + '</td></tr>';
    }

    function tableHtml(caption, headers, rowsHtml) {
        return '<div class="table-wrap" tabindex="0"><table class="data-table"><caption class="sr-only">' + escapeHtml(caption) + '</caption>' +
            '<thead><tr>' + headers.map(function (h) { return '<th scope="col">' + escapeHtml(h) + '</th>'; }).join('') + '</tr></thead>' +
            '<tbody>' + rowsHtml + '</tbody></table></div>';
    }

    function loadingHtml(text) {
        return '<p class="loading" role="status">' + escapeHtml(text || 'Yükleniyor…') + '</p>';
    }

    function errorHtml(message) {
        return '<div class="error-box" role="alert"><p>' + escapeHtml(message || 'Bir hata oluştu.') + '</p>' +
            '<button type="button" class="btn btn-secondary" data-act="retry">Yeniden dene</button></div>';
    }

    function noAccessHtml() {
        return '<section class="empty-state"><i class="fas fa-lock" aria-hidden="true"></i>' +
            '<h2>Bu alana erişim yetkiniz yok</h2>' +
            '<p>Gerekli yetki için süper yöneticiyle iletişime geçin.</p></section>';
    }

    function pagerHtml(target, page, total) {
        var pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
        return '<nav class="pager" aria-label="Sayfalama">' +
            '<button type="button" class="btn btn-secondary" data-act="page" data-target="' + target + '" data-page="' + (page - 1) + '"' + (page <= 1 ? ' disabled' : '') + '>Önceki</button>' +
            '<span class="pager-text">Sayfa ' + page + ' / ' + pages + ' · Toplam ' + fmtNum(total) + ' kayıt</span>' +
            '<button type="button" class="btn btn-secondary" data-act="page" data-target="' + target + '" data-page="' + (page + 1) + '"' + (page >= pages ? ' disabled' : '') + '>Sonraki</button>' +
            '</nav>';
    }

    function fact(label, valueHtml) {
        return '<div class="fact"><dt>' + escapeHtml(label) + '</dt><dd>' + valueHtml + '</dd></div>';
    }

    function contractHtml(o) {
        if (!o.contract_start && !o.contract_end) return 'Süresiz';
        var parts = [];
        if (o.contract_start) parts.push('Başlangıç: ' + fmtDate(o.contract_start));
        parts.push('Bitiş: ' + (o.contract_end ? fmtDate(o.contract_end) : 'Süresiz'));
        return escapeHtml(parts.join(' · '));
    }

    function roleName(key) {
        var roles = state.refs.roles || [];
        for (var i = 0; i < roles.length; i++) {
            if (roles[i].key === key) return roles[i].name || key;
        }
        return DEFAULT_ROLE_NAMES[key] || key || '—';
    }

    function permName(key) {
        var cat = state.refs.catalog || [];
        for (var i = 0; i < cat.length; i++) {
            if (cat[i].key === key) return cat[i].name || key;
        }
        return key;
    }

    function rolePerms(role) {
        var p = arr(role.permissions);
        if (p.indexOf('*') !== -1) return arr(state.refs.catalog).map(function (c) { return c.key; });
        return p;
    }

    function planBySlug(slug) {
        var plans = state.refs.plans || [];
        for (var i = 0; i < plans.length; i++) {
            if (plans[i].slug === slug) return plans[i];
        }
        return null;
    }

    function planName(slug) {
        var p = planBySlug(slug);
        return p ? (p.name || p.slug) : slug;
    }

    function planFeatureKeys(plan) {
        return arr(plan && plan.feature_keys).map(function (k) { return typeof k === 'string' ? k : k.key; });
    }

    function limitKeys() {
        var keys = Object.keys(LIMIT_LABELS);
        arr(state.refs.plans).forEach(function (p) {
            Object.keys(p.plan_limits || {}).forEach(function (k) {
                if (keys.indexOf(k) === -1) keys.push(k);
            });
        });
        return keys;
    }

    function limitValueLabel(v) {
        if (v === -1) return 'Sınırsız';
        return fmtNum(v);
    }

    function isSuper() { return !!(state.me && state.me.is_superuser); }

    function can(perm) {
        if (!state.me) return false;
        return isSuper() || state.perms.indexOf(perm) !== -1;
    }

    function canRoute(name) {
        return !!ROUTES[name] && can(ROUTES[name].perm);
    }

    function myId() {
        return state.me && state.me.user ? Number(state.me.user.id) : null;
    }

    /* ---------- Ağ ---------- */

    function redirectToLogin() {
        window.location.replace('/login.html');
    }

    async function api(method, path, body) {
        var ctrl = new AbortController();
        var timer = setTimeout(function () { ctrl.abort(); }, 20000);
        var opts = {
            method: method,
            credentials: 'same-origin',
            cache: 'no-store',
            signal: ctrl.signal,
            headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-Web-Session': '1', 'Accept': 'application/json' }
        };
        if (body !== undefined) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body);
        }
        var res;
        try {
            res = await fetch(path, opts);
        } catch (e) {
            var netErr = new Error(e && e.name === 'AbortError' ? 'İstek zaman aşımına uğradı.' : 'Bağlantı hatası. Lütfen tekrar deneyin.');
            netErr.status = 0;
            throw netErr;
        } finally {
            clearTimeout(timer);
        }
        var data = null;
        try { data = await res.json(); } catch (e) { data = null; }
        if (res.status === 401) {
            redirectToLogin();
            var unauth = new Error('Oturum gerekli.');
            unauth.status = 401;
            throw unauth;
        }
        if (!res.ok) {
            var err = new Error((data && data.error) || ('İstek başarısız (HTTP ' + res.status + ')'));
            err.status = res.status;
            err.code = data && data.code;
            throw err;
        }
        return data;
    }

    /* Yazma işlemi: başarıda true, hatada toast gösterip false döner. */
    async function action(fn, okMsg) {
        try {
            await fn();
            if (okMsg) toast('ok', okMsg);
            return true;
        } catch (e) {
            if (e && e.status !== 401) toast('err', (e && e.message) || 'İşlem tamamlanamadı.');
            return false;
        }
    }

    function ensureRef(name) {
        if (state.refs[name]) return Promise.resolve(state.refs[name]);
        var paths = { brands: API + '/brands', plans: API + '/plans', features: API + '/features' };
        var keys = { brands: ['brands', 'items'], plans: ['plans', 'items'], features: ['features', 'flags', 'items'] };
        return api('GET', paths[name]).then(function (d) {
            state.refs[name] = listOf(d, keys[name]);
            return state.refs[name];
        }, function (e) {
            if (e && e.status === 401) throw e;
            return [];
        });
    }

    function ensureRoles() {
        if (state.refs.roles) return Promise.resolve(state.refs.roles);
        return api('GET', API + '/roles').then(function (d) {
            state.refs.roles = listOf(d, ['roles', 'items']);
            state.refs.catalog = listOf(d, ['permission_catalog', 'catalog', 'permissions']);
            return state.refs.roles;
        });
    }

    /* ---------- Bildirim ---------- */

    function toast(kind, message) {
        if (!regionEl) return;
        var t = document.createElement('div');
        t.className = 'toast toast-' + (kind === 'err' ? 'err' : 'ok');
        t.setAttribute('role', kind === 'err' ? 'alert' : 'status');
        t.textContent = message;
        regionEl.appendChild(t);
        setTimeout(function () { t.remove(); }, kind === 'err' ? 8000 : 4500);
    }

    /* ---------- Form yardımcıları ---------- */

    function fieldHtml(f, prefix) {
        var id = prefix + '_' + f.name;
        var help = f.help ? '<p class="field-help" id="' + id + '_h">' + escapeHtml(f.help) + '</p>' : '';
        var desc = f.help ? ' aria-describedby="' + id + '_h"' : '';
        var cls = 'field' + (f.wide ? ' wide' : '');
        var req = f.required ? ' required' : '';
        var star = f.required ? ' <span class="req" aria-hidden="true">*</span>' : '';
        var val = f.value == null ? '' : f.value;

        if (f.type === 'checkbox') {
            return '<div class="' + cls + ' field-check"><label class="check-label" for="' + id + '">' +
                '<input type="checkbox" id="' + id + '" name="' + f.name + '"' + (val === true ? ' checked' : '') + desc + '> ' +
                '<span>' + escapeHtml(f.label) + '</span></label>' + help + '</div>';
        }

        if (f.type === 'checks') {
            var sel = Array.isArray(f.value) ? f.value : [];
            var items = arr(f.options).map(function (o, i) {
                var cid = id + '_' + i;
                return '<label class="check-item" for="' + cid + '"><input type="checkbox" id="' + cid + '" name="' + f.name + '" value="' + escapeHtml(o.value) + '"' +
                    (sel.indexOf(o.value) !== -1 ? ' checked' : '') + '> <span>' + escapeHtml(o.label) + '</span></label>';
            }).join('');
            return '<fieldset class="' + cls + ' fieldset"><legend>' + escapeHtml(f.label) + star + '</legend>' + help +
                '<div class="check-grid">' + items + '</div></fieldset>';
        }

        if (f.type === 'select') {
            var opts = arr(f.options).map(function (o) {
                var v = String(o.value);
                return '<option value="' + escapeHtml(v) + '"' + (v === String(val) ? ' selected' : '') + '>' + escapeHtml(o.label) + '</option>';
            }).join('');
            return '<div class="' + cls + '"><label for="' + id + '">' + escapeHtml(f.label) + star + '</label>' +
                '<select id="' + id + '" name="' + f.name + '"' + req + desc + '>' + opts + '</select>' + help + '</div>';
        }

        if (f.type === 'textarea') {
            return '<div class="' + cls + '"><label for="' + id + '">' + escapeHtml(f.label) + star + '</label>' +
                '<textarea id="' + id + '" name="' + f.name + '" rows="3"' + (f.maxlength ? ' maxlength="' + f.maxlength + '"' : '') + desc + '>' + escapeHtml(val) + '</textarea>' + help + '</div>';
        }

        var extra = '';
        if (f.placeholder) extra += ' placeholder="' + escapeHtml(f.placeholder) + '"';
        if (f.maxlength) extra += ' maxlength="' + f.maxlength + '"';
        if (f.min != null) extra += ' min="' + f.min + '"';
        if (f.max != null) extra += ' max="' + f.max + '"';
        if (f.type === 'number') extra += ' step="1" inputmode="numeric"';
        return '<div class="' + cls + '"><label for="' + id + '">' + escapeHtml(f.label) + star + '</label>' +
            '<input id="' + id + '" name="' + f.name + '" type="' + (f.type || 'text') + '"' + req + desc +
            ' value="' + escapeHtml(val) + '"' + extra + ' autocomplete="off">' + help + '</div>';
    }

    function fieldsHtml(defs, prefix) {
        return defs.map(function (f) { return fieldHtml(f, prefix); }).join('');
    }

    function readForm(form, defs) {
        var out = {};
        defs.forEach(function (f) {
            if (f.type === 'checkbox') {
                var c = form.querySelector('input[name="' + f.name + '"]');
                out[f.name] = !!(c && c.checked);
            } else if (f.type === 'checks') {
                out[f.name] = Array.prototype.map.call(form.querySelectorAll('input[name="' + f.name + '"]:checked'), function (i) { return i.value; });
            } else {
                var el = form.querySelector('[name="' + f.name + '"]');
                out[f.name] = el ? String(el.value).trim() : '';
            }
        });
        return out;
    }

    function validateValues(defs, vals) {
        for (var i = 0; i < defs.length; i++) {
            var f = defs[i];
            var v = vals[f.name];
            if (f.required && (v === '' || v === undefined || v === null)) return f.label + ' alanı zorunludur.';
            if (f.type === 'number' && v !== '' && v !== undefined) {
                var n = Number(v);
                if (!Number.isInteger(n) || (f.min != null && n < f.min) || (f.max != null && n > f.max)) {
                    return f.label + ' için ' + (f.min != null ? f.min : '') + (f.max != null ? ' ile ' + f.max + ' arasında' : ' geçerli') + ' bir tam sayı girin.';
                }
            }
        }
        return null;
    }

    function defaultsOf(defs) {
        var o = {};
        defs.forEach(function (d) { o[d.name] = d.value; });
        return o;
    }

    /* ---------- Diyalog ---------- */

    function openFormDialog(opts) {
        return new Promise(function (resolve) {
            var uid = 'dlg' + (++state.dlgSeq);
            var opener = document.activeElement;
            var defs = opts.fields || [];
            var dlg = document.createElement('dialog');
            dlg.className = 'dialog';
            dlg.setAttribute('aria-labelledby', uid + 'T');
            dlg.innerHTML =
                '<form class="dialog-form" novalidate>' +
                '<div class="dialog-head"><h2 id="' + uid + 'T">' + escapeHtml(opts.title) + '</h2>' +
                '<button type="button" class="icon-btn" data-dlg-close aria-label="Pencereyi kapat"><i class="fas fa-xmark" aria-hidden="true"></i></button></div>' +
                (opts.intro ? '<p class="dialog-intro">' + escapeHtml(opts.intro) + '</p>' : '') +
                (defs.length ? '<div class="dialog-body">' + fieldsHtml(defs, uid) + '</div>' : '') +
                '<p class="form-error" role="alert" hidden></p>' +
                '<div class="dialog-foot"><button type="button" class="btn btn-secondary" data-dlg-close>Vazgeç</button>' +
                '<button type="submit" class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') + '">' + escapeHtml(opts.submitLabel || 'Kaydet') + '</button></div>' +
                '</form>';
            document.body.appendChild(dlg);

            var form = dlg.querySelector('form');
            var errEl = dlg.querySelector('.form-error');
            var submitBtn = dlg.querySelector('button[type="submit"]');
            var outcome = null;

            dlg.addEventListener('close', function () {
                dlg.remove();
                if (opener && typeof opener.focus === 'function' && document.body.contains(opener)) opener.focus();
                resolve(outcome);
            });
            dlg.querySelectorAll('[data-dlg-close]').forEach(function (b) {
                b.addEventListener('click', function () { dlg.close(); });
            });
            form.addEventListener('submit', async function (ev) {
                ev.preventDefault();
                errEl.hidden = true;
                var vals = readForm(form, defs);
                var msg = validateValues(defs, vals);
                if (msg) {
                    errEl.textContent = msg;
                    errEl.hidden = false;
                    return;
                }
                submitBtn.disabled = true;
                try {
                    var r = opts.onSubmit ? await opts.onSubmit(vals) : true;
                    outcome = r === undefined ? true : r;
                    dlg.close();
                } catch (e) {
                    if (!e || e.status !== 401) {
                        errEl.textContent = (e && e.message) || 'İşlem tamamlanamadı.';
                        errEl.hidden = false;
                    }
                } finally {
                    submitBtn.disabled = false;
                }
            });

            dlg.showModal();
            var first = form.querySelector('.dialog-body input, .dialog-body select, .dialog-body textarea');
            if (first) first.focus();
        });
    }

    function confirmDialog(title, message, label, danger) {
        return openFormDialog({
            title: title,
            intro: message,
            fields: [],
            submitLabel: label || 'Onayla',
            danger: !!danger,
            onSubmit: function () { return true; }
        });
    }

    /* ---------- Kabuk, yönlendirme ---------- */

    function setTitle(text) {
        var h = document.getElementById('pageTitle');
        if (h) h.textContent = text;
        document.title = text + ' · Yönetim · Traktör Sektör Analizi';
    }

    function setView(html) {
        if (viewEl) viewEl.innerHTML = html;
    }

    function resultsEl() { return document.getElementById('resultsArea'); }

    /* Liste sonuçlarını #resultsArea içinde yükler; hata ve yükleme durumlarını yönetir. */
    function inResults(fn) {
        var seq = state.seq;
        var box = resultsEl();
        if (box) box.innerHTML = loadingHtml();
        return Promise.resolve().then(fn).then(function (html) {
            if (seq === state.seq && resultsEl()) resultsEl().innerHTML = html;
        }, function (e) {
            if (e && e.status === 401) return;
            if (seq === state.seq && resultsEl()) resultsEl().innerHTML = errorHtml(e && e.message);
        });
    }

    function applyNavPermissions() {
        document.querySelectorAll('[data-route]').forEach(function (a) {
            a.hidden = !canRoute(a.getAttribute('data-route'));
        });
    }

    function currentRoute() {
        var parts = (location.hash || '').replace(/^#\/?/, '').split('/').filter(Boolean);
        return { name: ROUTES[parts[0]] ? parts[0] : null, id: parts[1] || null };
    }

    function firstAllowed() {
        for (var i = 0; i < ROUTE_ORDER.length; i++) {
            if (canRoute(ROUTE_ORDER[i])) return ROUTE_ORDER[i];
        }
        return null;
    }

    function route() {
        if (!state.me) return;
        var seq = ++state.seq;
        var cur = currentRoute();
        var name = cur.name || firstAllowed() || 'overview';

        document.querySelectorAll('[data-route]').forEach(function (a) {
            if (a.getAttribute('data-route') === name) a.setAttribute('aria-current', 'page');
            else a.removeAttribute('aria-current');
        });

        if (!canRoute(name)) {
            setTitle(ROUTES[name] ? ROUTES[name].title : 'Erişim yok');
            setView(noAccessHtml());
            return;
        }

        var handlers = {
            overview: renderOverview,
            orgs: cur.id ? renderOrgDetail : renderOrgs,
            users: cur.id ? renderUserDetail : renderUsers,
            staff: renderStaff,
            features: renderFeatures,
            audit: renderAudit,
            ai: renderAi,
            tuik: renderTuik
        };
        var fn = handlers[name];
        window.scrollTo(0, 0);
        Promise.resolve().then(function () { return fn(seq, cur.id); }).catch(function (e) {
            if (e && e.status === 401) return;
            if (seq === state.seq) setView(errorHtml(e && e.message));
        });
    }

    async function loadMe() {
        setView(loadingHtml('Yönetim paneli yükleniyor…'));
        try {
            state.me = await api('GET', API + '/me');
        } catch (e) {
            if (e && e.status === 401) return;
            if (e && e.status === 403) {
                setTitle('Erişim yok');
                setView(noAccessHtml());
                return;
            }
            setView(errorHtml(e && e.message));
            return;
        }
        state.perms = arr(state.me.permissions);
        var u = state.me.user || {};
        var display = u.full_name || u.email || '';
        document.getElementById('userName').textContent = display;
        document.getElementById('userRole').textContent = state.me.role_name || (isSuper() ? 'Süper Yönetici' : 'Ekip üyesi');
        document.getElementById('userAvatar').textContent = (display || 'Y').charAt(0).toUpperCase();
        applyNavPermissions();
        window.addEventListener('hashchange', route);
        route();
    }

    /* ---------- Olay temsilcileri ---------- */

    var ACTIONS = {};
    var FORMS = {};
    var CHANGES = {};

    function onViewClick(ev) {
        var t = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
        if (!t || t.disabled) return;
        var fn = ACTIONS[t.getAttribute('data-act')];
        if (fn) {
            ev.preventDefault();
            fn(t, ev);
        }
    }

    function onViewSubmit(ev) {
        var f = ev.target;
        var name = f && f.getAttribute ? f.getAttribute('data-form') : null;
        if (!name) return;
        ev.preventDefault();
        if (FORMS[name]) FORMS[name](f);
    }

    function onViewChange(ev) {
        var t = ev.target;
        var name = t && t.getAttribute ? t.getAttribute('data-change') : null;
        if (name && CHANGES[name]) CHANGES[name](t);
    }

    function onViewKeydown(ev) {
        var t = ev.target;
        if (!t || !t.getAttribute || t.getAttribute('role') !== 'tab') return;
        var tabs = Array.prototype.slice.call(t.parentNode.querySelectorAll('[role="tab"]'));
        var i = tabs.indexOf(t);
        var next = null;
        if (ev.key === 'ArrowRight') next = tabs[(i + 1) % tabs.length];
        else if (ev.key === 'ArrowLeft') next = tabs[(i - 1 + tabs.length) % tabs.length];
        else if (ev.key === 'Home') next = tabs[0];
        else if (ev.key === 'End') next = tabs[tabs.length - 1];
        if (next) {
            ev.preventDefault();
            next.click();
        }
    }

    function logout() {
        var go = function () { window.location.href = '/login.html'; };
        fetch('/api/auth/logout', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-Web-Session': '1' }
        }).then(go, go);
    }

    ACTIONS.retry = function () { route(); };

    ACTIONS.page = function (btn) {
        var target = btn.getAttribute('data-target');
        var p = Number(btn.getAttribute('data-page'));
        if (!(p >= 1) || !state.filters[target]) return;
        state.filters[target].page = p;
        var load = target === 'users' ? loadUsers : loadAudit;
        load().then(function () {
            var r = resultsEl();
            if (r) r.focus();
        });
    };

    /* ---------- Genel Bakış ---------- */

    function kpiHtml(label, value, subHtml, icon) {
        return '<div class="kpi"><div class="kpi-icon" aria-hidden="true"><i class="fas ' + icon + '"></i></div>' +
            '<div class="kpi-body"><p class="kpi-label">' + escapeHtml(label) + '</p>' +
            '<p class="kpi-value">' + escapeHtml(value) + '</p>' +
            (subHtml ? '<div class="kpi-sub">' + subHtml + '</div>' : '') + '</div></div>';
    }

    function auditRowHtml(r) {
        var who = r.actor_email || (r.actor_user_id ? 'Kullanıcı #' + r.actor_user_id : 'Sistem');
        var target = [r.target_type, r.target_id != null ? '#' + r.target_id : ''].filter(Boolean).join(' ');
        return '<tr><td>' + escapeHtml(fmtDateTime(r.created_at)) + '</td><td>' + escapeHtml(who) + '</td>' +
            '<td><code>' + escapeHtml(r.action) + '</code></td><td>' + escapeHtml(target || '—') + '</td></tr>';
    }

    function mailOffCalloutHtml() {
        return '<div class="callout callout-warn" role="note"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>' +
            '<p>E-posta gönderimi yapılandırılmamış: doğrulama ve şifre sıfırlama e-postaları gönderilmiyor. ' +
            'Sunucuda BREVO_API_KEY (veya SMTP_HOST) ve MAIL_FROM tanımlanmalı.</p></div>';
    }

    async function renderOverview(seq) {
        setTitle('Genel Bakış');
        setView(loadingHtml());
        var ov = (await api('GET', API + '/overview')) || {};
        if (seq !== state.seq) return;
        var u = ov.users || {};
        var o = ov.organizations || {};
        var bs = o.by_status || {};
        var seats = ov.seats || {};
        var kpis = [
            kpiHtml('Toplam kullanıcı', fmtNum(u.total), escapeHtml('Son 30 günde ' + fmtNum(u.new_30d) + ' yeni'), 'fa-users'),
            kpiHtml('Aktif kullanıcı', fmtNum(u.active), '', 'fa-user-check'),
            kpiHtml('Aktif kişisel abonelik', fmtNum(ov.active_subscriptions), '', 'fa-id-card'),
            kpiHtml('Aktif kurum', fmtNum(bs.active), escapeHtml('Toplam ' + fmtNum(o.total) + ' kurum'), 'fa-building'),
            kpiHtml('Koltuk kullanımı', fmtNum(seats.used) + ' / ' + fmtNum(seats.total), seatBar(seats.used, seats.total), 'fa-chair'),
            kpiHtml('Askıda veya süresi dolmuş', fmtNum(Number(bs.suspended || 0) + Number(bs.expired || 0)), '', 'fa-triangle-exclamation')
        ].join('');

        var exp = arr(ov.expiring_contracts);
        var expRows = exp.map(function (x) {
            var d = daysUntil(x.contract_end);
            var left = d == null ? '—' : (d <= 0 ? 'Bugün' : d + ' gün');
            return '<tr><th scope="row"><a href="#/orgs/' + escapeHtml(x.id) + '">' + escapeHtml(x.name) + '</a></th>' +
                '<td>' + escapeHtml(x.plan_name || x.plan_slug || '—') + '</td>' +
                '<td>' + escapeHtml(fmtDate(x.contract_end)) + '</td>' +
                '<td>' + escapeHtml(left) + '</td>' +
                '<td>' + seatBar(x.seats_used, x.seat_limit) + '</td>' +
                '<td>' + statusBadge(x.status) + '</td></tr>';
        }).join('');

        var recent = arr(ov.recent_audit).map(auditRowHtml).join('');

        setView(
            (isSuper() && state.me && state.me.mail_configured === false ? mailOffCalloutHtml() : '') +
            '<div class="kpi-grid">' + kpis + '</div>' +
            '<section class="section"><h2>30 gün içinde bitecek sözleşmeler</h2>' +
            tableHtml('30 gün içinde bitecek sözleşmeler', ['Kurum', 'Plan', 'Bitiş', 'Kalan süre', 'Koltuk', 'Durum'],
                expRows || emptyRow(6, 'Önümüzdeki 30 gün içinde biten sözleşme yok.')) + '</section>' +
            '<section class="section"><div class="section-head"><h2>Son işlemler</h2>' +
            (can('audit.read') ? '<a href="#/audit">Tüm kayıtlar</a>' : '') + '</div>' +
            tableHtml('Son denetim kayıtları', ['Zaman', 'Kişi', 'İşlem', 'Hedef'], recent || emptyRow(4, 'Henüz kayıt yok.')) + '</section>'
        );
    }

    /* ---------- Kurumlar ---------- */

    function orgRowHtml(o) {
        return '<tr><th scope="row"><a href="#/orgs/' + escapeHtml(o.id) + '">' + escapeHtml(o.name) + '</a></th>' +
            '<td>' + escapeHtml(o.brand_name || '—') + '</td>' +
            '<td>' + escapeHtml(o.plan_name || o.plan_slug || '—') + '</td>' +
            '<td>' + seatBar(o.seats_used, o.seat_limit) + '</td>' +
            '<td>' + statusBadge(o.status) + '</td>' +
            '<td>' + escapeHtml(o.contract_end ? fmtDate(o.contract_end) : 'Süresiz') + '</td>' +
            '<td>' + effBadge(o.is_effective) + '</td></tr>';
    }

    function renderOrgs(seq) {
        setTitle('Kurumlar');
        var f = state.filters.orgs;
        setView(
            '<section class="section">' +
            '<div class="toolbar">' +
            '<form class="filter-form" data-form="orgFilter" role="search" aria-label="Kurum arama ve filtreleme">' +
            '<div class="field"><label for="orgQ">Ara</label><input type="search" id="orgQ" name="q" value="' + escapeHtml(f.q) + '" maxlength="100" placeholder="Kurum adı veya alan adı" autocomplete="off"></div>' +
            '<div class="field"><label for="orgStatus">Durum</label><select id="orgStatus" name="status">' + selectOptions([['', 'Tümü']].concat(STATUS_OPTIONS), f.status) + '</select></div>' +
            '<button type="submit" class="btn btn-secondary"><i class="fas fa-filter" aria-hidden="true"></i> Filtrele</button>' +
            '</form>' +
            (can('orgs.write') ? '<button type="button" class="btn btn-primary" data-act="org-new"><i class="fas fa-plus" aria-hidden="true"></i> Yeni kurum</button>' : '') +
            '</div>' +
            '<div id="resultsArea" tabindex="-1" aria-live="polite"></div>' +
            '</section>'
        );
        return loadOrgResults();
    }

    function loadOrgResults() {
        return inResults(async function () {
            var f = state.filters.orgs;
            var d = await api('GET', API + '/organizations' + buildQuery({ q: f.q, status: f.status }));
            var rows = listOf(d, ['items', 'organizations']);
            return tableHtml('Kurum listesi', ['Kurum', 'Marka', 'Plan', 'Koltuk', 'Durum', 'Sözleşme bitişi', 'Geçerlilik'],
                rows.map(orgRowHtml).join('') || emptyRow(7, 'Kayıt bulunamadı.'));
        });
    }

    FORMS.orgFilter = function (form) {
        var f = state.filters.orgs;
        f.q = (form.querySelector('[name="q"]').value || '').trim();
        f.status = form.querySelector('[name="status"]').value;
        loadOrgResults();
    };

    function orgFieldDefs(org, isCreate) {
        var o = org || {};
        var brands = state.refs.brands || [];
        var plans = state.refs.plans || [];
        var defs = [
            { name: 'name', label: 'Kurum adı', type: 'text', required: true, maxlength: 200, wide: true, value: o.name || '' },
            { name: 'brand_id', label: 'Marka', type: 'select', required: true,
                options: [{ value: '', label: 'Marka seçin…' }].concat(brands.map(function (b) { return { value: String(b.id), label: b.name }; })),
                value: o.brand_id != null ? String(o.brand_id) : '' },
            { name: 'plan_slug', label: 'Plan', type: 'select', required: true,
                options: plans.map(function (p) { return { value: p.slug, label: p.name || p.slug }; }),
                value: o.plan_slug || (plans[0] ? plans[0].slug : '') },
            { name: 'seat_limit', label: 'Koltuk sayısı', type: 'number', required: true, min: 0, max: 100000,
                value: o.seat_limit != null ? o.seat_limit : (isCreate ? 5 : ''), help: 'Kurumun kullanabileceği en fazla kullanıcı sayısı.' },
            { name: 'status', label: 'Durum', type: 'select', options: pairOpts(STATUS_OPTIONS), value: o.status || 'active' },
            { name: 'billing_type', label: 'Ödeme türü', type: 'select', options: pairOpts(BILLING_OPTIONS), value: o.billing_type || 'contract' },
            { name: 'contract_start', label: 'Sözleşme başlangıcı', type: 'date', value: toDateInput(o.contract_start) },
            { name: 'contract_end', label: 'Sözleşme bitişi', type: 'date', value: toDateInput(o.contract_end), help: 'Boş bırakılırsa süresiz. Bu tarih dahil geçerlidir.' },
            { name: 'contract_ref', label: 'Sözleşme / referans no', type: 'text', maxlength: 100, value: o.contract_ref || '' },
            { name: 'contact_name', label: 'Yetkili kişi', type: 'text', maxlength: 200, value: o.contact_name || '' },
            { name: 'contact_email', label: 'Yetkili e-posta', type: 'email', maxlength: 254, value: o.contact_email || '' },
            { name: 'auto_join', label: 'Alan adı eşleşen e-postalar davet kodsuz katılabilsin', type: 'checkbox', wide: true,
                value: o.auto_join != null ? !!o.auto_join : true }
        ];
        if (isCreate) {
            defs.push({ name: 'domains', label: 'Kurum alan adları', type: 'text', wide: true, maxlength: 600,
                placeholder: 'deere.com, johndeere.com', help: 'Virgülle ayırın. Genel e-posta sağlayıcıları (gmail.com vb.) kabul edilmez.' });
        }
        defs.push({ name: 'notes', label: 'Notlar', type: 'textarea', maxlength: 2000, wide: true, value: o.notes || '' });
        return defs;
    }

    function orgPayload(v, isCreate) {
        var p = {
            name: v.name,
            brand_id: Number(v.brand_id),
            plan_slug: v.plan_slug,
            seat_limit: Number(v.seat_limit),
            status: v.status,
            billing_type: v.billing_type,
            auto_join: !!v.auto_join,
            contract_start: v.contract_start || null,
            contract_end: v.contract_end || null,
            contract_ref: v.contract_ref || null,
            contact_name: v.contact_name || null,
            contact_email: v.contact_email || null,
            notes: v.notes || null
        };
        if (isCreate) {
            p.domains = String(v.domains || '').split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean);
        }
        return p;
    }

    ACTIONS['org-new'] = async function () {
        await Promise.all([ensureRef('brands'), ensureRef('plans')]);
        var defs = orgFieldDefs(null, true);
        var created = null;
        var ok = await openFormDialog({
            title: 'Yeni kurum',
            intro: 'Kurumsal sözleşmeli müşteri oluşturur. Koltuk sayısı, plan ve sözleşme tarihleri buradan belirlenir.',
            fields: defs,
            submitLabel: 'Kurumu oluştur',
            onSubmit: async function (vals) {
                created = await api('POST', API + '/organizations', orgPayload(vals, true));
                return true;
            }
        });
        if (!ok) return;
        toast('ok', 'Kurum oluşturuldu.');
        var id = created && (created.id || (created.organization && created.organization.id));
        if (id) location.hash = '#/orgs/' + id;
        else route();
    };

    /* ---------- Kurum detayı ---------- */

    async function renderOrgDetail(seq, id) {
        if (!/^\d+$/.test(id || '')) throw new Error('Geçersiz kurum kimliği.');
        setTitle('Kurum');
        setView(loadingHtml());
        await Promise.all([ensureRef('brands'), ensureRef('plans'), ensureRef('features')]);
        var org = await api('GET', API + '/organizations/' + id);
        if (seq !== state.seq) return;
        state.org = org || {};
        state.orgId = id;
        renderOrgPage();
    }

    function renderOrgPage() {
        var org = state.org;
        if (!org) return;
        setTitle(org.name || 'Kurum');
        var tabs = '<div class="tabs" role="tablist" aria-label="Kurum bölümleri">' + TAB_DEFS.map(function (t) {
            var sel = state.orgTab === t.key;
            return '<button type="button" role="tab" class="tab" id="tab-' + t.key + '" aria-selected="' + sel + '" aria-controls="orgPanel" tabindex="' + (sel ? '0' : '-1') + '" data-act="org-tab" data-tab="' + t.key + '">' + escapeHtml(t.label) + '</button>';
        }).join('') + '</div>';
        var panel = '<div class="tab-panel" id="orgPanel" role="tabpanel" aria-labelledby="tab-' + state.orgTab + '">' + orgTabHtml(state.orgTab, org) + '</div>';

        setView(
            '<p class="back-link"><a href="#/orgs"><i class="fas fa-arrow-left" aria-hidden="true"></i> Kurumlar</a></p>' +
            '<section class="card org-summary"><h2 class="sr-only">Kurum özeti</h2>' +
            '<div class="org-summary-top">' + statusBadge(org.status) + ' ' + effBadge(org.is_effective) + '</div>' +
            '<dl class="facts">' +
            fact('Marka', escapeHtml(org.brand_name || '—')) +
            fact('Plan', escapeHtml(org.plan_name || org.plan_slug || '—')) +
            fact('Koltuk', seatBar(org.seats_used, org.seat_limit)) +
            fact('Sözleşme', contractHtml(org)) +
            fact('Ödeme türü', escapeHtml(BILLING_LABELS[org.billing_type] || '—')) +
            '</dl></section>' +
            tabs + panel
        );
    }

    function orgTabHtml(tab, org) {
        if (tab === 'members') return orgMembersHtml(org);
        if (tab === 'domains') return orgDomainsHtml(org);
        if (tab === 'features') return orgFeaturesHtml(org);
        return orgGeneralHtml(org);
    }

    function orgGeneralHtml(org) {
        if (!can('orgs.write')) {
            return '<section class="section"><h2>Bilgiler ve sözleşme</h2><dl class="facts">' +
                fact('Kurum adı', escapeHtml(org.name || '—')) +
                fact('Marka', escapeHtml(org.brand_name || '—')) +
                fact('İletişim', escapeHtml([org.contact_name, org.contact_email].filter(Boolean).join(' · ') || '—')) +
                fact('Sözleşme referansı', escapeHtml(org.contract_ref || '—')) +
                fact('Notlar', escapeHtml(org.notes || '—')) +
                '</dl></section>';
        }
        var btns = '';
        if (org.status !== 'active') btns += '<button type="button" class="btn btn-secondary" data-act="org-status" data-status="active"><i class="fas fa-circle-check" aria-hidden="true"></i> Aktifleştir</button>';
        if (org.status !== 'suspended') btns += '<button type="button" class="btn btn-danger" data-act="org-status" data-status="suspended"><i class="fas fa-ban" aria-hidden="true"></i> Askıya al</button>';
        var defs = orgFieldDefs(org, false);
        return '<section class="section"><h2>Durum</h2>' +
            '<div class="status-actions">' + btns + '</div>' +
            '<p class="field-help">Askıya alınan kurumun üyeleri erişimini kaybeder. Sözleşme bitiş tarihi geçtiğinde erişim otomatik kapanır.</p></section>' +
            '<section class="section"><h2>Bilgiler ve sözleşme</h2>' +
            '<form data-form="orgEdit" class="form-grid" novalidate>' + fieldsHtml(defs, 'oe') +
            '<div class="form-actions"><button type="submit" class="btn btn-primary">Değişiklikleri kaydet</button></div></form></section>';
    }

    ACTIONS['org-status'] = async function (btn) {
        var st = btn.getAttribute('data-status');
        if (st === 'suspended') {
            var go = await confirmDialog('Kurumu askıya al', 'Askıya alınan kurumun üyeleri erişimini kaybeder. Devam edilsin mi?', 'Askıya al', true);
            if (!go) return;
        }
        var vals = defaultsOf(orgFieldDefs(state.org, false));
        vals.status = st;
        if (await action(function () { return api('PUT', API + '/organizations/' + state.orgId, orgPayload(vals, false)); },
            st === 'active' ? 'Kurum aktifleştirildi.' : 'Kurum askıya alındı.')) route();
    };

    FORMS.orgEdit = async function (form) {
        var defs = orgFieldDefs(state.org, false);
        var vals = readForm(form, defs);
        var msg = validateValues(defs, vals);
        if (msg) return toast('err', msg);
        if (await action(function () { return api('PUT', API + '/organizations/' + state.orgId, orgPayload(vals, false)); }, 'Kurum bilgileri kaydedildi.')) route();
    };

    ACTIONS['org-tab'] = function (btn) {
        state.orgTab = btn.getAttribute('data-tab');
        renderOrgPage();
        var t = document.getElementById('tab-' + state.orgTab);
        if (t) t.focus();
    };

    /* Üyeler */

    function orgMembersHtml(org) {
        var canW = can('members.write');
        var members = arr(org.members);
        var invs = arr(org.invitations);
        var h = '';
        if (canW) {
            h += '<section class="section"><h2>Üye ekle</h2>' +
                '<form data-form="orgMemberAdd" class="inline-form" novalidate>' +
                '<div class="field"><label for="memberEmail">E-posta</label><input type="email" id="memberEmail" name="email" required maxlength="254" autocomplete="off" placeholder="ad@sirket.com"></div>' +
                '<div class="field"><label for="memberRole">Kurum rolü</label><select id="memberRole" name="member_role">' + selectOptions(MEMBER_ROLE_OPTIONS, 'member') + '</select></div>' +
                '<button type="submit" class="btn btn-primary">Üye ekle</button></form>' +
                '<p class="field-help">Kullanıcı kayıtlıysa doğrudan kuruma eklenir; değilse bu e-posta için kurum daveti oluşturulur.</p>' +
                '<button type="button" class="btn btn-secondary" data-act="org-link-domain"><i class="fas fa-link" aria-hidden="true"></i> Alan adındaki mevcut kullanıcıları bağla</button>' +
                '</section>';
        }
        var rows = members.map(function (m) {
            var roleCell = canW
                ? '<select data-change="orgMemberRole" data-id="' + escapeHtml(m.id) + '" data-prev="' + escapeHtml(m.member_role) + '" aria-label="Kurum rolü: ' + escapeHtml(m.email) + '">' + selectOptions(MEMBER_ROLE_OPTIONS, m.member_role) + '</select>'
                : escapeHtml(MEMBER_ROLE_OPTIONS.filter(function (o) { return o[0] === m.member_role; }).map(function (o) { return o[1]; })[0] || m.member_role);
            var removeBtn = canW ? '<button type="button" class="btn btn-danger btn-sm" data-act="org-member-remove" data-id="' + escapeHtml(m.id) + '" aria-label="Çıkar: ' + escapeHtml(m.email) + '"><i class="fas fa-user-minus" aria-hidden="true"></i> Çıkar</button>' : '';
            return '<tr><th scope="row">' + escapeHtml(m.email) + '</th>' +
                '<td>' + escapeHtml(m.full_name || '—') + '</td>' +
                '<td>' + roleCell + '</td>' +
                '<td>' + (m.email_verified ? badge('ok', 'Doğrulandı') : badge('warn', 'Doğrulanmadı')) + '</td>' +
                '<td>' + escapeHtml(fmtDateTime(m.last_login)) + '</td>' +
                '<td>' + escapeHtml(JOINED_LABELS[m.joined_via] || m.joined_via || '—') + '</td>' +
                '<td>' + removeBtn + '</td></tr>';
        }).join('');
        h += '<section class="section"><h2>Üyeler (' + fmtNum(members.length) + ')</h2>' +
            tableHtml('Kurum üyeleri', ['E-posta', 'Ad soyad', 'Kurum rolü', 'Doğrulama', 'Son giriş', 'Kaynak', 'İşlem'], rows || emptyRow(7, 'Bu kurumda henüz üye yok.')) + '</section>';
        h += '<section class="section"><h2>Bekleyen davetler (' + fmtNum(invs.length) + ')</h2>' +
            tableHtml('Bekleyen davetler', ['E-posta', 'Kurum rolü', 'Davet tarihi', 'İşlem'],
                invs.map(function (i) {
                    var btn = canW ? '<button type="button" class="btn btn-secondary btn-sm" data-act="org-invite-revoke" data-id="' + escapeHtml(i.id) + '" aria-label="Daveti iptal et: ' + escapeHtml(i.email) + '">İptal et</button>' : '';
                    return '<tr><th scope="row">' + escapeHtml(i.email) + '</th><td>' + escapeHtml(MEMBER_ROLE_OPTIONS.filter(function (o) { return o[0] === i.member_role; }).map(function (o) { return o[1]; })[0] || i.member_role) +
                        '</td><td>' + escapeHtml(fmtDate(i.created_at)) + '</td><td>' + btn + '</td></tr>';
                }).join('') || emptyRow(4, 'Bekleyen davet yok.')) + '</section>';
        return h;
    }

    FORMS.orgMemberAdd = async function (form) {
        var email = (form.querySelector('[name="email"]').value || '').trim();
        var role = form.querySelector('[name="member_role"]').value;
        if (!email) return toast('err', 'E-posta adresi zorunludur.');
        var res = null;
        if (await action(async function () {
            res = await api('POST', API + '/organizations/' + state.orgId + '/members', { email: email, member_role: role });
        }, null)) {
            toast('ok', res && res.result === 'invited'
                ? 'Davet oluşturuldu. Kişi bu e-posta ile kayıt olduğunda kurumunuza katılacak.'
                : 'Kullanıcı kuruma eklendi.');
            route();
        }
    };

    CHANGES.orgMemberRole = async function (sel) {
        var id = sel.getAttribute('data-id');
        var prev = sel.getAttribute('data-prev');
        var ok = await action(function () {
            return api('PUT', API + '/organizations/' + state.orgId + '/members/' + id, { member_role: sel.value });
        }, 'Kurum rolü güncellendi.');
        if (ok) sel.setAttribute('data-prev', sel.value);
        else sel.value = prev;
    };

    ACTIONS['org-member-remove'] = async function (btn) {
        var id = btn.getAttribute('data-id');
        var m = findById(state.org && state.org.members, id);
        var go = await confirmDialog('Üyeyi kurumdan çıkar',
            (m ? m.email : 'Bu kullanıcı') + ' kurumdan çıkarılacak. Kullanıcı hesabı silinmez; koltuk boşalır. Devam edilsin mi?',
            'Çıkar', true);
        if (!go) return;
        if (await action(function () { return api('DELETE', API + '/organizations/' + state.orgId + '/members/' + id); }, 'Üye kurumdan çıkarıldı.')) route();
    };

    ACTIONS['org-invite-revoke'] = async function (btn) {
        var id = btn.getAttribute('data-id');
        if (await action(function () { return api('DELETE', API + '/organizations/' + state.orgId + '/invitations/' + id); }, 'Davet iptal edildi.')) route();
    };

    ACTIONS['org-link-domain'] = async function () {
        var res = null;
        var ok = await action(async function () {
            res = await api('POST', API + '/organizations/' + state.orgId + '/link-domain-users');
        }, null);
        if (!ok) return;
        var linked = Number(res && res.linked) || 0;
        var skipped = Number(res && res.skipped_no_seat) || 0;
        toast('ok', fmtNum(linked) + ' kullanıcı kuruma bağlandı' + (skipped ? '; koltuk yetersizliği nedeniyle ' + fmtNum(skipped) + ' kullanıcı bağlanamadı.' : '.'));
        route();
    };

    /* Alan adları */

    function orgDomainsHtml(org) {
        var canW = can('orgs.write');
        var doms = arr(org.domains).map(function (d) { return typeof d === 'string' ? { id: null, domain: d } : d; });
        var rows = doms.map(function (d) {
            var btn = canW && d.id != null
                ? '<button type="button" class="btn btn-danger btn-sm" data-act="org-domain-remove" data-id="' + escapeHtml(d.id) + '" aria-label="Kaldır: ' + escapeHtml(d.domain) + '"><i class="fas fa-trash-can" aria-hidden="true"></i> Kaldır</button>'
                : '';
            return '<tr><th scope="row">' + escapeHtml(d.domain) + '</th><td>' + btn + '</td></tr>';
        }).join('');
        var form = canW
            ? '<section class="section"><h2>Alan adı ekle</h2>' +
              '<form data-form="orgDomainAdd" class="inline-form" novalidate>' +
              '<div class="field"><label for="domainInput">Alan adı</label><input type="text" id="domainInput" name="domain" required maxlength="253" placeholder="ornek.com" autocomplete="off" aria-describedby="domainHelp"></div>' +
              '<button type="submit" class="btn btn-primary">Alan adı ekle</button></form>' +
              '<p class="field-help" id="domainHelp">Yalnızca kurumsal alan adları. Genel e-posta sağlayıcıları (gmail.com, outlook.com vb.) kabul edilmez. Bir alan adı yalnızca bir kuruma bağlanabilir.</p></section>'
            : '';
        return form + '<section class="section"><h2>Alan adları (' + fmtNum(doms.length) + ')</h2>' +
            tableHtml('Kurum alan adları', ['Alan adı', 'İşlem'], rows || emptyRow(2, 'Alan adı tanımlı değil.')) + '</section>';
    }

    FORMS.orgDomainAdd = async function (form) {
        var domain = (form.querySelector('[name="domain"]').value || '').trim();
        if (!domain) return toast('err', 'Alan adı girin.');
        if (await action(function () { return api('POST', API + '/organizations/' + state.orgId + '/domains', { domain: domain }); }, 'Alan adı eklendi.')) route();
    };

    ACTIONS['org-domain-remove'] = async function (btn) {
        var id = btn.getAttribute('data-id');
        var go = await confirmDialog('Alan adını kaldır', 'Bu alan adı kuruma artık bağlı olmayacak. Devam edilsin mi?', 'Kaldır', true);
        if (!go) return;
        if (await action(function () { return api('DELETE', API + '/organizations/' + state.orgId + '/domains/' + id); }, 'Alan adı kaldırıldı.')) route();
    };

    /* Özellik ve limitler */

    function orgFeaturesHtml(org) {
        var canW = can('orgs.write');
        var plan = planBySlug(org.plan_slug);
        var planKeys = planFeatureKeys(plan);
        var ov = org.feature_overrides || {};
        var add = arr(ov.add);
        var rem = arr(ov.remove);
        var flags = arr(state.refs.features);
        var effKeys = arr(org.effective_features).map(function (k) { return typeof k === 'string' ? k : k.key; });
        var effNames = flags.filter(function (f) { return effKeys.indexOf(f.key) !== -1; }).map(function (f) { return f.name || f.key; });

        var featRows = flags.map(function (f) {
            var base = planKeys.indexOf(f.key) !== -1;
            var checked = base ? rem.indexOf(f.key) === -1 : add.indexOf(f.key) !== -1;
            var note = base
                ? (rem.indexOf(f.key) !== -1 ? 'Plan kapsamında, kurum için kapatıldı' : 'Plan kapsamında')
                : (add.indexOf(f.key) !== -1 ? 'Kuruma özel eklendi' : 'Plan kapsamında değil');
            var globalOff = f.is_enabled === false ? ' <span class="badge badge-warn">Genel olarak kapalı</span>' : '';
            return '<label class="check-item check-feature" for="feat_' + escapeHtml(f.key) + '">' +
                '<input type="checkbox" id="feat_' + escapeHtml(f.key) + '" name="feat" value="' + escapeHtml(f.key) + '"' + (checked ? ' checked' : '') + (canW ? '' : ' disabled') + '> ' +
                '<span class="feat-name">' + escapeHtml(f.name || f.key) + '</span> ' +
                '<span class="note">' + escapeHtml(note) + '</span>' + globalOff + '</label>';
        }).join('');

        var limitOv = org.limit_overrides || {};
        var planLimits = (plan && plan.plan_limits) || {};
        var effLimits = org.effective_limits || {};
        var limitSummary = limitKeys().map(function (k) {
            return fact(LIMIT_LABELS[k] || k, escapeHtml(limitValueLabel(effLimits[k] != null ? effLimits[k] : planLimits[k])));
        }).join('');
        var limitFields = limitKeys().map(function (k) {
            var ov2 = limitOv[k];
            var pv = planLimits[k];
            var ph = 'Plan: ' + limitValueLabel(pv == null ? 0 : pv);
            var hid = 'lim_' + escapeHtml(k) + '_h';
            return '<div class="field"><label for="lim_' + escapeHtml(k) + '">' + escapeHtml(LIMIT_LABELS[k] || k) + '</label>' +
                '<input type="number" inputmode="numeric" step="1" min="-1" id="lim_' + escapeHtml(k) + '" name="lim_' + escapeHtml(k) + '" value="' + (ov2 != null ? escapeHtml(ov2) : '') + '" placeholder="' + escapeHtml(ph) + '"' +
                (canW ? '' : ' disabled') + ' aria-describedby="' + hid + '">' +
                '<p class="field-help" id="' + hid + '">' + (ov2 != null ? 'Kuruma özel değer.' : 'Boş: plan varsayılanı kullanılır.') + ' -1 sınırsız demektir.</p></div>';
        }).join('');

        var form = canW
            ? '<form data-form="orgFeatures" novalidate>' +
              '<fieldset class="fieldset"><legend>Özellikler</legend><p class="field-help">İşaretli özellikler kurumda açıktır. Plan dışı özellikleri ekleyebilir, plan özelliklerini kapatabilirsiniz.</p>' +
              '<div class="check-grid">' + featRows + '</div></fieldset>' +
              '<fieldset class="fieldset"><legend>Limitler</legend><div class="form-grid">' + limitFields + '</div></fieldset>' +
              '<div class="form-actions"><button type="submit" class="btn btn-primary">Özellik ve limitleri kaydet</button></div></form>'
            : '<section class="section"><h2>Özellikler</h2><div class="check-grid">' + featRows + '</div></section>' +
              '<section class="section"><h2>Limitler</h2><div class="form-grid">' + limitFields + '</div></section>';

        return '<section class="section"><h2>Etkin durum</h2>' +
            '<p class="field-help">Kurumda şu an etkin olan özellikler:</p>' +
            '<p>' + (effNames.length ? effNames.map(function (n) { return '<span class="chip">' + escapeHtml(n) + '</span>'; }).join(' ') : '<span class="field-help">Etkin özellik yok.</span>') + '</p>' +
            '<dl class="facts">' + limitSummary + '</dl></section>' +
            '<section class="section"><h2>Özellik ve limit istisnaları</h2>' + form + '</section>';
    }

    FORMS.orgFeatures = async function (form) {
        var org = state.org;
        var flags = arr(state.refs.features);
        if (!flags.length) return toast('err', 'Özellik listesi yüklenemedi. Kaydetmek için sayfayı yenileyin.');
        var planKeys = planFeatureKeys(planBySlug(org.plan_slug));
        var ov = org.feature_overrides || {};
        var prevAdd = arr(ov.add);
        var prevRem = arr(ov.remove);
        var flagKeys = flags.map(function (f) { return f.key; });
        var checked = Array.prototype.map.call(form.querySelectorAll('input[name="feat"]:checked'), function (i) { return i.value; });
        var add = prevAdd.filter(function (k) { return flagKeys.indexOf(k) === -1; });
        var remove = prevRem.filter(function (k) { return flagKeys.indexOf(k) === -1; });
        flagKeys.forEach(function (k) {
            var base = planKeys.indexOf(k) !== -1;
            var on = checked.indexOf(k) !== -1;
            if (base && !on) remove.push(k);
            if (!base && on) add.push(k);
        });

        var limit = {};
        var err = null;
        limitKeys().forEach(function (k) {
            var el = form.querySelector('[name="lim_' + k + '"]');
            if (!el) return;
            var raw = String(el.value || '').trim();
            if (raw === '') return;
            var n = Number(raw);
            if (!Number.isInteger(n) || n < -1) {
                err = (LIMIT_LABELS[k] || k) + ' için -1 veya 0 ya da daha büyük bir tam sayı girin.';
                return;
            }
            limit[k] = n;
        });
        if (err) return toast('err', err);

        if (await action(function () {
            return api('PUT', API + '/organizations/' + state.orgId, {
                feature_overrides: { add: uniq(add), remove: uniq(remove) },
                limit_overrides: limit
            });
        }, 'Özellik ve limitler kaydedildi.')) route();
    };

    /* ---------- Kullanıcılar ---------- */

    var USER_STATUS_OPTIONS = [['', 'Tümü'], ['active', 'Aktif'], ['inactive', 'Pasif']];
    var USER_KIND_OPTIONS = [['', 'Tümü'], ['customer', 'Müşteri'], ['staff', 'Ekip']];

    function renderUsers(seq) {
        setTitle('Kullanıcılar');
        var f = state.filters.users;
        setView(
            '<section class="section">' +
            '<div class="toolbar"><form class="filter-form" data-form="usersFilter" role="search" aria-label="Kullanıcı arama ve filtreleme">' +
            '<div class="field"><label for="usrQ">Ara</label><input type="search" id="usrQ" name="q" value="' + escapeHtml(f.q) + '" maxlength="100" placeholder="E-posta veya ad" autocomplete="off"></div>' +
            '<div class="field"><label for="usrStatus">Hesap durumu</label><select id="usrStatus" name="status">' + selectOptions(USER_STATUS_OPTIONS, f.status) + '</select></div>' +
            '<div class="field"><label for="usrKind">Hesap türü</label><select id="usrKind" name="kind">' + selectOptions(USER_KIND_OPTIONS, f.kind) + '</select></div>' +
            '<button type="submit" class="btn btn-secondary"><i class="fas fa-filter" aria-hidden="true"></i> Filtrele</button>' +
            '</form></div>' +
            '<div id="resultsArea" tabindex="-1" aria-live="polite"></div>' +
            '</section>'
        );
        return loadUsers();
    }

    function loadUsers() {
        return inResults(async function () {
            var f = state.filters.users;
            var d = await api('GET', API + '/users' + buildQuery({ q: f.q, status: f.status, kind: f.kind, page: f.page }));
            var items = listOf(d, ['items', 'users']);
            var total = Number(d && d.total) || 0;
            var rows = items.map(function (u) {
                var tur = u.role === 'admin' ? 'Ekip: ' + roleName(u.staff_role) : 'Müşteri';
                return '<tr><th scope="row"><a href="#/users/' + escapeHtml(u.id) + '">' + escapeHtml(u.email) + '</a></th>' +
                    '<td>' + escapeHtml(u.full_name || '—') + '</td>' +
                    '<td>' + escapeHtml(tur) + '</td>' +
                    '<td>' + escapeHtml(u.organization_name || '—') + '</td>' +
                    '<td>' + escapeHtml(u.plan_slug || '—') + '</td>' +
                    '<td>' + (u.is_active ? badge('ok', 'Aktif') : badge('muted', 'Pasif')) + '</td>' +
                    '<td>' + (u.email_verified ? badge('ok', 'Doğrulandı') : badge('warn', 'Doğrulanmadı')) + '</td>' +
                    '<td>' + escapeHtml(fmtDateTime(u.last_login)) + '</td></tr>';
            }).join('');
            return tableHtml('Kullanıcı listesi', ['E-posta', 'Ad soyad', 'Tür', 'Kurum', 'Plan', 'Durum', 'E-posta doğrulama', 'Son giriş'],
                rows || emptyRow(8, 'Kayıt bulunamadı.')) + pagerHtml('users', f.page, total);
        });
    }

    FORMS.usersFilter = function (form) {
        var f = state.filters.users;
        f.q = (form.querySelector('[name="q"]').value || '').trim();
        f.status = form.querySelector('[name="status"]').value;
        f.kind = form.querySelector('[name="kind"]').value;
        f.page = 1;
        loadUsers();
    };

    async function renderUserDetail(seq, id) {
        if (!/^\d+$/.test(id || '')) throw new Error('Geçersiz kullanıcı kimliği.');
        setView(loadingHtml());
        var d = await api('GET', API + '/users/' + id);
        if (seq !== state.seq) return;
        var u = (d && d.user) || d || {};
        var org = d && d.organization;
        var subs = listOf(d, ['subscriptions']);
        var events = listOf(d, ['auth_events', 'auth_audit', 'events']);
        state.userDetail = u;
        setTitle(u.full_name || u.email || 'Kullanıcı');

        var isSelf = myId() != null && Number(u.id) === myId();
        var locked = !!u.is_superuser || isSelf;
        var canW = can('users.write');
        var kind = u.role === 'admin' ? 'Ekip: ' + roleName(u.staff_role) : 'Müşteri';

        var actions = '';
        if (canW) {
            actions += u.is_active
                ? '<button type="button" class="btn btn-danger" data-act="user-status" data-next="0"' + (locked ? ' disabled' : '') + '><i class="fas fa-user-lock" aria-hidden="true"></i> Pasifleştir</button>'
                : '<button type="button" class="btn btn-secondary" data-act="user-status" data-next="1"' + (locked ? ' disabled' : '') + '><i class="fas fa-user-check" aria-hidden="true"></i> Aktifleştir</button>';
            actions += ' <button type="button" class="btn btn-primary" data-act="user-sub"><i class="fas fa-id-card" aria-hidden="true"></i> Elle abonelik tanımla</button>';
        }
        // Yalnızca üst yönetici: doğrulama e-postası ulaşmayan kişinin e-postasını elle doğrulanmış işaretler.
        var canVerify = isSuper() && canW && !u.email_verified;
        if (canVerify) {
            actions += ' <button type="button" class="btn btn-secondary" data-act="user-verify-email"><i class="fas fa-envelope-circle-check" aria-hidden="true"></i> E-postayı doğrulanmış işaretle</button>';
        }
        var mailOff = state.me && state.me.mail_configured === false;

        var subRows = subs.map(function (s) {
            return '<tr><td>' + escapeHtml(s.plan_name || s.plan_slug || '—') + '</td>' +
                '<td>' + escapeHtml(s.status || '—') + '</td>' +
                '<td>' + escapeHtml(fmtDate(s.current_period_start)) + '</td>' +
                '<td>' + escapeHtml(fmtDate(s.current_period_end)) + '</td>' +
                '<td>' + escapeHtml(s.provider === 'manual' ? 'Elle tanımlandı' : (s.provider || '—')) + '</td></tr>';
        }).join('');

        var evRows = events.map(function (e) {
            var outcome = e.success === true ? badge('ok', 'Başarılı') : (e.success === false ? badge('danger', 'Başarısız') : '—');
            return '<tr><td>' + escapeHtml(fmtDateTime(e.created_at)) + '</td>' +
                '<td>' + escapeHtml(e.event_type || e.event || e.action || '—') + '</td>' +
                '<td>' + outcome + '</td>' +
                '<td>' + escapeHtml(e.ip_address || e.ip || '—') + '</td></tr>';
        }).join('');

        setView(
            '<p class="back-link"><a href="#/users"><i class="fas fa-arrow-left" aria-hidden="true"></i> Kullanıcılar</a></p>' +
            '<section class="card"><div class="org-summary-top">' + (u.is_active ? badge('ok', 'Aktif') : badge('muted', 'Pasif')) + '</div>' +
            '<dl class="facts">' +
            fact('E-posta', escapeHtml(u.email || '—')) +
            fact('Ad soyad', escapeHtml(u.full_name || '—')) +
            fact('Tür', escapeHtml(kind)) +
            fact('Marka', escapeHtml(u.brand_name || '—')) +
            fact('E-posta doğrulama', u.email_verified ? badge('ok', 'Doğrulandı') : badge('warn', 'Doğrulanmadı')) +
            fact('Kayıt tarihi', escapeHtml(fmtDateTime(u.created_at))) +
            fact('Son giriş', escapeHtml(fmtDateTime(u.last_login))) +
            '</dl>' +
            (locked ? '<p class="field-help">Süper yönetici ve kendi hesabınız pasifleştirilemez.</p>' : '') +
            (!u.email_verified && mailOff ? mailOffCalloutHtml() : '') +
            (actions ? '<div class="status-actions">' + actions + '</div>' : '') +
            '</section>' +
            '<section class="section"><h2>Kurum</h2>' +
            (org
                ? '<dl class="facts">' + fact('Kurum', '<a href="#/orgs/' + escapeHtml(org.id) + '">' + escapeHtml(org.name) + '</a>') +
                  fact('Kurum rolü', escapeHtml(MEMBER_ROLE_OPTIONS.filter(function (o) { return o[0] === org.member_role; }).map(function (o) { return o[1]; })[0] || org.member_role || '—')) + '</dl>'
                : '<p class="field-help">Bir kuruma bağlı değil.</p>') + '</section>' +
            '<section class="section"><h2>Abonelikler (son 10)</h2>' +
            tableHtml('Abonelikler', ['Plan', 'Durum', 'Dönem başlangıcı', 'Dönem bitişi', 'Kaynak'], subRows || emptyRow(5, 'Abonelik kaydı yok.')) + '</section>' +
            '<section class="section"><h2>Son oturum olayları (son 20)</h2>' +
            tableHtml('Oturum olayları', ['Zaman', 'Olay', 'Sonuç', 'IP'], evRows || emptyRow(4, 'Olay kaydı yok.')) + '</section>'
        );
    }

    ACTIONS['user-status'] = async function (btn) {
        var u = state.userDetail;
        if (!u) return;
        var next = btn.getAttribute('data-next') === '1';
        var go = await confirmDialog(
            next ? 'Kullanıcıyı aktifleştir' : 'Kullanıcıyı pasifleştir',
            next ? 'Kullanıcı yeniden giriş yapabilecek.' : 'Kullanıcı pasifleştirilir ve giriş yapamaz hale gelir. Devam edilsin mi?',
            next ? 'Aktifleştir' : 'Pasifleştir', !next);
        if (!go) return;
        if (await action(function () { return api('POST', API + '/users/' + u.id + '/status', { is_active: next }); },
            next ? 'Kullanıcı aktifleştirildi.' : 'Kullanıcı pasifleştirildi.')) route();
    };

    ACTIONS['user-verify-email'] = async function () {
        var u = state.userDetail;
        if (!u || u.email_verified) return;
        var go = await confirmDialog(
            'E-postayı doğrulanmış işaretle',
            u.email + ' adresinin bu kişiye ait olduğundan eminseniz devam edin. Kişi doğrulama e-postası beklemeden giriş yapabilir ve ekibe eklenebilir. İşlem denetim kaydına yazılır.',
            'Doğrulanmış işaretle', false);
        if (!go) return;
        if (await action(function () { return api('POST', API + '/users/' + u.id + '/verify-email', {}); },
            'E-posta doğrulanmış olarak işaretlendi.')) route();
    };

    ACTIONS['user-sub'] = async function () {
        var u = state.userDetail;
        if (!u) return;
        var plans = await ensureRef('plans');
        var planField = plans.length
            ? { name: 'plan_slug', label: 'Plan', type: 'select', required: true, options: plans.map(function (p) { return { value: p.slug, label: p.name || p.slug }; }), value: plans[0].slug }
            : { name: 'plan_slug', label: 'Plan anahtarı (slug)', type: 'text', required: true, maxlength: 50, help: 'Plan listesi okunamadı; plan anahtarını elle girin.' };
        var defs = [planField,
            { name: 'period_end', label: 'Dönem bitişi', type: 'date', required: true, help: 'Bu tarih dahil geçerlidir.' }];
        var ok = await openFormDialog({
            title: 'Elle abonelik tanımla',
            intro: 'Kartsız abonelik yöneticiler tarafından tanımlanır. Kullanıcının mevcut aktif abonelikleri iptal edilir.',
            fields: defs,
            submitLabel: 'Aboneliği tanımla',
            onSubmit: async function (v) {
                await api('POST', API + '/users/' + u.id + '/subscription', { plan_slug: v.plan_slug, period_end: v.period_end });
                toast('ok', 'Abonelik tanımlandı.');
                return true;
            }
        });
        if (ok) route();
    };

    /* ---------- Denetim kaydı ---------- */

    function renderAudit(seq) {
        setTitle('Denetim Kaydı');
        var f = state.filters.audit;
        setView(
            '<section class="section">' +
            '<div class="toolbar"><form class="filter-form" data-form="auditFilter" role="search" aria-label="Denetim kaydı filtreleme">' +
            '<div class="field"><label for="auditAction">İşlem</label><input type="text" id="auditAction" name="action" value="' + escapeHtml(f.action) + '" maxlength="80" placeholder="ör. org.create" autocomplete="off"></div>' +
            '<div class="field"><label for="auditActor">Kişi</label><input type="text" id="auditActor" name="actor" value="' + escapeHtml(f.actor) + '" maxlength="100" placeholder="E-posta veya kullanıcı no" autocomplete="off"></div>' +
            '<button type="submit" class="btn btn-secondary"><i class="fas fa-filter" aria-hidden="true"></i> Filtrele</button>' +
            '</form></div>' +
            '<div id="resultsArea" tabindex="-1" aria-live="polite"></div>' +
            '</section>'
        );
        return loadAudit();
    }

    function loadAudit() {
        return inResults(async function () {
            var f = state.filters.audit;
            var d = await api('GET', API + '/audit' + buildQuery({ action: f.action, actor: f.actor, page: f.page }));
            var items = listOf(d, ['items', 'rows']);
            var total = Number(d && d.total) || items.length;
            var rows = items.map(function (r) {
                var who = r.actor_email || (r.actor_user_id ? 'Kullanıcı #' + r.actor_user_id : 'Sistem');
                var target = [r.target_type, r.target_id != null ? '#' + r.target_id : ''].filter(Boolean).join(' ');
                var json = JSON.stringify(r.details == null ? {} : r.details, null, 2);
                return '<tr><td>' + escapeHtml(fmtDateTime(r.created_at)) + '</td>' +
                    '<td>' + escapeHtml(who) + '</td>' +
                    '<td><code>' + escapeHtml(r.action) + '</code></td>' +
                    '<td>' + escapeHtml(target || '—') + '</td>' +
                    '<td><details class="json-details"><summary>Ayrıntıyı göster</summary><pre>' + escapeHtml(json) + '</pre></details></td></tr>';
            }).join('');
            return tableHtml('Denetim kayıtları', ['Zaman', 'Kişi', 'İşlem', 'Hedef', 'Ayrıntı'], rows || emptyRow(5, 'Kayıt bulunamadı.')) +
                pagerHtml('audit', f.page, total);
        });
    }

    FORMS.auditFilter = function (form) {
        var f = state.filters.audit;
        f.action = (form.querySelector('[name="action"]').value || '').trim();
        f.actor = (form.querySelector('[name="actor"]').value || '').trim();
        f.page = 1;
        loadAudit();
    };

    /* ---------- Ekip & Roller ---------- */

    function roleOptionsHtml(roles, selected) {
        return roles.filter(function (r) {
            return isSuper() || r.key !== 'super_admin' || r.key === selected;
        }).map(function (r) {
            return '<option value="' + escapeHtml(r.key) + '"' + (r.key === selected ? ' selected' : '') + '>' + escapeHtml(r.name || r.key) + '</option>';
        }).join('');
    }

    function renderStaffRow(s, roles) {
        var protectedRow = !!s.is_superuser || (myId() != null && Number(s.id) === myId());
        var effRole = s.effective_staff_role || s.staff_role || 'super_admin';
        var superTarget = effRole === 'super_admin';
        var editable = can('staff.manage') && !protectedRow && (isSuper() || !superTarget);
        var sel = '<select data-change="staffRole" data-id="' + escapeHtml(s.id) + '" data-prev="' + escapeHtml(s.staff_role || '') + '" aria-label="Rol: ' + escapeHtml(s.email) + '"' + (editable ? '' : ' disabled') + '>' +
            roleOptionsHtml(roles, effRole) + '</select>';
        var rem = editable
            ? '<button type="button" class="btn btn-danger btn-sm" data-act="staff-remove" data-id="' + escapeHtml(s.id) + '" aria-label="Kaldır: ' + escapeHtml(s.email) + '"><i class="fas fa-user-minus" aria-hidden="true"></i> Kaldır</button>'
            : '';
        return '<tr><th scope="row">' + escapeHtml(s.email) + '</th>' +
            '<td>' + escapeHtml(s.full_name || '—') + '</td>' +
            '<td>' + sel + '</td>' +
            '<td>' + (s.is_active ? badge('ok', 'Aktif') : badge('muted', 'Pasif')) + '</td>' +
            '<td>' + rem + '</td></tr>';
    }

    function matrixHtml(roles, catalog) {
        if (!roles.length || !catalog.length) return '<p class="field-help">Yetki kataloğu veya rol bulunamadı.</p>';
        var head = '<tr><th scope="col">Yetki</th>' + roles.map(function (r) {
            return '<th scope="col">' + escapeHtml(r.name || r.key) + '<br><code>' + escapeHtml(r.key) + '</code></th>';
        }).join('') + '</tr>';
        var body = catalog.map(function (p) {
            return '<tr><th scope="row">' + escapeHtml(p.name || p.key) + '<span class="feat-desc">' + escapeHtml(p.description || '') + '</span></th>' +
                roles.map(function (r) {
                    var has = rolePerms(r).indexOf(p.key) !== -1;
                    if (isSuper() && r.key !== 'super_admin') {
                        return '<td><input type="checkbox" data-change="rolePerm" data-role="' + escapeHtml(r.key) + '" value="' + escapeHtml(p.key) + '"' + (has ? ' checked' : '') +
                            ' aria-label="' + escapeHtml((r.name || r.key) + ': ' + (p.name || p.key)) + '"></td>';
                    }
                    return has
                        ? '<td><span class="yes"><i class="fas fa-check" aria-hidden="true"></i><span class="sr-only">Var</span></span></td>'
                        : '<td><span class="no" aria-hidden="true">—</span><span class="sr-only">Yok</span></td>';
                }).join('') + '</tr>';
        }).join('');
        return '<div class="table-wrap" tabindex="0"><table class="data-table matrix"><caption class="sr-only">Rol yetki matrisi</caption>' +
            '<thead>' + head + '</thead><tbody>' + body + '</tbody></table></div>';
    }

    async function renderStaff(seq) {
        setTitle('Ekip & Roller');
        setView(loadingHtml('Ekip ve roller yükleniyor…'));
        state.refs.roles = null;
        var results = await Promise.all([api('GET', API + '/staff'), ensureRoles()]);
        if (seq !== state.seq) return;
        var staff = listOf(results[0], ['items', 'staff']);
        var roles = results[1];
        var catalog = arr(state.refs.catalog);

        var roleRows = roles.map(function (r) {
            var n = rolePerms(r).length;
            var del = isSuper() && !r.is_system
                ? '<button type="button" class="btn btn-danger btn-sm" data-act="role-delete" data-key="' + escapeHtml(r.key) + '" aria-label="Sil: ' + escapeHtml(r.name || r.key) + '"><i class="fas fa-trash-can" aria-hidden="true"></i> Sil</button>'
                : '';
            return '<tr><th scope="row">' + escapeHtml(r.name || r.key) + '</th><td><code>' + escapeHtml(r.key) + '</code></td>' +
                '<td>' + escapeHtml(r.description || '—') + '</td>' +
                '<td>' + (r.is_system ? badge('info', 'Sistem') : badge('muted', 'Özel')) + '</td>' +
                '<td>' + fmtNum(n) + '</td><td>' + del + '</td></tr>';
        }).join('');

        var staffRows = staff.map(function (s) { return renderStaffRow(s, roles); }).join('');

        setView(
            '<section class="section"><h2>Ekip üyeleri</h2>' +
            '<div class="toolbar"><p class="field-help">Ekip üyesi olarak eklenecek kişinin önce kayıt olup e-postasını doğrulamış olması gerekir.</p>' +
            (can('staff.manage') ? '<button type="button" class="btn btn-primary" data-act="staff-add"><i class="fas fa-user-plus" aria-hidden="true"></i> Ekip üyesi ekle</button>' : '') +
            '</div>' +
            tableHtml('Ekip üyeleri', ['E-posta', 'Ad soyad', 'Rol', 'Durum', 'İşlem'], staffRows || emptyRow(5, 'Ekip üyesi yok.')) + '</section>' +
            '<section class="section"><h2>Roller</h2>' +
            '<div class="toolbar"><p class="field-help">' + (isSuper()
                ? 'Yetki kutularını işaretleyerek rol yetkilerini değiştirebilirsiniz. Süper yönetici rolü değiştirilemez.'
                : 'Rol yetkilerini yalnızca süper yönetici değiştirebilir.') + '</p>' +
            (isSuper() ? '<button type="button" class="btn btn-primary" data-act="role-new"><i class="fas fa-plus" aria-hidden="true"></i> Yeni rol</button>' : '') +
            '</div>' +
            tableHtml('Roller', ['Ad', 'Anahtar', 'Açıklama', 'Tür', 'Yetki sayısı', 'İşlem'], roleRows || emptyRow(6, 'Rol yok.')) + '</section>' +
            '<section class="section"><h2>Yetki matrisi</h2>' + matrixHtml(roles, catalog) + '</section>'
        );
    }

    ACTIONS['staff-add'] = async function () {
        var roles = await ensureRoles();
        var defs = [
            { name: 'email', label: 'E-posta', type: 'email', required: true, maxlength: 254, help: 'Kişi önce kayıt olmalı ve e-postasını doğrulamış olmalıdır.' },
            { name: 'staff_role', label: 'Rol', type: 'select', required: true,
                options: roles.filter(function (r) { return isSuper() || r.key !== 'super_admin'; }).map(function (r) { return { value: r.key, label: r.name || r.key }; }),
                value: 'viewer' }
        ];
        var ok = await openFormDialog({
            title: 'Ekip üyesi ekle',
            intro: 'Kayıtlı ve e-postası doğrulanmış bir kullanıcıya ekip rolü verilir.',
            fields: defs,
            submitLabel: 'Ekip üyesi ekle',
            onSubmit: async function (v) {
                await api('POST', API + '/staff', { email: v.email.toLowerCase(), staff_role: v.staff_role });
                toast('ok', 'Ekip üyesi eklendi.');
                return true;
            }
        });
        if (ok) route();
    };

    CHANGES.staffRole = async function (sel) {
        var id = sel.getAttribute('data-id');
        var prev = sel.getAttribute('data-prev');
        var ok = await action(function () {
            return api('PUT', API + '/staff/' + id, { staff_role: sel.value });
        }, 'Rol güncellendi.');
        if (ok) sel.setAttribute('data-prev', sel.value);
        else sel.value = prev;
    };

    ACTIONS['staff-remove'] = async function (btn) {
        var id = btn.getAttribute('data-id');
        var go = await confirmDialog('Ekip üyesini kaldır', 'Bu kişinin ekip yetkisi kaldırılır. Müşteri hesabı silinmez. Devam edilsin mi?', 'Kaldır', true);
        if (!go) return;
        if (await action(function () { return api('DELETE', API + '/staff/' + id); }, 'Ekip üyesi kaldırıldı.')) route();
    };

    CHANGES.rolePerm = async function (cb) {
        var key = cb.getAttribute('data-role');
        var perms = Array.prototype.map.call(document.querySelectorAll('input[data-role="' + key + '"]:checked'), function (i) { return i.value; });
        var ok = await action(function () {
            return api('PUT', API + '/roles/' + encodeURIComponent(key), { permissions: perms });
        }, 'Rol yetkileri güncellendi.');
        if (ok) {
            var role = arr(state.refs.roles).filter(function (r) { return r.key === key; })[0];
            if (role) role.permissions = perms;
        } else {
            cb.checked = !cb.checked;
        }
    };

    ACTIONS['role-new'] = async function () {
        var catalog = arr(state.refs.catalog);
        var defs = [
            { name: 'key', label: 'Anahtar', type: 'text', required: true, maxlength: 50, placeholder: 'ornek_rol',
                help: 'Küçük harfle başlamalı; yalnızca küçük harf, rakam ve alt çizgi içermeli (2-50 karakter).' },
            { name: 'name', label: 'Ad', type: 'text', required: true, maxlength: 100, placeholder: 'Örnek Rol' },
            { name: 'description', label: 'Açıklama', type: 'textarea', maxlength: 500, wide: true },
            { name: 'permissions', label: 'Yetkiler', type: 'checks', wide: true, value: [],
                options: catalog.map(function (p) { return { value: p.key, label: p.name || p.key }; }) }
        ];
        var ok = await openFormDialog({
            title: 'Yeni rol',
            intro: 'Özel rol yalnızca süper yönetici tarafından oluşturulabilir.',
            fields: defs,
            submitLabel: 'Rolü oluştur',
            onSubmit: async function (v) {
                if (!ROLE_KEY_RE.test(v.key)) throw new Error('Anahtar küçük harfle başlamalı; yalnızca küçük harf, rakam ve alt çizgi içermeli.');
                await api('POST', API + '/roles', { key: v.key, name: v.name, description: v.description || null, permissions: v.permissions });
                toast('ok', 'Rol oluşturuldu.');
                return true;
            }
        });
        if (ok) {
            state.refs.roles = null;
            route();
        }
    };

    ACTIONS['role-delete'] = async function (btn) {
        var key = btn.getAttribute('data-key');
        var go = await confirmDialog('Rolü sil', '"' + key + '" rolü silinecek. Bu rolü kullanan ekip üyesi varsa işlem reddedilir.', 'Sil', true);
        if (!go) return;
        if (await action(function () { return api('DELETE', API + '/roles/' + encodeURIComponent(key)); }, 'Rol silindi.')) {
            state.refs.roles = null;
            route();
        }
    };

    /* ---------- Özellikler ---------- */

    async function renderFeatures(seq) {
        setTitle('Özellikler');
        setView(loadingHtml());
        state.refs.features = null;
        await Promise.all([ensureRef('features'), ensureRef('plans')]);
        if (seq !== state.seq) return;
        var canToggle = can('features.manage');
        var rows = arr(state.refs.features).map(function (f) {
            var on = f.is_enabled !== false;
            var plans = arr(f.plans).map(function (p) {
                return typeof p === 'string' ? planName(p) : (p.name || p.slug || '');
            }).filter(Boolean);
            var label = f.name || f.key;
            var ctrl = canToggle
                ? '<button type="button" class="switch" role="switch" aria-checked="' + (on ? 'true' : 'false') + '" aria-label="' + escapeHtml(label) + '" data-act="feature-toggle" data-key="' + escapeHtml(f.key) + '"><span class="switch-knob" aria-hidden="true"></span></button>'
                : '';
            return '<tr><th scope="row"><span class="feat-title">' + escapeHtml(label) + '</span>' +
                (f.description ? '<span class="feat-desc">' + escapeHtml(f.description) + '</span>' : '') +
                '<code>' + escapeHtml(f.key) + '</code></th>' +
                '<td>' + escapeHtml(plans.length ? plans.join(', ') : '—') + '</td>' +
                '<td><div class="switch-row">' + ctrl + '<span class="switch-text">' + (on ? 'Açık' : 'Kapalı') + '</span></div></td></tr>';
        }).join('');
        setView(
            '<div class="callout callout-warn" role="note"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>' +
            '<p><strong>Dikkat:</strong> Kapatılan özellik yöneticiler dışında tüm müşterilere anında kapanır.</p></div>' +
            tableHtml('Özellik bayrakları', ['Özellik', 'Planlar', 'Durum'], rows || emptyRow(3, 'Özellik bulunamadı.'))
        );
    }

    ACTIONS['feature-toggle'] = async function (btn) {
        var key = btn.getAttribute('data-key');
        var next = btn.getAttribute('aria-checked') !== 'true';
        var flag = arr(state.refs.features).filter(function (f) { return f.key === key; })[0];
        var label = flag ? (flag.name || key) : key;
        if (!next) {
            var go = await confirmDialog('Özelliği kapat',
                '"' + label + '" özelliğini kapatmak üzeresiniz. Kapatılan özellik yöneticiler dışında tüm müşterilere anında kapanır.',
                'Kapat', true);
            if (!go) return;
        }
        if (await action(function () {
            return api('PUT', API + '/features/' + encodeURIComponent(key), { is_enabled: next });
        }, next ? 'Özellik açıldı.' : 'Özellik kapatıldı.')) route();
    };

    /* ---------- Yapay Zekâ Araçları ---------- */

    var AI_STT_OPTIONS = [['browser', 'Tarayıcı (ücretsiz, Chrome/Edge/Safari)'], ['openai', 'OpenAI ses tanıma (tüm tarayıcılar, ücretli)']];
    var AI_TTS_OPTIONS = [['browser', 'Tarayıcı sesi (ücretsiz)'], ['openai', 'OpenAI doğal ses (ücretli)'], ['minimax', 'MiniMax doğal ses (ücretli)'],
        ['gemini', 'Google Gemini doğal ses (ücretli)']];
    var AI_GM_MODEL_LABELS = {
        'gemini-3.8-flash-tts': 'gemini-3.8-flash-tts (önerilen)',
        'gemini-3.8-flash-lite-tts': 'gemini-3.8-flash-lite-tts (daha hızlı, daha ucuz)',
        'gemini-2.5-pro-preview-tts': 'gemini-2.5-pro-preview-tts (önceki sürüm)'
    };
    var AI_GM_VOICE_NOTES = { Sulafat: 'sıcak', Achird: 'samimi', Kore: 'kararlı', Aoede: 'ferah', Leda: 'genç', Despina: 'yumuşak', Charon: 'bilgilendirici', Puck: 'neşeli', Fenrir: 'heyecanlı', Orus: 'kararlı', Zephyr: 'parlak', Gacrux: 'olgun', Achernar: 'yumuşak', Iapetus: 'net', Erinome: 'net', Algieba: 'akıcı', Schedar: 'dengeli', Vindemiatrix: 'nazik', Sadachbia: 'canlı', Umbriel: 'rahat', Callirrhoe: 'rahat', Autonoe: 'parlak', Enceladus: 'nefesli', Algenib: 'boğuk', Rasalgethi: 'bilgilendirici', Laomedeia: 'neşeli', Alnilam: 'kararlı', Pulcherrima: 'açık sözlü', Zubenelgenubi: 'gündelik', Sadaltager: 'bilgili' };
    var AI_GM_FEMALE = { Sulafat: 1, Kore: 1, Aoede: 1, Leda: 1, Despina: 1, Callirrhoe: 1, Autonoe: 1, Erinome: 1, Laomedeia: 1, Achernar: 1, Gacrux: 1, Pulcherrima: 1, Vindemiatrix: 1, Zephyr: 1 };
    var AI_GM_PACES = [['normal', 'Normal'], ['slow', 'Yavaş ve net'], ['fast', 'Biraz hızlı']];
    var AI_MM_MODEL_LABELS = {
        'speech-2.8-turbo': 'speech-2.8-turbo (hızlı, daha ucuz)',
        'speech-2.8-hd': 'speech-2.8-hd (en yüksek kalite)',
        'speech-2.6-turbo': 'speech-2.6-turbo (önceki sürüm)',
        'speech-2.6-hd': 'speech-2.6-hd (önceki sürüm)'
    };
    var AI_MM_LANGS = [['tr', 'Türkçe'], ['en', 'İngilizce'], ['zh', 'Çince']];
    var AI_MM_REGIONS = [['global', 'Uluslararası (api.minimax.io)'], ['china', 'Çin (api.minimaxi.com)']];

    // OpenAI ses seçenekleri seçiliyken anahtar çalışmayacak gibi görünüyorsa yöneticiyi uyarır (kayıtlı ayarlara göre).
    function aiVoiceWarnText(s, stt, tts) {
        if (stt !== 'openai' && tts !== 'openai') return '';
        if (s.voice_key_same_as_main) return 'OpenAI ses anahtarı, ana sağlayıcının anahtarıyla aynı. Ana sağlayıcınız OpenAI olmadığı için bu anahtar OpenAI ses seçeneklerinde çalışmaz. Gerçek bir OpenAI anahtarı girin ya da Tarayıcı seçeneğine dönün.';
        if (s.provider !== 'openai' && !s.voice_api_key_set) return 'OpenAI ses seçenekleri için OpenAI ses anahtarı gerekir. Anahtar girilmezse müşteriler tarayıcının kendi konuşma tanımasını ve sesini kullanır.';
        return '';
    }
    var aiSavedView = {};
    function aiVoiceWarnRefresh() {
        var out = document.getElementById('ai_voice_warn');
        var stt = document.getElementById('ai_stt');
        var tts = document.getElementById('ai_tts');
        if (!out || !stt || !tts) return;
        var text = aiVoiceWarnText(aiSavedView, stt.value, tts.value);
        out.textContent = text;
        out.hidden = !text;
    }

    function aiMinimaxHtml(s, cat) {
        var models = arr(cat.minimax_tts_models).map(function (m) { return [m, AI_MM_MODEL_LABELS[m] || m]; });
        var voices = cat.minimax_voices || {};
        var keyNote = s.minimax_main_key_usable
            ? 'Ana sağlayıcınız MiniMax olduğu için kayıtlı ana anahtar kullanılır; ayrı anahtar gerekmez.'
            : 'Ana sağlayıcınız MiniMax değil. MiniMax sesi için buraya bir MiniMax anahtarı girin.';
        var voiceFields = AI_MM_LANGS.map(function (l) {
            var opts = arr(voices[l[0]]).map(function (v) { return '<option value="' + escapeHtml(v) + '"></option>'; }).join('');
            return '<div class="field"><label for="ai_mm_voice_' + l[0] + '">' + l[1] + ' ses</label>' +
                '<input id="ai_mm_voice_' + l[0] + '" name="minimax_voice_' + l[0] + '" type="text" list="ai_mm_voices_' + l[0] + '" maxlength="100" value="' + escapeHtml(s['minimax_voice_' + l[0]] || '') + '" autocomplete="off" spellcheck="false">' +
                '<datalist id="ai_mm_voices_' + l[0] + '">' + opts + '</datalist></div>';
        }).join('');
        return '<div class="wide form-grid" id="ai_mm_wrap"' + (s.tts_mode === 'minimax' ? '' : ' hidden') + '>' +
            '<h3 class="wide">MiniMax sesi</h3>' +
            '<div class="field"><label for="ai_mm_model">Ses modeli</label><select id="ai_mm_model" name="minimax_tts_model" aria-describedby="ai_mm_model_h">' + selectOptions(models, s.minimax_tts_model) + '</select>' +
            '<p class="field-help" id="ai_mm_model_h">Ücret okunan karakter sayısına göredir; HD modeli turbo modelinden pahalıdır.</p></div>' +
            voiceFields +
            '<p class="field-help wide">Listeden seçin veya MiniMax panelindeki ses kimliğini (klonlanmış sesler dahil) aynen yazın. Cevap hangi dildeyse o dilin sesi kullanılır.</p>' +
            '<div class="field wide"><label for="ai_mm_key">Ayrı MiniMax anahtarı (isteğe bağlı)</label><p>' + aiKeyStatus(s.minimax_api_key_set, s.minimax_api_key_masked, s.minimax_api_key_unreadable) + '</p>' +
            '<input id="ai_mm_key" name="minimax_api_key" type="password" maxlength="400" value="" placeholder="Boş bırakılabilir" autocomplete="new-password" spellcheck="false" aria-describedby="ai_mm_key_h">' +
            '<p class="field-help" id="ai_mm_key_h">' + escapeHtml(keyNote) + '</p>' +
            (s.minimax_api_key_set ? '<label class="check-label" for="ai_mm_key_clear"><input type="checkbox" id="ai_mm_key_clear" name="clear_minimax_api_key"> <span>Kayıtlı MiniMax anahtarını sil</span></label>' : '') + '</div>' +
            '<div class="field"><label for="ai_mm_region">Ayrı anahtarın bölgesi</label><select id="ai_mm_region" name="minimax_region" aria-describedby="ai_mm_region_h">' + selectOptions(AI_MM_REGIONS, s.minimax_region) + '</select>' +
            '<p class="field-help" id="ai_mm_region_h">Yalnızca ayrı anahtar için geçerlidir. Ana anahtar kullanılırken kayıtlı uç nokta adresinin bölgesi kullanılır.</p></div>' +
            '<div class="field"><label for="ai_mm_test_lang">Sesi dene</label><select id="ai_mm_test_lang">' + selectOptions(AI_MM_LANGS, 'tr') + '</select>' +
            '<button type="button" class="btn btn-secondary" data-act="ai-voice-test" data-provider="minimax"><i class="fas fa-volume-high" aria-hidden="true"></i> Örnek cümleyi dinle</button>' +
            '<p class="field-help">Önce Kaydet\'e basın; deneme kayıtlı ayarlarla kısa bir cümle seslendirir ve çok küçük bir ücret doğurur.</p>' +
            '<p id="ai_mm_test_result" role="status"></p></div>' +
            '</div>';
    }

    // Sağlayıcı Google Gemini iken tek Google anahtarının neleri kapsadığını anlatır.
    var AI_GOOGLE_NOTE = 'Tek Google (Gemini) anahtarı üç işi birden görür: sohbet (Gemini modeli), Google web araması ve Gemini doğal sesi. Ayrı bir anahtar gerekmez; ücretler aynı Google hesabına yansır.';

    function aiGeminiHtml(s, cat) {
        var models = arr(cat.gemini_tts_models).map(function (m) { return [m, AI_GM_MODEL_LABELS[m] || m]; });
        // Kadın sesleri önce listelenir; her seste "kadın" ya da "erkek" yazar.
        var gmList = arr(cat.gemini_voices);
        var voices = gmList.filter(function (v) { return AI_GM_FEMALE[v]; }).concat(gmList.filter(function (v) { return !AI_GM_FEMALE[v]; }))
            .map(function (v) {
                var bits = [AI_GM_FEMALE[v] ? 'kadın' : 'erkek'];
                if (AI_GM_VOICE_NOTES[v]) bits.push(AI_GM_VOICE_NOTES[v]);
                return [v, v + ' (' + bits.join(', ') + ')'];
            });
        var keyNote = s.gemini_main_key_usable
            ? 'Ana sağlayıcınız Google Gemini olduğu için kayıtlı Google anahtarı kullanılır; ayrı anahtar gerekmez.'
            : 'Ana sağlayıcınız Google Gemini değil. Gemini sesi için buraya bir Google (Gemini API) anahtarı girin.';
        return '<div class="wide form-grid" id="ai_gm_wrap"' + (s.tts_mode === 'gemini' ? '' : ' hidden') + '>' +
            '<h3 class="wide">Google Gemini sesi</h3>' +
            '<div class="field"><label for="ai_gm_model">Ses modeli</label><select id="ai_gm_model" name="gemini_tts_model" aria-describedby="ai_gm_model_h">' + selectOptions(models, s.gemini_tts_model) + '</select>' +
            '<p class="field-help" id="ai_gm_model_h">Türkçeyi destekler; dil cevaptan otomatik algılanır.</p></div>' +
            '<div class="field"><label for="ai_gm_voice">Ses</label><select id="ai_gm_voice" name="gemini_voice">' + selectOptions(voices, s.gemini_voice) + '</select></div>' +
            '<div class="field"><label for="ai_gm_pace">Konuşma hızı</label><select id="ai_gm_pace" name="gemini_pace">' + selectOptions(AI_GM_PACES, s.gemini_pace) + '</select></div>' +
            '<div class="field wide"><label for="ai_gm_style">Ses tarzı (isteğe bağlı)</label><textarea id="ai_gm_style" name="gemini_style" rows="2" maxlength="300" aria-describedby="ai_gm_style_h">' + escapeHtml(s.gemini_style || '') + '</textarea>' +
            '<p class="field-help" id="ai_gm_style_h">Sesin nasıl konuşacağını tarif edin. Örnek: "Sakin, güven veren, bir ziraat mühendisi gibi konuş." Boşsa sıcak ve samimi bir sohbet tonu kullanılır.</p></div>' +
            '<div class="field wide"><label for="ai_gm_key">Ayrı Google anahtarı (isteğe bağlı)</label><p>' + aiKeyStatus(s.gemini_api_key_set, s.gemini_api_key_masked, s.gemini_api_key_unreadable) + '</p>' +
            '<input id="ai_gm_key" name="gemini_api_key" type="password" maxlength="400" value="" placeholder="Boş bırakılabilir" autocomplete="new-password" spellcheck="false" aria-describedby="ai_gm_key_h">' +
            '<p class="field-help" id="ai_gm_key_h">' + escapeHtml(keyNote) + '</p>' +
            (s.gemini_api_key_set ? '<label class="check-label" for="ai_gm_key_clear"><input type="checkbox" id="ai_gm_key_clear" name="clear_gemini_api_key"> <span>Kayıtlı Google anahtarını sil</span></label>' : '') + '</div>' +
            '<div class="field"><label for="ai_gm_test_lang">Sesi dene</label><select id="ai_gm_test_lang">' + selectOptions(AI_MM_LANGS, 'tr') + '</select>' +
            '<button type="button" class="btn btn-secondary" data-act="ai-voice-test" data-provider="gemini"><i class="fas fa-volume-high" aria-hidden="true"></i> Örnek cümleyi dinle</button>' +
            '<p class="field-help">Önce Kaydet\'e basın; deneme kayıtlı ayarlarla kısa bir cümle seslendirir ve çok küçük bir ücret doğurur.</p>' +
            '<p id="ai_gm_test_result" role="status"></p></div>' +
            '</div>';
    }

    // ---------- Türkçe okunuş sözlüğü ----------
    function aiLexRowsHtml(items) {
        if (!items.length) return emptyRow(4, 'Sözlükte kayıt yok.');
        return items.map(function (it) {
            var id = escapeHtml(it.id);
            return '<tr><th scope="row">' + escapeHtml(it.term) + (it.is_seed ? ' ' + badge('muted', 'başlangıç') : '') + '</th>' +
                '<td><label class="sr-only" for="ai_lex_say_' + id + '">' + escapeHtml(it.term) + ' okunuşu</label>' +
                '<input id="ai_lex_say_' + id + '" type="text" maxlength="160" value="' + escapeHtml(it.say) + '" data-change="ai-lex-say" data-id="' + id + '" autocomplete="off" spellcheck="false"></td>' +
                '<td><label class="check-label" for="ai_lex_on_' + id + '"><input type="checkbox" id="ai_lex_on_' + id + '" data-change="ai-lex-on" data-id="' + id + '"' + (it.enabled ? ' checked' : '') + '> <span>Etkin</span></label></td>' +
                '<td><button type="button" class="btn btn-danger btn-sm" data-act="ai-lex-del" data-id="' + id + '" aria-label="Sil: ' + escapeHtml(it.term) + '"><i class="fas fa-trash-can" aria-hidden="true"></i> Sil</button></td></tr>';
        }).join('');
    }

    function aiLexHtml() {
        var lex = state.aiLex || {};
        var items = arr(lex.items);
        var body = lex.error
            ? '<p class="callout callout-warn" role="status">' + escapeHtml(lex.error) + '</p>'
            : tableHtml('Türkçe okunuş sözlüğü', ['Yazılış', 'Okunuş', 'Durum', ''], aiLexRowsHtml(items));
        return '<section class="section" id="ai_lex"><h2>Türkçe okunuş sözlüğü</h2>' +
            '<p class="field-help">Asistan Türkçe cevabı seslendirmeden önce sayıları, aralıkları ve birimleri yazıya çevirir (960-1000 HP → "dokuz yüz altmış ile bin beygir gücü"). ' +
            'Marka ve model adlarının nasıl okunacağını burada belirlersiniz. Kural hangi ses seçilirse seçilsin (tarayıcı, OpenAI, MiniMax, Gemini) uygulanır; değişiklikler yarım dakika içinde geçerli olur.</p>' +
            '<form data-form="aiLexAdd" class="form-grid" novalidate>' +
            '<div class="field"><label for="ai_lex_term">Yazılış</label><input id="ai_lex_term" name="term" type="text" maxlength="80" placeholder="Örn. DEUTZ-FAHR veya TD5.110" autocomplete="off" spellcheck="false" required></div>' +
            '<div class="field"><label for="ai_lex_say">Okunuş</label><input id="ai_lex_say" name="say" type="text" maxlength="160" placeholder="Örn. Doyç Far" autocomplete="off" spellcheck="false" required></div>' +
            '<div class="form-actions wide"><button type="submit" class="btn btn-primary"><i class="fas fa-plus" aria-hidden="true"></i> Sözlüğe ekle</button></div>' +
            '</form>' +
            body +
            '<p class="field-help">Okunuşu değiştirip alandan çıkınca kaydedilir. Büyük/küçük harf fark etmez; yazılış yalnızca tam kelime olarak geçtiğinde değiştirilir.</p>' +
            '<h3>Okunuşu dene (ücretsiz)</h3>' +
            '<form data-form="aiLexPreview" class="form-grid" novalidate>' +
            '<div class="field wide"><label for="ai_lex_text">Örnek metin</label><textarea id="ai_lex_text" name="text" rows="2" maxlength="1000">John Deere 6120M 2025\'te 960-1000 HP aralığında %18,6 pay aldı.</textarea></div>' +
            '<div class="form-actions wide"><button type="submit" class="btn btn-secondary"><i class="fas fa-spell-check" aria-hidden="true"></i> Nasıl okunacağını göster</button></div>' +
            '<p class="wide" id="ai_lex_preview" role="status"></p></form>' +
            '<h3>Uygulama verisinden öneriler</h3>' +
            '<p class="field-help">En çok satan modellerin adlarını ve otomatik okunuşlarını listeler. Yanlış okunanları yukarıdan sözlüğe ekleyin.</p>' +
            '<button type="button" class="btn btn-secondary" data-act="ai-lex-suggest"><i class="fas fa-list" aria-hidden="true"></i> Model adlarını göster</button>' +
            '<div id="ai_lex_suggest" role="status"></div>' +
            '</section>';
    }

    async function aiLexLoad() {
        try {
            var r = await api('GET', API + '/ai-pronunciations');
            state.aiLex = { items: arr(r && r.items) };
        } catch (e) {
            state.aiLex = { items: [], error: 'Okunuş sözlüğü yüklenemedi.' };
        }
    }
    function aiLexRefresh() {
        var el = document.getElementById('ai_lex');
        if (el) el.outerHTML = aiLexHtml();
    }

    function aiProvider(key) {
        var list = arr(state.ai && state.ai.catalog && state.ai.catalog.providers);
        for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
        return list[0] || { key: key, label: key, models: [] };
    }

    function aiKeyStatus(set, masked, unreadable) {
        if (unreadable) return badge('danger', 'Okunamıyor, yeniden girin');
        return set ? badge('ok', 'Kayıtlı ' + masked) : badge('muted', 'Girilmedi');
    }

    async function renderAi(seq) {
        setTitle('Yapay Zekâ Araçları');
        setView(loadingHtml());
        var d = await api('GET', API + '/ai-settings');
        await aiLexLoad();
        if (seq !== state.seq) return;
        state.ai = d;
        renderAiForm();
    }

    function renderAiForm() {
        var d = state.ai || {};
        var s = d.settings || {};
        aiSavedView = s;
        var voiceWarn = aiVoiceWarnText(s, s.stt_mode, s.tts_mode);
        var cat = d.catalog || {};
        var prov = aiProvider(s.provider);
        var providerOpts = arr(cat.providers).map(function (p) { return [p.key, p.label]; });
        var voiceOpts = arr(cat.tts_voices).map(function (v) { return [v, v]; });
        var models = arr(prov.models).map(function (m) { return '<option value="' + escapeHtml(m) + '"></option>'; }).join('');
        var keyHint = prov.key_hint ? ' Örnek biçim: ' + prov.key_hint : '';

        var status = !s.enabled
            ? badge('muted', 'Kapalı: müşteriler temel asistanı kullanıyor')
            : (s.api_key_set && s.model ? badge('ok', 'Açık: ' + prov.label + ' · ' + s.model) : badge('danger', 'Açık ama model veya anahtar eksik'));

        setView(
            '<div class="callout callout-warn" role="note"><i class="fas fa-shield-halved" aria-hidden="true"></i>' +
            '<p>API anahtarları sunucuda şifreli saklanır ve bir daha gösterilmez; burada yalnızca son 4 karakteri görünür. ' +
            'Sağlayıcı ücretleri anahtarın sahibi olan hesaba yansır.</p></div>' +
            '<section class="section"><h2>Durum</h2><p>' + status + '</p>' +
            '<p class="field-help">Kapalıyken veya anahtar yokken Sesli Asistan uygulamadaki mevcut veri asistanıyla cevap verir (web araması olmadan).</p></section>' +
            '<section class="section"><h2>Model ve anahtar</h2>' +
            '<div class="callout callout-info" id="ai_google_note" role="note"' + (s.provider === 'gemini' ? '' : ' hidden') + '><i class="fas fa-key" aria-hidden="true"></i><p>' + escapeHtml(AI_GOOGLE_NOTE) + '</p></div>' +
            '<form data-form="aiSettings" class="form-grid" novalidate>' +
            '<div class="field wide field-check"><label class="check-label" for="ai_enabled"><input type="checkbox" id="ai_enabled" name="enabled"' + (s.enabled ? ' checked' : '') + '> <span>Yapay zekâ destekli sesli asistanı aç</span></label></div>' +
            '<div class="field"><label for="ai_provider">Sağlayıcı</label><select id="ai_provider" name="provider" data-change="ai-provider">' + selectOptions(providerOpts, s.provider) + '</select></div>' +
            '<div class="field"><label for="ai_model">Model</label><input id="ai_model" name="model" type="text" list="ai_models" maxlength="100" value="' + escapeHtml(s.model || '') + '" placeholder="Listeden seçin veya yazın" autocomplete="off" aria-describedby="ai_model_h">' +
            '<datalist id="ai_models">' + models + '</datalist><p class="field-help" id="ai_model_h">Sağlayıcının panelindeki model adını aynen yazın.</p></div>' +
            '<div class="field wide"' + (prov.needs_base_url ? '' : ' hidden') + ' id="ai_base_wrap"><label for="ai_base">Uç nokta adresi</label><input id="ai_base" name="base_url" type="url" maxlength="300" value="' + escapeHtml(s.base_url || '') + '" placeholder="https://api.ornek.com/v1" autocomplete="off" aria-describedby="ai_base_h">' +
            '<p class="field-help" id="ai_base_h">OpenAI uyumlu sağlayıcının adresi (yalnızca https).</p></div>' +
            '<div class="field wide"><label for="ai_key">API anahtarı</label><p>' + aiKeyStatus(s.api_key_set, s.api_key_masked, s.api_key_unreadable) + '</p>' +
            '<input id="ai_key" name="api_key" type="password" maxlength="400" value="" placeholder="' + (s.api_key_set ? 'Değiştirmek için yeni anahtarı yapıştırın' : 'Anahtarı yapıştırın') + '" autocomplete="new-password" spellcheck="false" aria-describedby="ai_key_h">' +
            '<p class="field-help" id="ai_key_h">Boş bırakırsanız mevcut anahtar korunur.' + escapeHtml(keyHint) + '</p>' +
            (s.api_key_set ? '<label class="check-label" for="ai_key_clear"><input type="checkbox" id="ai_key_clear" name="clear_api_key"> <span>Kayıtlı anahtarı sil</span></label>' : '') + '</div>' +
            '<div class="field wide field-check"><label class="check-label" for="ai_web"><input type="checkbox" id="ai_web" name="web_search"' + (s.web_search ? ' checked' : '') + '> <span>Güncel dünya bilgisi için web aramasını kullan</span></label>' +
            '<p class="field-help">OpenAI, Claude ve Gemini destekler. Sağlayıcı arama başına ayrıca ücret alabilir.</p></div>' +
            '<h3 class="wide">Ses</h3>' +
            '<div class="field"><label for="ai_stt">Konuşmayı yazıya çevirme</label><select id="ai_stt" name="stt_mode" data-change="ai-stt">' + selectOptions(AI_STT_OPTIONS, s.stt_mode) + '</select></div>' +
            '<div class="field"><label for="ai_tts">Cevabı sesli okuma</label><select id="ai_tts" name="tts_mode" data-change="ai-tts">' + selectOptions(AI_TTS_OPTIONS, s.tts_mode) + '</select></div>' +
            '<div class="field"><label for="ai_voice">OpenAI ses tonu</label><select id="ai_voice" name="tts_voice">' + selectOptions(voiceOpts, s.tts_voice) + '</select></div>' +
            '<div class="field"><label for="ai_vkey">OpenAI ses anahtarı (isteğe bağlı)</label><p>' + aiKeyStatus(s.voice_api_key_set, s.voice_api_key_masked, s.voice_api_key_unreadable) + '</p>' +
            '<input id="ai_vkey" name="voice_api_key" type="password" maxlength="400" value="" placeholder="sk-..." autocomplete="new-password" spellcheck="false" aria-describedby="ai_vkey_h">' +
            '<p class="field-help" id="ai_vkey_h">OpenAI ses seçenekleri için gerekir. Sağlayıcı OpenAI ise ana anahtar kullanılır.</p>' +
            (s.voice_api_key_set ? '<label class="check-label" for="ai_vkey_clear"><input type="checkbox" id="ai_vkey_clear" name="clear_voice_api_key"> <span>Kayıtlı ses anahtarını sil</span></label>' : '') + '</div>' +
            '<p class="wide callout callout-warn" id="ai_voice_warn" role="status"' + (voiceWarn ? '' : ' hidden') + '>' + escapeHtml(voiceWarn) + '</p>' +
            aiMinimaxHtml(s, cat) +
            aiGeminiHtml(s, cat) +
            '<h3 class="wide">Kullanım ve üslup</h3>' +
            '<div class="field"><label for="ai_limit">Kullanıcı başına günlük soru sınırı</label><input id="ai_limit" name="daily_limit" type="number" min="0" max="10000" step="1" inputmode="numeric" value="' + escapeHtml(s.daily_limit) + '" aria-describedby="ai_limit_h">' +
            '<p class="field-help" id="ai_limit_h">0 sınırsız demektir. Planın aylık AI sorgu kotası ayrıca geçerlidir; yöneticiler bu sınırdan muaftır.</p></div>' +
            '<div class="field wide"><label for="ai_persona">Asistana ek talimat (isteğe bağlı)</label><textarea id="ai_persona" name="persona" rows="4" maxlength="2000" aria-describedby="ai_persona_h">' + escapeHtml(s.persona || '') + '</textarea>' +
            '<p class="field-help" id="ai_persona_h">Örnek: "Kendini Tarım Traktör asistanı olarak tanıt, fiyat tavsiyesi verme."</p></div>' +
            '<div class="form-actions wide">' +
            '<button type="button" class="btn btn-secondary" data-act="ai-test"' + (s.api_key_set && s.model ? '' : ' disabled') + '><i class="fas fa-plug" aria-hidden="true"></i> Bağlantıyı test et</button>' +
            '<button type="submit" class="btn btn-primary">Kaydet</button></div>' +
            '<p class="field-help wide">Test, kayıtlı ayarlarla sağlayıcıya çok kısa bir istek gönderir ve küçük bir ücret doğurabilir.</p>' +
            '<p class="wide" id="ai_test_result" role="status"></p>' +
            '</form></section>' +
            aiLexHtml()
        );
    }

    CHANGES['ai-provider'] = function (sel) {
        var prov = aiProvider(sel.value);
        var dl = document.getElementById('ai_models');
        if (dl) dl.innerHTML = arr(prov.models).map(function (m) { return '<option value="' + escapeHtml(m) + '"></option>'; }).join('');
        var wrap = document.getElementById('ai_base_wrap');
        if (wrap) wrap.hidden = !prov.needs_base_url;
        var model = document.getElementById('ai_model');
        if (model && arr(prov.models).length && arr(prov.models).indexOf(model.value) === -1) model.value = prov.models[0];
        var gnote = document.getElementById('ai_google_note');
        if (gnote) gnote.hidden = sel.value !== 'gemini';
    };

    CHANGES['ai-tts'] = function (sel) {
        var wrap = document.getElementById('ai_mm_wrap');
        if (wrap) wrap.hidden = sel.value !== 'minimax';
        var gwrap = document.getElementById('ai_gm_wrap');
        if (gwrap) gwrap.hidden = sel.value !== 'gemini';
        aiVoiceWarnRefresh();
    };
    CHANGES['ai-stt'] = function () { aiVoiceWarnRefresh(); };

    FORMS.aiSettings = async function (form) {
        var val = function (n) { var el = form.querySelector('[name="' + n + '"]'); return el ? String(el.value).trim() : ''; };
        var checked = function (n) { var el = form.querySelector('[name="' + n + '"]'); return !!(el && el.checked); };
        var limit = Number(val('daily_limit'));
        if (!Number.isInteger(limit) || limit < 0 || limit > 10000) return toast('err', 'Günlük soru sınırı 0 ile 10000 arasında bir tam sayı olmalı.');
        var body = {
            enabled: checked('enabled'),
            provider: val('provider'),
            model: val('model'),
            base_url: val('base_url'),
            web_search: checked('web_search'),
            stt_mode: val('stt_mode'),
            tts_mode: val('tts_mode'),
            tts_voice: val('tts_voice'),
            minimax_tts_model: val('minimax_tts_model'),
            minimax_region: val('minimax_region'),
            minimax_voice_tr: val('minimax_voice_tr'),
            minimax_voice_en: val('minimax_voice_en'),
            minimax_voice_zh: val('minimax_voice_zh'),
            gemini_tts_model: val('gemini_tts_model'),
            gemini_voice: val('gemini_voice'),
            gemini_pace: val('gemini_pace'),
            gemini_style: val('gemini_style'),
            daily_limit: limit,
            persona: val('persona')
        };
        if (body.enabled && !body.model) return toast('err', 'Asistanı açmak için model adını girin.');
        var key = val('api_key');
        var vkey = val('voice_api_key');
        if (checked('clear_api_key')) body.clear_api_key = true;
        else if (key) body.api_key = key;
        if (checked('clear_voice_api_key')) body.clear_voice_api_key = true;
        else if (vkey) body.voice_api_key = vkey;
        var mmkey = val('minimax_api_key');
        if (checked('clear_minimax_api_key')) body.clear_minimax_api_key = true;
        else if (mmkey) body.minimax_api_key = mmkey;
        var saved = (state.ai && state.ai.settings) || {};
        var mainIsMinimax = body.provider === 'openai_compatible' && /^https:\/\/([a-z0-9-]+\.)*minimaxi?\.(io|com)(\/|$)/i.test(body.base_url);
        var ownMmKey = !!mmkey || (saved.minimax_api_key_set && !body.clear_minimax_api_key);
        if (body.tts_mode === 'minimax' && !ownMmKey && !mainIsMinimax) {
            return toast('err', 'MiniMax sesi için ana sağlayıcı MiniMax olmalı veya ayrı bir MiniMax anahtarı girilmeli.');
        }
        var gmkey = val('gemini_api_key');
        if (checked('clear_gemini_api_key')) body.clear_gemini_api_key = true;
        else if (gmkey) body.gemini_api_key = gmkey;
        var ownGmKey = !!gmkey || (saved.gemini_api_key_set && !body.clear_gemini_api_key);
        var mainKeyKept = !!key || (saved.api_key_set && !body.clear_api_key);
        if (body.tts_mode === 'gemini' && !ownGmKey && !(body.provider === 'gemini' && mainKeyKept)) {
            return toast('err', 'Gemini sesi için ana sağlayıcı Google Gemini olmalı veya ayrı bir Google anahtarı girilmeli.');
        }
        var out = null;
        if (await action(async function () { out = await api('PUT', API + '/ai-settings', body); }, 'Yapay zekâ ayarları kaydedildi.')) {
            if (out && out.settings && state.ai) state.ai.settings = out.settings;
            renderAiForm();
        }
    };

    ACTIONS['ai-test'] = async function (btn) {
        var out = document.getElementById('ai_test_result');
        btn.disabled = true;
        if (out) out.textContent = 'Sağlayıcıya bağlanılıyor…';
        try {
            var r = await api('POST', API + '/ai-settings/test');
            if (out) {
                out.innerHTML = r && r.ok
                    ? badge('ok', 'Bağlantı çalışıyor') + ' ' + escapeHtml((r.model || '') + ' cevap verdi (' + fmtNum(r.elapsed_ms) + ' ms).')
                    : badge('danger', 'Bağlanamadı') + ' ' + escapeHtml((r && r.error) || 'Bilinmeyen hata');
            }
        } catch (e) {
            if (out && e && e.status !== 401) out.innerHTML = badge('danger', 'Bağlanamadı') + ' ' + escapeHtml(e.message || '');
        } finally {
            btn.disabled = false;
        }
    };

    var aiVoiceAudio = null;
    ACTIONS['ai-voice-test'] = async function (btn) {
        var provider = btn.getAttribute('data-provider') === 'gemini' ? 'gemini' : 'minimax';
        var pfx = provider === 'gemini' ? 'ai_gm_' : 'ai_mm_';
        var out = document.getElementById(pfx + 'test_result');
        var langSel = document.getElementById(pfx + 'test_lang');
        btn.disabled = true;
        if (out) out.textContent = 'Ses hazırlanıyor…';
        var ctrl = new AbortController();
        var timer = setTimeout(function () { ctrl.abort(); }, 70000);
        try {
            var res = await fetch(API + '/ai-settings/test-voice', {
                method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal,
                headers: { 'X-Requested-With': 'XMLHttpRequest', 'X-Web-Session': '1', 'Content-Type': 'application/json' },
                body: JSON.stringify({ lang: langSel ? langSel.value : 'tr', provider: provider })
            });
            if (res.status === 401) return redirectToLogin();
            var type = res.headers.get('Content-Type') || '';
            if (!res.ok || type.indexOf('audio/') !== 0) {
                var data = null;
                try { data = await res.json(); } catch (e) { data = null; }
                if (out) out.innerHTML = badge('danger', 'Seslendirilemedi') + ' ' + escapeHtml((data && data.error) || ('HTTP ' + res.status));
                return;
            }
            var blob = await res.blob();
            if (aiVoiceAudio) { aiVoiceAudio.pause(); URL.revokeObjectURL(aiVoiceAudio.src); }
            aiVoiceAudio = new Audio(URL.createObjectURL(blob));
            if (out) out.innerHTML = badge('ok', 'Ses geldi') + ' Çalınıyor…';
            await aiVoiceAudio.play().catch(function () {
                if (out) out.innerHTML = badge('ok', 'Ses geldi') + ' Tarayıcı otomatik çalmayı engelledi, tekrar deneyin.';
            });
        } catch (e) {
            if (out) out.innerHTML = badge('danger', 'Seslendirilemedi') + ' ' + escapeHtml(e && e.name === 'AbortError' ? 'İstek zaman aşımına uğradı.' : 'Bağlantı hatası.');
        } finally {
            clearTimeout(timer);
            btn.disabled = false;
        }
    };

    FORMS.aiLexAdd = async function (form) {
        var term = String((form.querySelector('[name="term"]') || {}).value || '').trim();
        var say = String((form.querySelector('[name="say"]') || {}).value || '').trim();
        if (!term || !say) return toast('err', 'Yazılış ve okunuşu girin.');
        if (await action(function () { return api('POST', API + '/ai-pronunciations', { term: term, say: say }); }, 'Sözlüğe eklendi.')) {
            await aiLexLoad();
            aiLexRefresh();
            var t = document.getElementById('ai_lex_term');
            if (t) t.focus();
        }
    };

    FORMS.aiLexPreview = async function (form) {
        var text = String((form.querySelector('[name="text"]') || {}).value || '').trim();
        var out = document.getElementById('ai_lex_preview');
        if (!text) return toast('err', 'Denenecek metni yazın.');
        try {
            var r = await api('POST', API + '/ai-pronunciations/preview', { text: text });
            if (out) out.innerHTML = badge('ok', 'Okunuş') + ' ' + escapeHtml((r && r.speech) || '');
        } catch (e) {
            if (out && e && e.status !== 401) out.innerHTML = badge('danger', 'Gösterilemedi') + ' ' + escapeHtml(e.message || '');
        }
    };

    function aiLexFind(id) {
        var items = arr(state.aiLex && state.aiLex.items);
        for (var i = 0; i < items.length; i++) if (String(items[i].id) === String(id)) return items[i];
        return null;
    }

    CHANGES['ai-lex-say'] = async function (input) {
        var id = input.getAttribute('data-id');
        var it = aiLexFind(id);
        var say = String(input.value || '').trim();
        if (!it || say === it.say) return;
        if (!say) { input.value = it.say; return toast('err', 'Okunuş boş olamaz.'); }
        if (await action(function () { return api('PUT', API + '/ai-pronunciations/' + encodeURIComponent(id), { say: say }); }, 'Okunuş kaydedildi.')) it.say = say;
        else input.value = it.say;
    };

    CHANGES['ai-lex-on'] = async function (box) {
        var id = box.getAttribute('data-id');
        var it = aiLexFind(id);
        if (!it) return;
        var on = !!box.checked;
        if (await action(function () { return api('PUT', API + '/ai-pronunciations/' + encodeURIComponent(id), { enabled: on }); }, on ? 'Kural etkinleştirildi.' : 'Kural kapatıldı.')) it.enabled = on;
        else box.checked = !on;
    };

    ACTIONS['ai-lex-del'] = async function (btn) {
        var id = btn.getAttribute('data-id');
        var it = aiLexFind(id);
        var go = await confirmDialog('Sözlük kaydını sil', '"' + (it ? it.term : 'Bu kayıt') + '" okunuş sözlüğünden silinecek. Devam edilsin mi?', 'Sil', true);
        if (!go) return;
        if (await action(function () { return api('DELETE', API + '/ai-pronunciations/' + encodeURIComponent(id)); }, 'Kayıt silindi.')) {
            await aiLexLoad();
            aiLexRefresh();
        }
    };

    ACTIONS['ai-lex-suggest'] = async function (btn) {
        var out = document.getElementById('ai_lex_suggest');
        btn.disabled = true;
        if (out) out.textContent = 'Yükleniyor…';
        try {
            var r = await api('GET', API + '/ai-pronunciations/suggestions');
            var items = arr(r && r.items);
            if (out) {
                out.innerHTML = items.length
                    ? tableHtml('Model adı önerileri', ['Marka', 'Model', 'Otomatik okunuş', ''], items.map(function (x) {
                        return '<tr><td>' + escapeHtml(x.brand) + '</td><th scope="row">' + escapeHtml(x.model) + '</th><td>' + escapeHtml(x.auto) + '</td>' +
                            '<td><button type="button" class="btn btn-secondary btn-sm" data-act="ai-lex-pick" data-term="' + escapeHtml(x.model) + '" data-say="' + escapeHtml(x.auto) + '" aria-label="Düzenleyip ekle: ' + escapeHtml(x.model) + '">Düzenleyip ekle</button></td></tr>';
                    }).join(''))
                    : '<p>Sözlükte olmayan model adı bulunamadı.</p>';
            }
        } catch (e) {
            if (out && e && e.status !== 401) out.innerHTML = badge('danger', 'Yüklenemedi') + ' ' + escapeHtml(e.message || '');
        } finally {
            btn.disabled = false;
        }
    };

    ACTIONS['ai-lex-pick'] = function (btn) {
        var t = document.getElementById('ai_lex_term');
        var s2 = document.getElementById('ai_lex_say');
        if (t) t.value = btn.getAttribute('data-term') || '';
        if (s2) { s2.value = btn.getAttribute('data-say') || ''; s2.focus(); s2.select(); }
    };

    /* ---------- TÜİK verisi (yalnızca superuser) ---------- */

    var TUIK = API + '/tuik';
    var TUIK_BRAND_ACTIONS = [
        { value: 'alias', label: 'Var olan bir markaya eşle' },
        { value: 'new', label: 'Yeni marka olarak tanımla' },
        { value: 'exclude', label: 'Traktör değil, hiç aktarma' }
    ];
    var TUIK_RULE_LABELS = { alias: 'Eşle', 'new': 'Yeni', exclude: 'Hariç' };
    var tuikSt = { file: null, buf: null, summary: null, status: null, rules: null, busy: false };

    // Dosyayı ham gövde olarak gönderir (önizleme ve yazma için)
    async function tuikUpload(path) {
        var ctrl = new AbortController();
        var timer = setTimeout(function () { ctrl.abort(); }, 180000);
        var res;
        try {
            res = await fetch(path, {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                signal: ctrl.signal,
                headers: {
                    'X-Requested-With': 'XMLHttpRequest',
                    'X-Web-Session': '1',
                    'Accept': 'application/json',
                    'Content-Type': 'application/octet-stream',
                    'X-File-Name': encodeURIComponent(tuikSt.file ? tuikSt.file.name : 'dosya')
                },
                body: tuikSt.buf
            });
        } catch (e) {
            var netErr = new Error(e && e.name === 'AbortError' ? 'İstek zaman aşımına uğradı.' : 'Bağlantı hatası. Lütfen tekrar deneyin.');
            netErr.status = 0;
            throw netErr;
        } finally {
            clearTimeout(timer);
        }
        var data = null;
        try { data = await res.json(); } catch (e) { data = null; }
        if (res.status === 401) {
            redirectToLogin();
            var unauth = new Error('Oturum gerekli.');
            unauth.status = 401;
            throw unauth;
        }
        if (!res.ok) {
            var err = new Error((data && data.error) || ('İstek başarısız (HTTP ' + res.status + ')'));
            err.status = res.status;
            err.summary = data && data.summary;
            throw err;
        }
        return data;
    }

    function pctHtml(v) {
        if (v === null || v === undefined) return '—';
        var n = Number(v);
        var txt = (n > 0 ? '+' : '') + String(n).replace('.', ',') + '%';
        return Math.abs(n) >= 60 ? badge('warn', txt) : escapeHtml(txt);
    }

    function numOrDash(v) {
        return v === null || v === undefined ? '—' : fmtNum(v);
    }

    function tuikTabsHtml(active) {
        return '<nav class="tabs" aria-label="TÜİK bölümleri">' +
            '<a class="tab" href="#/tuik"' + (active === 'upload' ? ' aria-current="page"' : '') + '><i class="fas fa-file-arrow-up" aria-hidden="true"></i> Yeni ay yükle</a>' +
            '<a class="tab" href="#/tuik/duzelt"' + (active === 'fix' ? ' aria-current="page"' : '') + '><i class="fas fa-pen-to-square" aria-hidden="true"></i> Yüklenmiş ayı düzelt</a>' +
            '</nav>';
    }

    async function renderTuik(seq, id) {
        if (id === 'duzelt') return renderTuikFix(seq);
        setTitle('TÜİK Verisi');
        setView(loadingHtml());
        var r = await Promise.all([api('GET', TUIK + '/status'), api('GET', TUIK + '/rules')]);
        if (seq !== state.seq) return;
        tuikSt.status = r[0];
        tuikSt.rules = r[1];
        tuikDraw();
    }

    function tuikDraw() {
        var st = tuikSt.status || {};
        var latest = st.latest;
        setView(
            tuikTabsHtml('upload') +
            '<div class="callout callout-info" role="note"><i class="fas fa-circle-info" aria-hidden="true"></i>' +
            '<p>TÜİK\'in aylık traktör tescil dosyasını (xlsx, xls, csv veya metin) seçin. Önce bir önizleme yapılır ve hiçbir şey yazılmaz. ' +
            'Onaylarsanız veri tek işlemde yazılır; bir hata olursa hiçbir değişiklik kalmaz. Daha önce yüklenmiş bir ay ikinci kez yüklenemez. ' +
            'O aydaki hatalı kayıtları "Yüklenmiş ayı düzelt" bölümünden tek tek düzeltebilirsiniz.</p></div>' +
            '<section class="section"><h2>Veritabanındaki durum</h2><div class="kpi-grid">' +
            kpiHtml('Son ay', latest ? latest.label : 'Veri yok', latest ? escapeHtml(fmtNum(latest.units) + ' adet') : '', 'fa-calendar-check') +
            kpiHtml('Ay sayısı', fmtNum(st.monthCount || 0), st.first ? escapeHtml(st.first.label + ' başlangıç') : '', 'fa-layer-group') +
            kpiHtml('Eşleştirme kuralı', fmtNum(((st.rules || {}).brand_rules || 0) + ((st.rules || {}).model_rules || 0)),
                escapeHtml(fmtNum((st.rules || {}).brand_rules || 0) + ' marka, ' + fmtNum((st.rules || {}).model_rules || 0) + ' tip'), 'fa-link') +
            '</div></section>' +
            '<section class="section"><h2>Dosya yükle</h2>' +
            '<div class="toolbar"><div class="field"><label for="tuik_file">TÜİK dosyası</label>' +
            '<input id="tuik_file" type="file" accept=".xlsx,.xls,.csv,.tsv,.txt,.html,.htm" data-change="tuik-file" aria-describedby="tuik_file_h">' +
            '<p class="field-help" id="tuik_file_h">En fazla 15 MB. Sütunlar başlık adına göre bulunur; sıraları önemli değildir.</p></div>' +
            '<button type="button" class="btn btn-secondary" data-act="tuik-preview"' + (tuikSt.buf ? '' : ' disabled') + '><i class="fas fa-magnifying-glass" aria-hidden="true"></i> Önizle</button></div>' +
            '<div id="tuik_preview" aria-live="polite">' + (tuikSt.summary ? tuikPreviewHtml(tuikSt.summary) : '') + '</div></section>' +
            tuikRulesHtml() +
            tuikHistoryHtml()
        );
    }

    function tuikPreviewHtml(s) {
        var t = s.totals || {};
        var errors = arr(s.errors);
        var warnings = arr(s.warnings);
        var out = '<h3>Önizleme: ' + escapeHtml((s.file && s.file.name) || '') + '</h3>';
        if (s.blocked) {
            out += '<div class="callout callout-danger" role="alert"><i class="fas fa-ban" aria-hidden="true"></i><div>' +
                '<p><strong>' + escapeHtml(arr(s.existingPeriods).map(function (p) { return p.label; }).join(', ')) + ' zaten yüklü. Aynı ay ikinci kez yüklenemez.</strong></p>' +
                '<p>' + escapeHtml(arr(s.existingPeriods).map(function (p) { return p.label + ' için şu an ' + fmtNum(p.rows) + ' kayıt, ' + fmtNum(p.units) + ' adet var.'; }).join(' ')) +
                ' Bu ayda birkaç hatalı kayıt bulduysanız onları tek tek düzeltin; ayın geri kalanı olduğu gibi kalır.</p>' +
                '<div class="form-actions">' + arr(s.existingPeriods).map(function (p) {
                    return '<button type="button" class="btn btn-primary" data-act="tc-goto" data-y="' + escapeHtml(p.year) + '" data-m="' + escapeHtml(p.month) + '">' +
                        '<i class="fas fa-pen-to-square" aria-hidden="true"></i> ' + escapeHtml(p.label + ' kayıtlarını düzelt') + '</button>';
                }).join('') + '</div></div></div>';
        }
        if (s.sameFileImport) {
            out += '<div class="callout callout-warn" role="note"><i class="fas fa-copy" aria-hidden="true"></i><p>' +
                escapeHtml('Bu dosyanın aynısı ' + fmtDateTime(s.sameFileImport.created_at) + ' tarihinde yüklenmiş.') + '</p></div>';
        }
        out += '<div class="kpi-grid">' +
            kpiHtml('Dönem', arr(s.periods).map(function (p) { return p.label; }).join(', ') || '—',
                s.titlePeriod ? escapeHtml('Başlıkta: ' + s.titlePeriod.label) : '', 'fa-calendar') +
            kpiHtml('Aktarılacak', fmtNum(t.importedUnits || 0) + ' adet', escapeHtml(fmtNum(t.importedRows || 0) + ' satır'), 'fa-tractor') +
            kpiHtml('Hariç tutulan', fmtNum(t.excludedUnits || 0) + ' adet', escapeHtml(fmtNum(t.excludedRows || 0) + ' satır'), 'fa-filter') +
            kpiHtml('Dosya toplamı', fmtNum(t.fileUnits || 0) + ' adet', s.controlTotal != null ? escapeHtml('Dosyadaki TOPLAM satırı: ' + fmtNum(s.controlTotal)) : escapeHtml(fmtNum(t.fileRows || 0) + ' satır'), 'fa-file-lines') +
            '</div>';

        if (errors.length) {
            out += '<div class="callout callout-warn" role="alert"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><div><p><strong>' +
                escapeHtml(fmtNum(s.errorCount || errors.length) + ' hata var. Bunlar düzeltilmeden veri yazılamaz.') + '</strong></p><ul>' +
                errors.slice(0, 50).map(function (e) {
                    return '<li>' + (e.line ? escapeHtml('Satır ' + e.line + ': ') : '') + escapeHtml(e.message) + '</li>';
                }).join('') + ((s.errorCount || 0) > 50 ? '<li>' + escapeHtml('… ve ' + fmtNum(s.errorCount - 50) + ' hata daha') + '</li>' : '') +
                '</ul></div></div>';
        }
        if (warnings.length) {
            out += '<div class="callout callout-warn" role="note"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><ul>' +
                warnings.map(function (w) { return '<li>' + escapeHtml(w) + '</li>'; }).join('') + '</ul></div>';
        }

        var ex = arr(s.excluded);
        if (ex.length) {
            out += '<h4>Hariç tutulanlar</h4>' + tableHtml('Hariç tutulan satırlar', ['Neden', 'Satır', 'Adet', 'Markalar'], ex.map(function (e) {
                return '<tr><th scope="row">' + escapeHtml(e.label) + '</th><td>' + fmtNum(e.rows) + '</td><td>' + fmtNum(e.units) + '</td><td>' +
                    escapeHtml(arr(e.brands).map(function (b) { return b.name + ' (' + b.units + ')'; }).join(', ')) + '</td></tr>';
            }).join(''));
        }

        var ub = arr(s.unmatchedBrands);
        if (ub.length) {
            out += '<h4>Tanınmayan markalar</h4><p class="field-help">Bir kez tanımladığınız eşleştirme sonraki aylarda otomatik uygulanır.</p>' +
                tableHtml('Tanınmayan markalar', ['Dosyadaki marka', 'Satır', 'Adet', 'Tipler', ''], ub.map(function (u, i) {
                    return '<tr><th scope="row">' + escapeHtml(u.raw) + '</th><td>' + fmtNum(u.rows) + '</td><td>' + fmtNum(u.units) + '</td><td>' +
                        escapeHtml(arr(u.models).slice(0, 6).map(function (m) { return m.name + ' (' + m.units + ')'; }).join(', ')) + '</td>' +
                        '<td><button type="button" class="btn btn-secondary btn-sm" data-act="tuik-brand-rule" data-i="' + i + '" aria-label="Tanımla: ' + escapeHtml(u.raw) + '">Tanımla</button></td></tr>';
                }).join(''));
        }
        var um = arr(s.unmatchedModels);
        if (um.length) {
            out += '<h4>Tanınmayan tipler</h4><p class="field-help">Bu satırların motor gücü ve kabin bilgisi bilinmediği için segment analizlerinde eksik kalır. Katalogdaki bir tipe eşleyin veya yeni tip olarak tanımlayın.</p>' +
                tableHtml('Tanınmayan tipler', ['Marka', 'Dosyadaki tip', 'Adet', 'Benzer tipler', ''], um.map(function (u, i) {
                    return '<tr><td>' + escapeHtml(u.brand) + '</td><th scope="row">' + escapeHtml(u.raw) +
                        (u.ambiguous ? ' ' + badge('warn', 'Birden fazla tipe uyuyor') : '') + '</th><td>' + fmtNum(u.units) + '</td><td>' +
                        escapeHtml(arr(u.suggestions).map(function (x) { return x.name; }).join(', ') || '—') + '</td>' +
                        '<td><button type="button" class="btn btn-secondary btn-sm" data-act="tuik-model-rule" data-i="' + i + '" aria-label="Tanımla: ' + escapeHtml(u.brand + ' ' + u.raw) + '">Tanımla</button></td></tr>';
                }).join(''));
        }

        arr(s.compare).forEach(function (c) {
            out += '<h4>' + escapeHtml(c.label + ' karşılaştırması') + '</h4>' +
                '<p>' + escapeHtml('Bu dosya: ' + fmtNum(c.units) + ' adet. ') +
                escapeHtml(c.prev.label + ': ' + numOrDash(c.prev.units) + ' adet ') + '(' + pctHtml(c.prev.changePct) + '). ' +
                escapeHtml(c.yoy.label + ': ' + numOrDash(c.yoy.units) + ' adet ') + '(' + pctHtml(c.yoy.changePct) + ').' +
                (c.existing ? ' ' + badge('warn', 'Veritabanında şu an ' + fmtNum(c.existing.units) + ' adet kayıtlı') : '') + '</p>' +
                tableHtml(c.label + ' marka karşılaştırması', ['Marka', 'Bu dosya', 'Şu an kayıtlı', 'Önceki ay', 'Değişim', 'Geçen yıl', 'Değişim'],
                    arr(c.brands).slice(0, 40).map(function (b) {
                        return '<tr><th scope="row">' + escapeHtml(b.brand) + '</th><td>' + fmtNum(b.units) + '</td><td>' + numOrDash(b.existingUnits) + '</td><td>' +
                            fmtNum(b.prevUnits) + '</td><td>' + pctHtml(b.prevChangePct) + '</td><td>' + fmtNum(b.yoyUnits) + '</td><td>' + pctHtml(b.yoyChangePct) + '</td></tr>';
                    }).join(''));
        });

        if (s.canCommit && !s.errorCount) {
            var unm = s.unmatchedCount || 0;
            var allowHtml = unm ? '<label class="check-label" for="tuik_allow"><input type="checkbox" id="tuik_allow"> <span>' +
                escapeHtml('Tanınmayan ' + fmtNum(s.unmatchedUnits || 0) + ' adedi de olduğu gibi aktar (segment bilgisi eksik kalır)') + '</span></label>' : '';
            if (s.blocked) {
                out += '<details class="tuik-advanced"><summary>İleri düzey: ayı tamamen yeniden yükle</summary>' +
                    '<p>Yalnızca TÜİK o ay için düzeltilmiş yeni bir dosya yayımladıysa kullanın. Ayın şu anki tüm TÜİK kayıtları silinir, yerine bu dosya yazılır ' +
                    've bu aya yapılmış düzeltmeler kapanır. Bir gerekçe yazmanız ve ayın adını elle yazarak onaylamanız istenir.</p>' +
                    '<div class="form-actions">' + allowHtml +
                    '<button type="button" class="btn btn-danger" data-act="tuik-replace"><i class="fas fa-rotate" aria-hidden="true"></i> Ayı yeniden yükle…</button></div></details>';
            } else {
                out += '<div class="form-actions">' + allowHtml +
                    '<button type="button" class="btn btn-primary" data-act="tuik-commit"><i class="fas fa-database" aria-hidden="true"></i> Onayla ve yaz</button></div>';
            }
        }
        return out;
    }

    function tuikRulesHtml() {
        var r = tuikSt.rules || {};
        var br = arr(r.brandRules);
        var mr = arr(r.modelRules);
        var rows = br.map(function (x) {
            return '<tr><td>Marka</td><th scope="row">' + escapeHtml(x.raw_name) + '</th><td>' + escapeHtml(TUIK_RULE_LABELS[x.action] || x.action) + '</td><td>' +
                escapeHtml(x.target_marka || '—') + '</td><td>' + escapeHtml(x.note || '') + '</td>' +
                '<td><button type="button" class="btn btn-ghost btn-sm" data-act="tuik-rule-del" data-kind="brand" data-id="' + escapeHtml(x.id) + '" data-name="' + escapeHtml(x.raw_name) + '">Sil</button></td></tr>';
        }).concat(mr.map(function (x) {
            return '<tr><td>' + escapeHtml('Tip · ' + x.marka) + '</td><th scope="row">' + escapeHtml(x.raw_name) + '</th><td>' + escapeHtml(TUIK_RULE_LABELS[x.action] || x.action) + '</td><td>' +
                escapeHtml(x.target_model || '—') + '</td><td>' + escapeHtml(x.note || '') + '</td>' +
                '<td><button type="button" class="btn btn-ghost btn-sm" data-act="tuik-rule-del" data-kind="model" data-id="' + escapeHtml(x.id) + '" data-name="' + escapeHtml(x.marka + ' ' + x.raw_name) + '">Sil</button></td></tr>';
        }));
        return '<section class="section"><h2>Eşleştirme kuralları</h2>' +
            '<p class="field-help">Kurallar yeni yüklemelerde otomatik uygulanır. Daha önce yazılmış ayları değiştirmez; o ayı yeniden yüklerseniz uygulanır.</p>' +
            tableHtml('Eşleştirme kuralları', ['Tür', 'Dosyadaki ad', 'İşlem', 'Hedef', 'Not', ''], rows.length ? rows.join('') : emptyRow(6, 'Henüz kural yok.')) +
            '</section>';
    }

    function tuikHistoryHtml() {
        var items = arr((tuikSt.status || {}).imports);
        return '<section class="section"><h2>Yükleme geçmişi</h2>' +
            tableHtml('Yükleme geçmişi', ['Tarih', 'Dönem', 'Tür', 'Dosya', 'Aktarılan', 'Hariç', 'Tanınmayan', 'Silinen eski veri', 'Yükleyen'], items.length ? items.map(function (x) {
                return '<tr><td>' + escapeHtml(fmtDateTime(x.created_at)) + '</td><th scope="row">' + escapeHtml(arr(x.periods).map(function (p) { return p.label; }).join(', ')) + '</th><td>' +
                    (x.mode === 'replace' ? badge('warn', 'Yeniden yükleme') + (x.reason ? '<br><span class="field-help">' + escapeHtml(x.reason) + '</span>' : '') : badge('info', 'Yeni ay')) + '</td><td>' +
                    escapeHtml(x.file_name || '—') + '</td><td>' + fmtNum(x.total_units) + '</td><td>' + fmtNum(x.excluded_units) + '</td><td>' + fmtNum(x.unmatched_units) + '</td><td>' +
                    fmtNum(x.replaced_units) + '</td><td>' + escapeHtml(x.created_by_email || '—') + '</td></tr>';
            }).join('') : emptyRow(9, 'Bu ekrandan henüz yükleme yapılmadı.')) +
            '</section>';
    }

    function tuikSetPreview(html) {
        var box = document.getElementById('tuik_preview');
        if (box) box.innerHTML = html;
    }

    async function tuikRunPreview() {
        if (!tuikSt.buf || tuikSt.busy) return;
        tuikSt.busy = true;
        tuikSt.summary = null;
        tuikSetPreview(loadingHtml('Dosya inceleniyor…'));
        try {
            var d = await tuikUpload(TUIK + '/preview');
            tuikSt.summary = d.summary;
            tuikSetPreview(tuikPreviewHtml(d.summary));
        } catch (e) {
            if (e && e.status === 401) return;
            tuikSt.summary = e && e.summary ? e.summary : null;
            tuikSetPreview('<div class="error-box" role="alert"><p>' + escapeHtml((e && e.message) || 'Dosya okunamadı.') + '</p></div>' +
                (tuikSt.summary ? tuikPreviewHtml(tuikSt.summary) : ''));
        } finally {
            tuikSt.busy = false;
        }
    }

    async function tuikReload() {
        try {
            var r = await Promise.all([api('GET', TUIK + '/status'), api('GET', TUIK + '/rules')]);
            tuikSt.status = r[0];
            tuikSt.rules = r[1];
        } catch (e) { /* ekran eski haliyle kalır */ }
        if (currentRoute().name === 'tuik') tuikDraw();
    }

    CHANGES['tuik-file'] = async function (input) {
        var f = input.files && input.files[0];
        tuikSt.file = null;
        tuikSt.buf = null;
        tuikSt.summary = null;
        var btn = document.querySelector('[data-act="tuik-preview"]');
        if (btn) btn.disabled = true;
        tuikSetPreview('');
        if (!f) return;
        if (f.size > 15 * 1048576) {
            toast('err', 'Dosya çok büyük (en fazla 15 MB).');
            return;
        }
        try {
            tuikSt.buf = await f.arrayBuffer();
            tuikSt.file = f;
        } catch (e) {
            toast('err', 'Dosya okunamadı.');
            return;
        }
        if (btn) btn.disabled = false;
        tuikRunPreview();
    };

    ACTIONS['tuik-preview'] = function () { tuikRunPreview(); };

    function tuikAllow(s) {
        var allowEl = document.getElementById('tuik_allow');
        var allow = !!(allowEl && allowEl.checked);
        if (s.unmatchedCount && !allow) {
            toast('err', 'Tanınmayan marka veya tipler var. Önce tanımlayın ya da olduğu gibi aktarmayı işaretleyin.');
            return null;
        }
        return { allow: allow };
    }

    async function tuikDoCommit(s, allow, extra) {
        tuikSetPreview(loadingHtml('Veritabanına yazılıyor…'));
        var q = '?sha=' + encodeURIComponent(s.file.sha256) + '&units=' + encodeURIComponent(s.totals.importedUnits) +
            '&unmatched=' + encodeURIComponent(s.unmatchedCount || 0) + (allow ? '&allow_unmatched=1' : '') + (extra || '');
        try {
            var d = await tuikUpload(TUIK + '/commit' + q);
            var r = d.result || {};
            toast('ok', arr(r.periods).map(function (p) { return p.label; }).join(', ') + (r.mode === 'replace' ? ' yeniden yüklendi: ' : ' yazıldı: ') + fmtNum(r.importedUnits) + ' adet.');
            tuikSt.summary = null;
            tuikSt.file = null;
            tuikSt.buf = null;
            await tuikReload();
        } catch (e) {
            if (e && e.status === 401) return;
            toast('err', (e && e.message) || 'Yazılamadı. Hiçbir değişiklik yapılmadı.');
            if (e && e.status === 409) tuikRunPreview();
            else tuikSetPreview(tuikPreviewHtml(s));
        }
    }

    ACTIONS['tuik-commit'] = async function (btn) {
        var s = tuikSt.summary;
        if (!s || !tuikSt.buf) return;
        var a = tuikAllow(s);
        if (!a) return;
        var msg = arr(s.periods).map(function (p) { return p.label + ': ' + fmtNum(p.units) + ' adet'; }).join(', ') + ' yazılacak.' +
            (a.allow && s.unmatchedCount ? ' Tanınmayan ' + fmtNum(s.unmatchedUnits || 0) + ' adet segment bilgisi olmadan aktarılacak.' : '');
        var ok = await confirmDialog('TÜİK verisini yaz', msg, 'Onayla ve yaz', false);
        if (!ok) return;
        btn.disabled = true;
        await tuikDoCommit(s, a.allow, '');
    };

    // Ayı tamamen yeniden yükleme: iki adımlı, gerekçeli
    ACTIONS['tuik-replace'] = async function (btn) {
        var s = tuikSt.summary;
        if (!s || !tuikSt.buf || !s.blocked) return;
        var a = tuikAllow(s);
        if (!a) return;
        var olds = arr(s.existingPeriods);
        var news = arr(s.periods);
        var step1 = await openFormDialog({
            title: 'Ayı yeniden yükle (1/2)',
            intro: olds.map(function (p) { return p.label + ' için şu an kayıtlı ' + fmtNum(p.units) + ' adet silinecek.'; }).join(' ') + ' ' +
                news.map(function (p) { return 'Yerine bu dosyadaki ' + fmtNum(p.units) + ' adet yazılacak.'; }).join(' ') +
                ' Bu aya daha önce yapılmış düzeltmeler kapanır ve artık geri alınamaz. Sadece birkaç kayıt hatalıysa bunun yerine "Yüklenmiş ayı düzelt" bölümünü kullanın.',
            fields: [
                { name: 'reason', label: 'Neden yeniden yüklüyorsunuz?', type: 'textarea', required: true, maxlength: 500, wide: true,
                    help: 'En az 10 karakter. Örnek: TÜİK bu ay için düzeltilmiş dosya yayımladı. Gerekçe yükleme geçmişinde ve kayıt defterinde saklanır.' },
                { name: 'understood', label: 'Ayın tüm TÜİK kayıtlarının silinip bu dosyayla değiştirileceğini anladım.', type: 'checkbox' }
            ],
            submitLabel: 'Devam et',
            danger: true,
            onSubmit: function (v) {
                if ((v.reason || '').length < 10) throw new Error('Gerekçe en az 10 karakter olmalı.');
                if (!v.understood) throw new Error('Devam etmek için "anladım" kutusunu işaretleyin.');
                return { reason: v.reason };
            }
        });
        if (!step1) return;
        var want = s.replaceConfirmText || '';
        var step2 = await openFormDialog({
            title: 'Ayı yeniden yükle (2/2)',
            intro: 'Son onay. Bu işlem geri alınamaz. Onaylamak için aşağıdaki kutuya ' + want + ' yazın.',
            fields: [{ name: 'confirm', label: 'Onay metni', type: 'text', required: true, maxlength: 100, help: 'Tam olarak şunu yazın: ' + want }],
            submitLabel: 'Sil ve yeniden yükle',
            danger: true,
            onSubmit: function (v) {
                if (tuikNorm(v.confirm) !== tuikNorm(want)) throw new Error('Yazdığınız metin eşleşmedi. Tam olarak ' + want + ' yazın.');
                return { confirm: v.confirm };
            }
        });
        if (!step2) return;
        btn.disabled = true;
        await tuikDoCommit(s, a.allow, '&mode=replace&reason=' + encodeURIComponent(step1.reason) + '&confirm=' + encodeURIComponent(step2.confirm));
    };

    function tuikNorm(v) {
        return String(v || '').replace(/\s+/g, ' ').trim().toLocaleUpperCase('tr-TR');
    }

    ACTIONS['tuik-brand-rule'] = async function (btn) {
        var u = arr(tuikSt.summary && tuikSt.summary.unmatchedBrands)[Number(btn.getAttribute('data-i'))];
        if (!u) return;
        var cat;
        try { cat = await api('GET', TUIK + '/catalog'); } catch (e) {
            if (e && e.status !== 401) toast('err', e.message || 'Katalog yüklenemedi.');
            return;
        }
        var brandOpts = [{ value: '', label: 'Seçin' }].concat(arr(cat.brands).map(function (b) { return { value: b, label: b }; }));
        var saved = await openFormDialog({
            title: 'Marka tanımla: ' + u.raw,
            intro: 'Dosyada ' + fmtNum(u.units) + ' adet. Bu kural sonraki aylarda da otomatik uygulanır.',
            fields: [
                { name: 'action', label: 'Ne yapılsın?', type: 'select', options: TUIK_BRAND_ACTIONS, value: 'alias', required: true },
                { name: 'target', label: 'Eşlenecek marka', type: 'select', options: brandOpts, value: arr(u.suggestions)[0] || '', help: 'Yalnızca "Var olan bir markaya eşle" için. Benzer ada sahip marka önceden seçilir; kontrol edin.' },
                { name: 'note', label: 'Not (isteğe bağlı)', type: 'text', maxlength: 300 }
            ],
            submitLabel: 'Kaydet',
            onSubmit: async function (v) {
                if (v.action === 'alias' && !v.target) {
                    var err = new Error('Eşlenecek markayı seçin.');
                    throw err;
                }
                await api('POST', TUIK + '/rules/brand', { raw: u.raw, action: v.action, target: v.action === 'alias' ? v.target : null, note: v.note });
                return true;
            }
        });
        if (saved) {
            toast('ok', 'Kural kaydedildi.');
            await tuikAfterRule();
        }
    };

    ACTIONS['tuik-model-rule'] = async function (btn) {
        var u = arr(tuikSt.summary && tuikSt.summary.unmatchedModels)[Number(btn.getAttribute('data-i'))];
        if (!u) return;
        var cat;
        try { cat = await api('GET', TUIK + '/catalog?brand=' + encodeURIComponent(u.brand)); } catch (e) {
            if (e && e.status !== 401) toast('err', e.message || 'Katalog yüklenemedi.');
            return;
        }
        var models = arr(cat.models);
        var sugg = arr(u.suggestions).map(function (x) { return x.name; });
        var seen = {};
        var opts = [{ value: '', label: 'Seçin' }];
        sugg.concat(models.map(function (m) { return m.name; })).forEach(function (n) {
            if (seen[n]) return;
            seen[n] = true;
            var m = models.filter(function (x) { return x.name === n; })[0];
            opts.push({ value: n, label: n + (m && m.hp ? ' (' + m.hp + ' HP)' : '') + (sugg.indexOf(n) !== -1 ? ' · benzer' : '') });
        });
        var saved = await openFormDialog({
            title: 'Tip tanımla: ' + u.brand + ' ' + u.raw,
            intro: 'Dosyada ' + fmtNum(u.units) + ' adet. Katalogdaki bir tipe eşleyin ya da yeni tip olarak teknik bilgileriyle ekleyin. Kural sonraki aylarda da uygulanır.',
            fields: [
                { name: 'action', label: 'Ne yapılsın?', type: 'select', required: true, value: models.length ? 'alias' : 'new',
                    options: [{ value: 'alias', label: 'Katalogdaki bir tipe eşle' }, { value: 'new', label: 'Yeni tip olarak ekle' }] },
                { name: 'target', label: 'Eşlenecek tip', type: 'select', options: opts, wide: true, help: 'Yalnızca eşleme için. "Benzer" olanlar ada göre önerilir; kontrol edin.' },
                { name: 'motor_gucu_hp', label: 'Motor gücü (HP)', type: 'number', min: 1, max: 1000, help: 'Yeni tip için. Segment analizi bu değere göre yapılır.' },
                { name: 'cekis_tipi', label: 'Çekiş', type: 'select', options: [{ value: '', label: 'Bilinmiyor' }, { value: '4wd', label: '4WD' }, { value: '2wd', label: '2WD' }] },
                { name: 'koruma', label: 'Koruma', type: 'select', options: [{ value: '', label: 'Bilinmiyor' }, { value: 'Kabin', label: 'Kabinli' }, { value: 'Rops', label: 'Rollbar (ROPS)' }] },
                { name: 'kullanim_alani', label: 'Kullanım alanı', type: 'select', options: [{ value: '', label: 'Bilinmiyor' }, { value: 'Tarla', label: 'Tarla' }, { value: 'Bahçe', label: 'Bahçe' }] },
                { name: 'vites_sayisi', label: 'Vites (ör. 12+12)', type: 'text', maxlength: 20 },
                { name: 'model', label: 'Model adı (isteğe bağlı)', type: 'text', maxlength: 200, value: u.raw },
                { name: 'note', label: 'Not (isteğe bağlı)', type: 'text', maxlength: 300, wide: true }
            ],
            submitLabel: 'Kaydet',
            onSubmit: async function (v) {
                if (v.action === 'alias' && !v.target) throw new Error('Eşlenecek tipi seçin.');
                var body = { brand: u.brand, raw: u.raw, action: v.action, target: v.action === 'alias' ? v.target : null, note: v.note };
                if (v.action === 'new') {
                    body.teknik = { motor_gucu_hp: v.motor_gucu_hp, cekis_tipi: v.cekis_tipi, koruma: v.koruma, kullanim_alani: v.kullanim_alani,
                        vites_sayisi: v.vites_sayisi, model: v.model };
                }
                await api('POST', TUIK + '/rules/model', body);
                return true;
            }
        });
        if (saved) {
            toast('ok', 'Kural kaydedildi.');
            await tuikAfterRule();
        }
    };

    // Kural kaydedildikten sonra listeyi tazele ve dosyayı yeniden önizle
    async function tuikAfterRule() {
        await tuikReload();
        if (tuikSt.buf) await tuikRunPreview();
    }

    ACTIONS['tuik-rule-del'] = async function (btn) {
        var kind = btn.getAttribute('data-kind');
        var id = btn.getAttribute('data-id');
        var name = btn.getAttribute('data-name') || '';
        var ok = await confirmDialog('Kuralı sil', '"' + name + '" kuralı silinsin mi? Yeni tip olarak eklenmişse o tipin teknik kaydı da silinir. Daha önce yazılmış aylar değişmez.', 'Sil', true);
        if (!ok) return;
        var done = await action(function () { return api('DELETE', TUIK + '/rules/' + encodeURIComponent(kind) + '/' + encodeURIComponent(id)); }, 'Kural silindi.');
        if (done) await tuikAfterRule();
    };

    /* ---------- TÜİK: yüklenmiş ayı düzelt ---------- */

    var TC_FIELDS = ['sehir_kodu', 'marka', 'tuik_model_adi', 'model_yili', 'motor_hacmi_cc', 'renk', 'satis_adet'];
    var tcSt = { months: null, provinces: [], brands: [], sel: null, f: { il: '', marka: '', tip: '' }, page: 1, rows: null, corr: null };

    function tcKey(y, m) { return y && m ? String(y) + '-' + String(m) : ''; }

    async function renderTuikFix(seq) {
        setTitle('TÜİK Verisi · Düzeltme');
        setView(loadingHtml());
        var r = await Promise.all([api('GET', TUIK + '/months'), api('GET', TUIK + '/catalog')]);
        if (seq !== state.seq) return;
        tcSt.months = arr(r[0].months);
        tcSt.provinces = arr(r[0].provinces);
        tcSt.brands = arr(r[1].brands);
        var keep = tcSt.sel && tcSt.months.some(function (m) { return tcKey(m.year, m.month) === tcKey(tcSt.sel.year, tcSt.sel.month); });
        if (!keep) tcSt.sel = null;
        tcSt.rows = null;
        tcSt.corr = null;
        tcDraw();
        if (tcSt.sel) await tcLoad();
    }

    function tcMonth() {
        if (!tcSt.sel) return null;
        var k = tcKey(tcSt.sel.year, tcSt.sel.month);
        return tcSt.months.filter(function (m) { return tcKey(m.year, m.month) === k; })[0] || null;
    }

    function tcDraw() {
        var m = tcMonth();
        var monthOpts = [['', 'Ay seçin']].concat(tcSt.months.map(function (x) {
            return [tcKey(x.year, x.month), x.label + ' · ' + fmtNum(x.units) + ' adet' + (x.corrections ? ' · ' + fmtNum(x.corrections) + ' düzeltme' : '')];
        }));
        var html = tuikTabsHtml('fix') +
            '<div class="callout callout-info" role="note"><i class="fas fa-circle-info" aria-hidden="true"></i>' +
            '<p>Daha önce yüklenmiş bir ayda hatalı kayıt bulduysanız burada tek tek düzeltin. Üç adımı izleyin: ayı seçin, hatalı kaydı bulun, Düzelt veya Kaldır\'a basın. ' +
            'Her düzeltme kim, ne zaman, eski ve yeni değer bilgisiyle kayda geçer ve istediğiniz an geri alınabilir. Raporlar düzeltmeden hemen sonra güncellenir.</p></div>' +
            '<section class="section"><h2>1. Ayı seçin</h2>' +
            (tcSt.months.length
                ? '<div class="field"><label for="tc_month">Düzeltilecek ay</label><select id="tc_month" data-change="tc-month">' + selectOptions(monthOpts, m ? tcKey(m.year, m.month) : '') + '</select></div>' +
                    (m ? '<p class="field-help">' + escapeHtml(m.label + ': ' + fmtNum(m.rows) + ' kayıt, toplam ' + fmtNum(m.units) + ' adet.' +
                        (m.lastImport ? ' Son yükleme ' + fmtDateTime(m.lastImport.created_at) + (m.lastImport.file_name ? ' (' + m.lastImport.file_name + ')' : '') + '.' : '')) + '</p>' : '')
                : '<p>Veritabanında henüz TÜİK verisi yok. Önce "Yeni ay yükle" bölümünden bir ay yükleyin.</p>') +
            '</section>';
        if (m) {
            html += '<section class="section"><h2>2. Hatalı kaydı bulun</h2>' +
                '<form class="filter-form" data-form="tc-search" role="search" aria-label="Kayıt arama">' +
                '<div class="field"><label for="tc_il">İl</label><select id="tc_il" name="il">' +
                selectOptions([['', 'Tüm iller']].concat(tcSt.provinces.map(function (p) { return [String(p.code), String(p.code).padStart(2, '0') + ' ' + p.name]; })), tcSt.f.il) + '</select></div>' +
                '<div class="field"><label for="tc_marka">Marka</label><select id="tc_marka" name="marka">' +
                selectOptions([['', 'Tüm markalar']].concat(tcSt.brands.map(function (b) { return [b, b]; })), tcSt.f.marka) + '</select></div>' +
                '<div class="field"><label for="tc_tip">Tip (adının bir kısmı yeterli)</label><input type="search" id="tc_tip" name="tip" maxlength="100" autocomplete="off" value="' + escapeHtml(tcSt.f.tip) + '" placeholder="Örnek: 6055"></div>' +
                '<button type="submit" class="btn btn-secondary"><i class="fas fa-magnifying-glass" aria-hidden="true"></i> Ara</button>' +
                '</form>' +
                '<div id="tc_rows" aria-live="polite">' + (tcSt.rows ? tcRowsHtml() : '') + '</div></section>' +
                '<section class="section"><h2>3. Yapılan düzeltmeler</h2>' +
                '<p class="field-help">Yanlış bir düzeltmeyi "Geri al" ile eski haline döndürebilirsiniz. Aynı kayıtta birden fazla düzeltme varsa en sondan başlayarak geri alınır.</p>' +
                '<div id="tc_corr" aria-live="polite">' + (tcSt.corr ? tcCorrHtml() : loadingHtml()) + '</div></section>';
        }
        setView(html);
    }

    function tcCell(v) {
        return v === null || v === undefined || v === '' ? '—' : escapeHtml(v);
    }

    function tcRowsHtml() {
        var d = tcSt.rows || {};
        var rows = arr(d.rows);
        var pages = Math.max(1, Math.ceil((d.total || 0) / (d.pageSize || 50)));
        return '<p>' + escapeHtml('Bulunan: ' + fmtNum(d.total || 0) + ' kayıt, ' + fmtNum(d.units || 0) + ' adet.') + '</p>' +
            tableHtml('Kayıtlar', ['İl', 'Marka', 'Tip', 'Model yılı', 'Motor (cc)', 'Renk', 'Adet', ''], rows.length ? rows.map(function (r, i) {
                return '<tr><td>' + escapeHtml(String(r.sehir_kodu).padStart(2, '0') + ' ' + (r.sehir_adi || '')) + '</td><td>' + tcCell(r.marka) + '</td><th scope="row">' + tcCell(r.tuik_model_adi) + '</th><td>' +
                    tcCell(r.model_yili) + '</td><td>' + tcCell(r.motor_hacmi_cc) + '</td><td>' + tcCell(r.renk) + '</td><td>' + fmtNum(r.satis_adet) + '</td>' +
                    '<td class="row-actions"><button type="button" class="btn btn-secondary btn-sm" data-act="tc-edit" data-i="' + i + '" aria-label="' + escapeHtml('Düzelt: ' + r.marka + ' ' + r.tuik_model_adi + ', ' + (r.sehir_adi || '')) + '">Düzelt</button> ' +
                    '<button type="button" class="btn btn-ghost btn-sm" data-act="tc-del" data-i="' + i + '" aria-label="' + escapeHtml('Kaldır: ' + r.marka + ' ' + r.tuik_model_adi + ', ' + (r.sehir_adi || '')) + '">Kaldır</button></td></tr>';
            }).join('') : emptyRow(8, 'Bu ölçütlere uyan kayıt yok. Filtreleri gevşetip yeniden arayın.')) +
            (pages > 1 ? '<nav class="pager" aria-label="Sayfalama">' +
                '<button type="button" class="btn btn-secondary" data-act="tc-page" data-page="' + (d.page - 1) + '"' + (d.page <= 1 ? ' disabled' : '') + '>Önceki</button>' +
                '<span class="pager-text">Sayfa ' + d.page + ' / ' + pages + '</span>' +
                '<button type="button" class="btn btn-secondary" data-act="tc-page" data-page="' + (d.page + 1) + '"' + (d.page >= pages ? ' disabled' : '') + '>Sonraki</button></nav>' : '');
    }

    function tcCorrHtml() {
        var items = arr((tcSt.corr || {}).corrections);
        return tableHtml('Yapılan düzeltmeler', ['Tarih', 'Kayıt', 'Ne değişti', 'Gerekçe', 'Yapan', 'Durum', ''], items.length ? items.map(function (c) {
            var r = c.row || {};
            var what = c.action === 'delete'
                ? 'Kayıt kaldırıldı (' + fmtNum(r.satis_adet) + ' adet)'
                : arr(c.changes).map(function (x) { return x.label + ': ' + (x.old === null || x.old === undefined || x.old === '' ? '—' : x.old) + ' → ' + (x.new === null || x.new === undefined || x.new === '' ? '—' : x.new); }).join('; ');
            var status = c.closed_reason === 'undone'
                ? badge('info', 'Geri alındı') + (c.undo_reason ? '<br><span class="field-help">' + escapeHtml(c.undo_reason) + '</span>' : '')
                : c.closed_reason === 'replaced' ? badge('warn', 'Ay yeniden yüklendi') : badge('ok', 'Geçerli');
            return '<tr><td>' + escapeHtml(fmtDateTime(c.created_at)) + '</td><th scope="row">' + escapeHtml((r.sehir_adi || '') + ' · ' + (r.marka || '') + ' ' + (r.tuik_model_adi || '')) + '</th><td>' +
                escapeHtml(what) + '<br><span class="field-help">' + escapeHtml('Ay toplamı ' + fmtNum(c.unitsBefore) + ' → ' + fmtNum(c.unitsAfter) + ' adet') + '</span></td><td>' + escapeHtml(c.reason || '') + '</td><td>' +
                escapeHtml(c.created_by_email || '—') + '</td><td>' + status + '</td><td>' +
                (c.canUndo ? '<button type="button" class="btn btn-secondary btn-sm" data-act="tc-undo" data-id="' + escapeHtml(c.id) + '">Geri al</button>' : '') + '</td></tr>';
        }).join('') : emptyRow(7, 'Bu ayda henüz düzeltme yapılmadı.'));
    }

    async function tcLoad() {
        await Promise.all([tcLoadRows(), tcLoadCorr()]);
    }

    async function tcLoadRows() {
        var m = tcMonth();
        if (!m) return;
        var box = document.getElementById('tc_rows');
        if (box) box.innerHTML = loadingHtml('Kayıtlar aranıyor…');
        try {
            tcSt.rows = await api('GET', TUIK + '/rows' + buildQuery({ year: m.year, month: m.month, il: tcSt.f.il, marka: tcSt.f.marka, tip: tcSt.f.tip, page: tcSt.page }));
            box = document.getElementById('tc_rows');
            if (box) box.innerHTML = tcRowsHtml();
        } catch (e) {
            if (e && e.status === 401) return;
            box = document.getElementById('tc_rows');
            if (box) box.innerHTML = errorHtml(e && e.message);
        }
    }

    async function tcLoadCorr() {
        var m = tcMonth();
        if (!m) return;
        try {
            tcSt.corr = await api('GET', TUIK + '/corrections' + buildQuery({ year: m.year, month: m.month }));
            var box = document.getElementById('tc_corr');
            if (box) box.innerHTML = tcCorrHtml();
        } catch (e) {
            if (e && e.status === 401) return;
            var b2 = document.getElementById('tc_corr');
            if (b2) b2.innerHTML = errorHtml(e && e.message);
        }
    }

    // Bir değişiklikten sonra ay toplamlarını ve listeleri tazeler
    async function tcRefresh() {
        try {
            var r = await api('GET', TUIK + '/months');
            tcSt.months = arr(r.months);
        } catch (e) { /* liste eski haliyle kalır */ }
        if (currentRoute().name !== 'tuik' || currentRoute().id !== 'duzelt') return;
        tcDraw();
        await tcLoad();
    }

    function tcExpect(r) {
        var o = {};
        TC_FIELDS.forEach(function (f) { o[f] = r[f] === undefined ? null : r[f]; });
        return o;
    }

    function tcStr(v) { return v === null || v === undefined ? '' : String(v); }

    function tcDoneToast(verb, d) {
        toast('ok', verb + ' ' + (d.period ? d.period.label + ' toplamı: ' : 'Ay toplamı: ') + fmtNum(d.unitsBefore) + ' → ' + fmtNum(d.unitsAfter) + ' adet.');
    }

    // Yazma isteği: sonucu döndürür; kayıt bu arada değiştiyse pencereyi kapatıp listeyi tazelemek için işaret döner
    async function tcPost(path, body) {
        try {
            var d = await api('POST', path, body);
            return d && d.result ? d.result : d;
        } catch (e) {
            if (e && e.status === 409 && e.code === 'stale') return { stale: true, message: e.message };
            throw e;
        }
    }

    async function tcAfterWrite(done, verb) {
        if (!done) return;
        if (done.stale) toast('err', done.message || 'Kayıt bu arada değişmiş. Liste yenilendi.');
        else tcDoneToast(verb, done);
        await tcRefresh();
    }

    CHANGES['tc-month'] = async function (sel) {
        var v = String(sel.value || '');
        var parts = v.split('-');
        tcSt.sel = v ? { year: Number(parts[0]), month: Number(parts[1]) } : null;
        tcSt.f = { il: '', marka: '', tip: '' };
        tcSt.page = 1;
        tcSt.rows = null;
        tcSt.corr = null;
        tcDraw();
        if (tcSt.sel) await tcLoad();
        var next = document.getElementById('tc_il');
        if (next) next.focus();
    };

    FORMS['tc-search'] = function (form) {
        tcSt.f = {
            il: String((form.querySelector('[name="il"]') || {}).value || ''),
            marka: String((form.querySelector('[name="marka"]') || {}).value || ''),
            tip: String((form.querySelector('[name="tip"]') || {}).value || '').trim()
        };
        tcSt.page = 1;
        tcLoadRows();
    };

    ACTIONS['tc-page'] = function (btn) {
        tcSt.page = Math.max(1, Number(btn.getAttribute('data-page')) || 1);
        tcLoadRows();
    };

    ACTIONS['tc-goto'] = function (btn) {
        tcSt.sel = { year: Number(btn.getAttribute('data-y')), month: Number(btn.getAttribute('data-m')) };
        tcSt.f = { il: '', marka: '', tip: '' };
        tcSt.page = 1;
        location.hash = '#/tuik/duzelt';
    };

    ACTIONS['tc-edit'] = async function (btn) {
        var r = arr(tcSt.rows && tcSt.rows.rows)[Number(btn.getAttribute('data-i'))];
        if (!r) return;
        var m = tcMonth();
        var brandOpts = tcSt.brands.indexOf(r.marka) === -1 ? [r.marka].concat(tcSt.brands) : tcSt.brands;
        var done = await openFormDialog({
            title: 'Kaydı düzelt',
            intro: (m ? m.label + ' · ' : '') + (r.sehir_adi || '') + ' · ' + r.marka + ' ' + r.tuik_model_adi + ' · ' + fmtNum(r.satis_adet) + ' adet. ' +
                'Yalnızca yanlış olan alanı değiştirin, gerekçeyi yazın ve Kaydet\'e basın. Sonradan geri alabilirsiniz.',
            fields: [
                { name: 'sehir_kodu', label: 'İl', type: 'select', value: tcStr(r.sehir_kodu),
                    options: tcSt.provinces.map(function (p) { return { value: String(p.code), label: String(p.code).padStart(2, '0') + ' ' + p.name }; }) },
                { name: 'marka', label: 'Marka', type: 'select', value: r.marka, options: brandOpts.map(function (b) { return { value: b, label: b }; }) },
                { name: 'tuik_model_adi', label: 'Tip', type: 'text', value: tcStr(r.tuik_model_adi), maxlength: 200, wide: true,
                    help: 'Katalogdaki tip adını yazın. Bulunamazsa benzer tipler önerilir. Markayı değiştirirseniz tipi de o markanın tipine göre yazın.' },
                { name: 'model_yili', label: 'Model yılı', type: 'text', value: tcStr(r.model_yili), maxlength: 4, help: 'Boş bırakılabilir.' },
                { name: 'motor_hacmi_cc', label: 'Motor hacmi (cc)', type: 'text', value: tcStr(r.motor_hacmi_cc), maxlength: 20 },
                { name: 'renk', label: 'Renk', type: 'text', value: tcStr(r.renk), maxlength: 100 },
                { name: 'satis_adet', label: 'Adet', type: 'number', value: tcStr(r.satis_adet), min: 1, max: 100000, required: true },
                { name: 'reason', label: 'Neden düzeltiyorsunuz?', type: 'textarea', required: true, maxlength: 500, wide: true,
                    help: 'Örnek: TÜİK düzeltme listesinde bu kayıt Ankara olarak geçiyor.' }
            ],
            submitLabel: 'Kaydet',
            onSubmit: async function (v) {
                var changes = {};
                TC_FIELDS.forEach(function (f) {
                    if (tcStr(v[f]).trim() !== tcStr(r[f]).trim()) changes[f] = v[f];
                });
                if (!Object.keys(changes).length) throw new Error('Hiçbir alanı değiştirmediniz.');
                if ((v.reason || '').length < 5) throw new Error('Gerekçe en az 5 karakter olmalı.');
                return tcPost(TUIK + '/rows/' + encodeURIComponent(r.id) + '/correct', { expect: tcExpect(r), changes: changes, reason: v.reason });
            }
        });
        await tcAfterWrite(done, 'Kayıt düzeltildi.');
    };

    ACTIONS['tc-del'] = async function (btn) {
        var r = arr(tcSt.rows && tcSt.rows.rows)[Number(btn.getAttribute('data-i'))];
        if (!r) return;
        var done = await openFormDialog({
            title: 'Kaydı kaldır',
            intro: (r.sehir_adi || '') + ' · ' + r.marka + ' ' + r.tuik_model_adi + ' · ' + fmtNum(r.satis_adet) + ' adet kayıttan kaldırılacak ve ay toplamı ' +
                fmtNum(r.satis_adet) + ' adet azalacak. Bu işlem kayda geçer ve "Yapılan düzeltmeler" listesinden geri alınabilir.',
            fields: [{ name: 'reason', label: 'Neden kaldırıyorsunuz?', type: 'textarea', required: true, maxlength: 500, wide: true, help: 'Örnek: Aynı kayıt iki kez girilmiş.' }],
            submitLabel: 'Kaldır',
            danger: true,
            onSubmit: async function (v) {
                if ((v.reason || '').length < 5) throw new Error('Gerekçe en az 5 karakter olmalı.');
                return tcPost(TUIK + '/rows/' + encodeURIComponent(r.id) + '/delete', { expect: tcExpect(r), reason: v.reason });
            }
        });
        await tcAfterWrite(done, 'Kayıt kaldırıldı.');
    };

    ACTIONS['tc-undo'] = async function (btn) {
        var id = btn.getAttribute('data-id');
        var c = arr(tcSt.corr && tcSt.corr.corrections).filter(function (x) { return String(x.id) === String(id); })[0];
        if (!c) return;
        var done = await openFormDialog({
            title: 'Düzeltmeyi geri al',
            intro: 'Bu düzeltme geri alınacak ve kayıt düzeltmeden önceki haline dönecek. Geri alma da kayda geçer.',
            fields: [{ name: 'reason', label: 'Neden geri alıyorsunuz?', type: 'textarea', required: true, maxlength: 500, wide: true, help: 'Örnek: Yanlış kayıt düzeltilmişti.' }],
            submitLabel: 'Geri al',
            onSubmit: async function (v) {
                if ((v.reason || '').length < 5) throw new Error('Gerekçe en az 5 karakter olmalı.');
                return tcPost(TUIK + '/corrections/' + encodeURIComponent(id) + '/undo', { reason: v.reason });
            }
        });
        await tcAfterWrite(done, 'Düzeltme geri alındı.');
    };

    /* ---------- Başlat ---------- */

    function init() {
        viewEl = document.getElementById('view');
        regionEl = document.getElementById('toastRegion');
        viewEl.addEventListener('click', onViewClick);
        viewEl.addEventListener('submit', onViewSubmit);
        viewEl.addEventListener('change', onViewChange);
        viewEl.addEventListener('keydown', onViewKeydown);
        document.getElementById('btnLogout').addEventListener('click', logout);
        loadMe();
    }

    document.addEventListener('DOMContentLoaded', init);
})();
