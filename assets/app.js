// Autofinance UI. Depends on AFCore (core.js) and AF_I18N (i18n.js).
(function () {
  'use strict';
  const C = window.AFCore;
  const STORAGE_KEY = 'autofinance-portfolio-v3';
  const LANG_KEY = 'autofinance-lang';
  const VIEWS = ['today', 'contracts', 'payments', 'risk', 'analytics'];

  // ---------- state ----------
  let lang = localStorage.getItem(LANG_KEY) === 'en' ? 'en' : 'ru';
  let contracts = [];
  let currentView = 'today';
  let queueFilter = 'all';
  let contractScope = 'open';
  let ledgerLimit = 40;
  let detailId = null;
  let scheduleDraft = null;
  let loaded = false;
  const pending = new Set();
  const dirtyDialogs = new Set();
  const asOf = C.today();
  const todayISO = C.isoDate(asOf);
  const $ = (id) => document.getElementById(id);

  // ---------- i18n ----------
  function t(key, vars) {
    const dict = window.AF_I18N[lang] || window.AF_I18N.ru;
    let text = dict[key] ?? window.AF_I18N.ru[key] ?? key;
    if (vars) Object.entries(vars).forEach(([k, v]) => { text = text.replaceAll(`{${k}}`, v); });
    return text;
  }
  function applyTranslations(root = document) {
    document.documentElement.lang = lang;
    root.querySelectorAll('[data-i18n]').forEach((el) => { el.textContent = t(el.dataset.i18n); });
    root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => { el.placeholder = t(el.dataset.i18nPlaceholder); });
    root.querySelectorAll('[data-i18n-title]').forEach((el) => { el.title = t(el.dataset.i18nTitle); el.setAttribute('aria-label', t(el.dataset.i18nTitle)); });
    root.querySelectorAll('[data-i18n-aria]').forEach((el) => { el.setAttribute('aria-label', t(el.dataset.i18nAria)); });
    document.querySelectorAll('.lang-btn').forEach((b) => b.classList.toggle('active', b.dataset.lang === lang));
  }
  const statusKey = { Current: 'status_current', Watch: 'status_watch', 'At risk': 'status_at_risk', Critical: 'status_critical', Closed: 'status_closed' };
  const statusTone = { Current: 'green', Watch: 'blue', 'At risk': 'yellow', Critical: 'red', Closed: 'grey' };
  const assetKey = { Car: 'asset_car', 'Commercial vehicle': 'asset_commercial', 'Real estate': 'asset_realestate', Other: 'asset_other' };
  const statusLabel = (s) => t(statusKey[s] || s);
  const assetLabel = (a) => t(assetKey[a] || 'asset_other');
  const methodLabel = (m) => t({ cash: 'method_cash', transfer: 'method_transfer', card: 'method_card', other: 'method_other', import: 'method_import' }[m] || 'method_other');

  // ---------- formatting ----------
  const money0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const money2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const locale = () => (lang === 'ru' ? 'ru-RU' : 'en-GB');
  function money(value) { const v = Number(value) || 0; return Math.abs(v % 1) > 0.004 ? money2.format(v) : money0.format(v); }
  function compact(value) {
    const v = Number(value) || 0, abs = Math.abs(v);
    if (abs >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
    if (abs >= 1e4) return `$${(v / 1e3).toFixed(abs >= 1e5 ? 0 : 1)}K`;
    return money0.format(v);
  }
  function fmtDate(value, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
    const d = C.parseISO(value);
    return d && !Number.isNaN(d.getTime()) ? new Intl.DateTimeFormat(locale(), opts).format(d) : '—';
  }
  const fmtShort = (v) => fmtDate(v, { day: 'numeric', month: 'short' });
  const monthName = (d, style = 'long') => new Intl.DateTimeFormat(locale(), { month: style }).format(d);
  const pct = (v, digits = 1) => `${(Number(v) || 0).toFixed(digits)}%`;
  function esc(value) { return String(value ?? '').replace(/[&<>'"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch])); }
  function plural(n, forms) { // forms: [one, few, many] for ru; [one, many] for en
    if (lang !== 'ru') return n === 1 ? forms[0] : forms[forms.length - 1];
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return forms[0];
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return forms[1];
    return forms[2];
  }
  const contractsWord = (n) => `${n} ${plural(n, t('w_contracts').split('|'))}`;
  const daysWord = (n) => `${num0.format(n)} ${plural(n, t('w_days').split('|'))}`;

  // ---------- icons (one 1.75 stroke family) ----------
  const P = {
    inbox: '<path d="M4 13h4l1.5 2.5h5L16 13h4"/><path d="M5.5 5.5h13L20 13v5.5H4V13z"/>',
    file: '<path d="M14 3.5H7a1.5 1.5 0 0 0-1.5 1.5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3.5V8h4.5M9 12.5h6M9 16h4"/>',
    wallet: '<path d="M4.5 7.5h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-14a1 1 0 0 1-1-1v-12a2 2 0 0 1 2-2h11"/><path d="M15.5 13.5h1.5"/>',
    pulse: '<path d="M3.5 12h4l2-5 4 10 2-5h5"/>',
    chart: '<path d="M4 20V4M4 20h16"/><path d="M8 16v-4M12 16V8M16 16v-6"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2"/>',
    download: '<path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/>',
    upload: '<path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 19.5h14"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    logout: '<path d="M14.5 4.5h4v15h-4M10 8l-4 4 4 4M6 12h10"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    edit: '<path d="M4.5 19.5 5.5 15 15.5 5a2.1 2.1 0 0 1 3 3l-10 10z"/><path d="m13.5 7 3 3"/>',
    trash: '<path d="M5 7h14M10 7V4.5h4V7M7 7l1 12.5h8L17 7"/>',
    print: '<path d="M7 9V4h10v5M7 16.5H5a1.5 1.5 0 0 1-1.5-1.5v-4.5A1.5 1.5 0 0 1 5 9h14a1.5 1.5 0 0 1 1.5 1.5V15a1.5 1.5 0 0 1-1.5 1.5h-2"/><path d="M7 13.5h10V20H7z"/>',
    more: '<circle cx="6" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18" cy="12" r="1.2"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    undo: '<path d="M9 14 4.5 9.5 9 5"/><path d="M4.5 9.5H14a5.5 5.5 0 0 1 0 11h-3"/>',
    car: '<path d="M5 15.5 6.5 10a2 2 0 0 1 1.9-1.5h7.2a2 2 0 0 1 1.9 1.5l1.5 5.5"/><path d="M3.5 15.5h17v3h-17zM6.5 18.5v1.5M17.5 18.5v1.5"/><circle cx="7.5" cy="15.5" r=".6"/><circle cx="16.5" cy="15.5" r=".6"/>',
    truck: '<path d="M3.5 6.5h10v10h-10zM13.5 10h4l3 3.5v3h-7"/><circle cx="7" cy="17.5" r="1.7"/><circle cx="17" cy="17.5" r="1.7"/>',
    home: '<path d="M4 11 12 4.5l8 6.5"/><path d="M6 9.5v10h12v-10M10 19.5v-5h4v5"/>',
    box: '<path d="M4 8 12 4l8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>',
    chevron: '<path d="m9 6 6 6-6 6"/>',
  };
  function icon(name, size = 18) {
    return `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[name] || P.box}</svg>`;
  }
  function hydrateIcons(root = document) {
    root.querySelectorAll('[data-icon]').forEach((el) => { if (!el.firstElementChild) el.innerHTML = icon(el.dataset.icon, Number(el.dataset.size) || 18); });
  }
  const assetIcon = (type) => icon(type === 'Real estate' ? 'home' : type === 'Commercial vehicle' ? 'truck' : type === 'Car' ? 'car' : 'box', 18);

  // ---------- data ----------
  function cached() { try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); } catch { return null; } }
  function cacheWrite() { try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ savedAt: new Date().toISOString(), contracts })); } catch { /* quota */ } }
  function showBanner(text) { const el = $('syncBanner'); if (!text) { el.hidden = true; return; } el.textContent = text; el.hidden = false; }

  // Neon is the source of truth. A cached copy is shown only with a visible
  // warning; nothing is ever silently replaced by bundled sample data.
  async function loadContracts() {
    try {
      const res = await fetch('/api/contracts', { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error(`API ${res.status}`);
      const data = await res.json();
      contracts = Array.isArray(data.contracts) ? data.contracts : [];
      showBanner('');
      cacheWrite();
    } catch (err) {
      console.warn('Load failed:', err.message);
      const c = cached();
      contracts = c?.contracts || [];
      showBanner(c ? t('banner_cached', { date: new Date(c.savedAt).toLocaleString(locale()) }) : t('banner_offline'));
    }
    contracts.forEach((c) => C.recalculate(c, asOf));
    loaded = true;
  }

  async function saveContracts(changed) {
    const list = Array.isArray(changed) ? changed : [changed];
    const res = await fetch('/api/contracts', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contracts: list }) });
    const result = await res.json().catch(() => ({}));
    if (res.status !== 200 || result.errors?.length) {
      throw new Error(result.errors?.map((e) => `${e.id || 'record'}: ${e.error}`).join('; ') || result.error || `API ${res.status}`);
    }
    list.forEach((saved) => {
      C.recalculate(saved, asOf);
      const i = contracts.findIndex((c) => c.id === saved.id);
      if (i >= 0) contracts[i] = saved; else contracts.unshift(saved);
    });
    cacheWrite();
    return result;
  }
  const byId = (id) => contracts.find((c) => c.id === id);

  // ---------- shared pieces ----------
  function tag(text, tone) { return `<span class="tag tag-${tone}">${esc(text)}</span>`; }
  function statusTag(s) { return tag(statusLabel(s), statusTone[s] || 'grey'); }
  function stat(label, value, foot = '', tone = '') {
    return `<div class="stat${tone ? ` stat-${tone}` : ''}"><span class="stat-label">${esc(label)}</span><strong class="stat-value">${value}</strong><span class="stat-foot">${foot}</span></div>`;
  }
  function dueTag(inst) {
    if (!inst) return '';
    if (inst.isDue && inst.daysLate === 0) return tag(t('due_today'), 'yellow');
    if (inst.isDue) return tag(t('days_late_short', { n: num0.format(inst.daysLate) }), inst.daysLate > 30 ? 'red' : 'yellow');
    return tag(inst.daysUntil === 1 ? t('due_tomorrow') : t('due_in', { n: inst.daysUntil }), 'blue');
  }
  function assetCell(c, sub) {
    return `<div class="asset"><span class="asset-ico">${assetIcon(c.assetType)}</span><span class="asset-text"><button type="button" class="link" data-open="${esc(c.id)}">${esc(c.assetName)}</button><span class="meta">${esc(sub ?? `${c.id}${c.licensePlate ? ` · ${c.licensePlate}` : ''}`)}</span></span></div>`;
  }
  // One-click "Pay" only for contracts that are on schedule. In arrears the
  // client may pay any amount, so the cashier enters what was actually received.
  const inArrears = (c) => c.overdue > 1;
  function payButton(c, size = '') {
    const n = c.nextInstallment;
    if (!n || c.isClosed) return '';
    if (inArrears(c)) return `<button type="button" class="btn btn-manual ${size}" data-pay-other="${esc(c.id)}">${icon('wallet', 16)}<span>${t('btn_pay_manual')}</span></button>`;
    const busy = pending.has(c.id);
    return `<button type="button" class="btn btn-pay ${size}" data-pay="${esc(c.id)}" ${busy ? 'disabled aria-busy="true"' : ''}>${busy ? t('saving') : `${icon('check', 16)}<span>${t('btn_pay')} ${money(n.remaining)}</span>`}</button>`;
  }
  function progress(share, tone = '') { return `<span class="progress${tone ? ` progress-${tone}` : ''}"><i style="width:${Math.max(0, Math.min(100, share * 100)).toFixed(1)}%"></i></span>`; }
  function empty(text) { return `<div class="empty">${esc(text)}</div>`; }

  // ---------- views ----------
  function renderToday() {
    const m = C.portfolioMetrics(contracts, asOf);
    const queue = C.collectionQueue(contracts, asOf);
    $('todayDate').textContent = new Intl.DateTimeFormat(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(asOf);
    $('todaySub').textContent = m.overdueCount
      ? t('today_sub_overdue', { n: contractsWord(m.overdueCount), amount: money0.format(m.overdue) })
      : t('today_sub_clear');
    const month = monthName(asOf);
    $('todayStats').innerHTML = [
      stat(t('st_overdue'), compact(m.overdue), contractsWord(m.overdueCount), m.overdue > 1 ? 'red' : ''),
      stat(t('st_due7'), compact(m.dueNext7), t('st_due7_foot')),
      stat(t('st_collected_month', { month }), compact(m.collectedThisMonth), t('st_collected_month_foot')),
      stat(t('st_outstanding'), compact(m.outstanding), contractsWord(m.activeCount)),
    ].join('');
    document.querySelectorAll('#queueFilter .seg-btn').forEach((b) => {
      const n = b.dataset.filter === 'all' ? queue.length : queue.filter((q) => q.group === b.dataset.filter).length;
      b.classList.toggle('active', b.dataset.filter === queueFilter);
      b.dataset.count = n;
    });
    const rows = queueFilter === 'all' ? queue : queue.filter((q) => q.group === queueFilter);
    const groups = ['overdue', 'week', 'month'].map((g) => ({ g, rows: rows.filter((r) => r.group === g) })).filter((x) => x.rows.length);
    $('queueList').innerHTML = groups.length ? groups.map(({ g, rows: gr }) => `
      <div class="q-group"><span>${t(`q_group_${g}`)}</span><span class="meta">${gr.length} · ${money0.format(gr.reduce((s, r) => s + (g === 'overdue' ? r.contract.overdue : r.installment.remaining), 0))}</span></div>
      ${gr.map(({ contract: c, installment: n }) => `
        <div class="q-row" data-row="${esc(c.id)}">
          ${assetCell(c, `${c.id} · ${c.borrower}`)}
          <div class="q-inst"><span>${inArrears(c) ? t('arrears_since', { date: fmtDate(n.dueDate) }) : t('installment_of', { n: n.sequence, total: c.schedule.length })}</span><span class="meta">${inArrears(c) ? t('arrears_unpaid', { n: c.unpaidDue }) : `${t('due_on', { date: fmtDate(n.dueDate) })}${n.remaining < n.scheduled - 0.004 ? ` · <em>${t('partly_paid')}</em>` : ''}`}</span></div>
          <div class="q-flag">${dueTag(n)}</div>
          <div class="q-total"><span class="meta">${c.overdue > 1 ? t('overdue_total') : t('outstanding')}</span><strong>${money0.format(c.overdue > 1 ? c.overdue : c.outstanding)}</strong></div>
          <div class="q-actions">${payButton(c)}${inArrears(c) ? '' : `<button type="button" class="icon-btn" data-pay-other="${esc(c.id)}" title="${esc(t('btn_pay_other'))}" aria-label="${esc(t('btn_pay_other'))}">${icon('more')}</button>`}</div>
        </div>`).join('')}`).join('') : empty(loaded ? t('empty_queue') : t('loading'));

    const ms = C.monthSeries(m.open, asOf, 0, 0)[0];
    $('monthPlanTitle').textContent = t('month_plan_title_m', { month });
    const share = ms.scheduled ? ms.paid / ms.scheduled : 0;
    $('monthPlan').innerHTML = `
      <div class="plan-figure"><strong>${pct(share * 100, 0)}</strong><span>${t('plan_collected_of', { paid: money0.format(ms.paid), planned: money0.format(ms.scheduled) })}</span></div>
      ${progress(share, 'green')}
      <dl class="kv">
        <div><dt>${t('plan_scheduled')}</dt><dd>${money0.format(ms.scheduled)}</dd></div>
        <div><dt>${t('plan_paid')}</dt><dd>${money0.format(ms.paid)}</dd></div>
        <div><dt>${t('plan_left')}</dt><dd>${money0.format(Math.max(0, ms.scheduled - ms.paid))}</dd></div>
      </dl>`;
    const maxB = Math.max(1, ...m.buckets.map((b) => b.outstanding));
    $('agingMini').innerHTML = `<div class="bars">${m.buckets.map((b) => `
      <div class="bar-row"><span class="bar-label">${t(`bucket_${b.key}`)}</span><span class="bar-track"><i class="tone-${bucketTone(b.key)}" style="width:${(b.outstanding / maxB * 100).toFixed(1)}%"></i></span><span class="bar-value">${b.count} · ${compact(b.outstanding)}</span></div>`).join('')}</div>`;
  }
  const bucketTone = (k) => ({ current: 'green', d1_30: 'yellow', d31_60: 'yellow', d61_90: 'red', d90: 'red' }[k]);

  function contractMatches(c, query) {
    if (!query) return true;
    return [c.id, c.assetName, c.borrower, c.licensePlate, c.sourceSheet, c.lender].join(' ').toLowerCase().includes(query);
  }
  function renderContracts() {
    const query = $('contractSearch').value.trim().toLowerCase();
    const status = $('statusFilter').value, type = $('typeFilter').value;
    const open = contracts.filter((c) => !c.isClosed), closed = contracts.filter((c) => c.isClosed);
    $('scopeOpenCount').textContent = open.length; $('scopeClosedCount').textContent = closed.length; $('scopeAllCount').textContent = contracts.length;
    document.querySelectorAll('#contractScope .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.scope === contractScope));
    $('statusFilter').disabled = contractScope === 'closed';
    const pool = contractScope === 'open' ? open : contractScope === 'closed' ? closed : contracts;
    const rows = pool.filter((c) => contractMatches(c, query) && (type === 'all' || c.assetType === type) && (contractScope === 'closed' || status === 'all' || c.status === status))
      .sort((a, b) => (a.isClosed - b.isClosed) || (contractScope === 'closed' ? (b.lastPaymentDate || '').localeCompare(a.lastPaymentDate || '') : b.overdue - a.overdue || b.outstanding - a.outstanding));
    $('contractResultCount').textContent = t('shown_of', { n: rows.length, total: pool.length });
    if (contractScope === 'closed') {
      $('contractsHead').innerHTML = `<tr><th>${t('th_contract')}</th><th>${t('th_borrower')}</th><th class="num">${t('th_principal')}</th><th class="num">${t('th_collected')}</th><th class="num">${t('th_profit')}</th><th>${t('th_closed_on')}</th><th></th></tr>`;
      $('contractsTable').innerHTML = rows.length ? rows.map((c) => `<tr>
        <td>${assetCell(c)}</td><td>${esc(c.borrower)}</td><td class="num">${money0.format(c.principal)}</td><td class="num">${money0.format(c.paidTotal)}</td>
        <td class="num">${money0.format(c.markup)} <span class="meta">${pct(c.simpleROI)}</span></td><td>${fmtDate(c.lastPaymentDate)}</td>
        <td class="actions"><button type="button" class="btn btn-sm btn-ghost" data-open="${esc(c.id)}">${t('btn_open')}</button></td></tr>`).join('')
        : `<tr><td colspan="7">${empty(t('empty_contracts'))}</td></tr>`;
      return;
    }
    $('contractsHead').innerHTML = `<tr><th>${t('th_contract')}</th><th>${t('th_borrower')}</th><th class="num">${t('th_outstanding')}</th><th>${t('th_next_due')}</th><th>${t('th_overdue')}</th><th>${t('th_status')}</th><th></th></tr>`;
    $('contractsTable').innerHTML = rows.length ? rows.map((c) => {
      const n = c.nextInstallment;
      return `<tr>
        <td>${assetCell(c)}</td>
        <td>${esc(c.borrower)}<span class="meta block">${esc(c.lender || '')}</span></td>
        <td class="num"><strong>${c.isClosed ? t('settled') : money0.format(c.outstanding)}</strong><span class="meta block">${t('paid_of_total', { pct: pct(c.paidShare * 100, 0), total: money0.format(c.totalReceivable) })}</span>${progress(c.paidShare)}</td>
        <td>${n ? `${fmtDate(n.dueDate)}<span class="meta block">${money(n.remaining)} · ${t('installment_short', { n: n.sequence })}</span>` : '<span class="meta">—</span>'}</td>
        <td>${c.overdue > 1 ? `<strong>${money0.format(c.overdue)}</strong><span class="meta block">${daysWord(c.daysLate)}</span>` : '<span class="meta">—</span>'}</td>
        <td>${statusTag(c.status)}</td>
        <td class="actions">${payButton(c, 'btn-sm')}<button type="button" class="btn btn-sm btn-ghost" data-open="${esc(c.id)}">${t('btn_open')}</button></td></tr>`;
    }).join('') : `<tr><td colspan="7">${empty(loaded ? t('empty_contracts') : t('loading'))}</td></tr>`;
  }

  function renderChart(target, series) {
    const W = 860, H = 280, L = 52, R = 12, T = 18, B = 34, iw = W - L - R, ih = H - T - B;
    const max = Math.max(1, ...series.flatMap((r) => [r.scheduled, r.paid]));
    const step = max > 20000 ? 10000 : max > 8000 ? 5000 : max > 2000 ? 1000 : 500;
    const top = Math.ceil(max / step) * step;
    const gw = iw / series.length, bw = Math.min(20, gw * 0.3);
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(t('pay_chart_title'))}">`;
    for (let i = 0; i <= 4; i++) {
      const y = T + ih * i / 4, v = top * (1 - i / 4);
      svg += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" class="grid"/><text x="${L - 10}" y="${y + 4}" text-anchor="end" class="axis">${v >= 1000 ? `$${Math.round(v / 1000)}k` : `$${v}`}</text>`;
    }
    series.forEach((r, i) => {
      const cx = L + gw * i + gw / 2;
      if (r.isCurrent) svg += `<rect x="${L + gw * i + 2}" y="${T - 6}" width="${gw - 4}" height="${ih + 6}" rx="6" class="now"/>`;
      const sh = r.scheduled / top * ih, ph = r.paid / top * ih;
      const label = `${monthName(r.start, 'short')} ${r.start.getFullYear()}`;
      svg += `<rect x="${r.isFuture ? cx - bw / 2 : cx - bw - 2}" y="${T + ih - sh}" width="${bw}" height="${Math.max(0, sh)}" rx="3" class="${r.isFuture ? 'bar-future' : 'bar-plan'}"><title>${esc(label)}: ${t('legend_scheduled')} ${money0.format(r.scheduled)}</title></rect>`;
      if (!r.isFuture) svg += `<rect x="${cx + 2}" y="${T + ih - ph}" width="${bw}" height="${Math.max(0, ph)}" rx="3" class="bar-paid"><title>${esc(label)}: ${t('legend_collected')} ${money0.format(r.paid)}</title></rect>`;
      svg += `<text x="${cx}" y="${H - 12}" text-anchor="middle" class="axis${r.isCurrent ? ' axis-now' : ''}">${esc(monthName(r.start, 'short').replace('.', ''))}</text>`;
    });
    $(target).innerHTML = `${svg}</svg>`;
  }

  function renderPayments() {
    const m = C.portfolioMetrics(contracts, asOf);
    const includeClosed = $('ledgerIncludeClosed').checked;
    const all = C.ledger(contracts, { includeClosed });
    const last30 = C.addDays(asOf, -30), next30 = C.addDays(asOf, 30);
    const received30 = C.ledger(contracts, { includeClosed: true }).filter((p) => { const d = C.parseISO(p.date); return d > last30 && d <= asOf; }).reduce((s, p) => s + p.amount, 0);
    const expected30 = m.open.reduce((s, c) => s + (c.schedule || []).filter((r) => { const d = C.parseISO(r.dueDate); return d > asOf && d <= next30; }).reduce((x, r) => x + Math.max(0, r.scheduled - r.paid), 0), 0);
    $('paymentStats').innerHTML = [
      stat(t('st_collected_month', { month: monthName(asOf) }), compact(m.collectedThisMonth), t('st_collected_month_foot')),
      stat(t('st_received30'), compact(received30), t('st_received30_foot')),
      stat(t('st_expected30'), compact(expected30), t('st_expected30_foot')),
      stat(t('st_overdue'), compact(m.overdue), contractsWord(m.overdueCount), m.overdue > 1 ? 'red' : ''),
    ].join('');
    renderChart('cashflowChart', C.monthSeries(m.open, asOf, -6, 5));
    const query = $('ledgerSearch').value.trim().toLowerCase();
    const rows = all.filter((p) => contractMatches(p.contract, query));
    $('ledgerCount').textContent = t('shown_of', { n: Math.min(rows.length, ledgerLimit), total: rows.length });
    $('ledgerTable').innerHTML = rows.length ? rows.slice(0, ledgerLimit).map((p) => `<tr>
      <td>${fmtDate(p.date)}</td>
      <td>${assetCell(p.contract)}</td>
      <td>${esc(p.contract.borrower)}</td>
      <td>${p.sequence ? t('installment_short', { n: p.sequence }) : '<span class="meta">—</span>'}</td>
      <td class="num"><strong>${money(p.amount)}</strong></td>
      <td>${p.source === 'import' ? `<span class="meta">${t('method_import')}</span>` : esc(methodLabel(p.method))}${p.note ? `<span class="meta block">${esc(p.note)}</span>` : ''}</td>
      <td class="actions">${p.reversible ? `<button type="button" class="btn btn-sm btn-ghost" data-undo="${esc(p.contract.id)}" data-entry="${esc(p.id)}">${icon('undo', 15)}<span>${t('btn_reverse')}</span></button>` : ''}</td></tr>`).join('')
      : `<tr><td colspan="7">${empty(loaded ? t('empty_ledger') : t('loading'))}</td></tr>`;
    $('ledgerMore').hidden = rows.length <= ledgerLimit;
  }

  function renderRisk() {
    const m = C.portfolioMetrics(contracts, asOf);
    const critical = m.open.filter((c) => c.status === 'Critical');
    $('riskStats').innerHTML = [
      stat('PAR 30', pct(m.par30), t('st_par30_foot'), m.par30 > 10 ? 'red' : ''),
      stat('PAR 90', pct(m.par90), t('st_par90_foot'), m.par90 > 5 ? 'red' : ''),
      stat(t('st_overdue'), compact(m.overdue), contractsWord(m.overdueCount)),
      stat(t('st_critical'), String(critical.length), compact(C.sum(critical, 'outstanding'))),
    ].join('');
    $('agingTable').innerHTML = m.buckets.map((b) => `<tr><td><i class="dot tone-${bucketTone(b.key)}"></i>${t(`bucket_${b.key}`)}</td><td class="num">${b.count}</td><td class="num">${money0.format(b.outstanding)}</td><td class="num">${money0.format(b.overdue)}</td><td class="num">${pct(b.share)}</td></tr>`).join('')
      + `<tr class="total"><td>${t('total')}</td><td class="num">${m.activeCount}</td><td class="num">${money0.format(m.outstanding)}</td><td class="num">${money0.format(m.overdue)}</td><td class="num">100%</td></tr>`;
    const risky = m.open.filter((c) => c.overdue > 1).sort((a, b) => b.riskScore - a.riskScore || b.overdue - a.overdue).slice(0, 15);
    $('riskTable').innerHTML = risky.length ? risky.map((c) => `<tr>
      <td class="num"><span class="score score-${c.riskScore >= 75 ? 'high' : c.riskScore >= 50 ? 'mid' : 'low'}">${c.riskScore}</span></td>
      <td>${assetCell(c)}</td><td>${esc(c.borrower)}</td><td class="num">${num0.format(c.daysLate)}</td>
      <td class="num"><strong>${money0.format(c.overdue)}</strong></td><td class="num">${money0.format(c.outstanding)}</td><td>${statusTag(c.status)}</td>
      <td class="actions">${payButton(c, 'btn-sm')}</td></tr>`).join('') : `<tr><td colspan="8">${empty(t('empty_risk'))}</td></tr>`;
  }

  function bars(rows, fmt) {
    const max = Math.max(1, ...rows.map((r) => r.value));
    return rows.map((r) => `<div class="bar-row"><span class="bar-label">${esc(r.label)}</span><span class="bar-track"><i style="width:${(r.value / max * 100).toFixed(1)}%"></i></span><span class="bar-value">${fmt(r)}</span></div>`).join('') || empty('—');
  }
  function renderAnalytics() {
    const m = C.portfolioMetrics(contracts, asOf);
    $('analyticsStats').innerHTML = [
      stat(t('st_originated'), compact(m.originated), t('st_originated_foot', { n: contracts.length })),
      stat(t('st_profit'), compact(m.contractedProfit), t('st_profit_foot', { roi: pct(m.roi) })),
      stat(t('st_open_yield'), m.weightedEffectiveRate == null ? '—' : pct(m.weightedEffectiveRate), t('st_open_yield_foot', { simple: pct(m.weightedAnnualYield) })),
      stat(t('st_closed'), String(m.closedCount), t('st_closed_foot', { pct: pct(contracts.length ? m.closedCount / contracts.length * 100 : 0, 0), term: m.avgTerm.toFixed(1) })),
    ].join('');
    const types = [...new Set(contracts.map((c) => c.assetType))].map((type) => {
      const rows = contracts.filter((c) => c.assetType === type), principal = C.sum(rows, 'principal'), markup = C.sum(rows, 'markup');
      return { type, label: assetLabel(type), principal, roi: principal ? markup / principal * 100 : 0, count: rows.length };
    }).sort((a, b) => b.principal - a.principal);
    $('roiBars').innerHTML = bars(types.map((g) => ({ ...g, value: g.roi })), (r) => pct(r.roi));
    $('mixBars').innerHTML = bars(types.map((g) => ({ ...g, value: g.principal })), (r) => `${compact(r.principal)} · ${r.count}`);
    $('borrowerBars').innerHTML = bars(m.borrowers.slice(0, 6).map((b) => ({ label: b.name, value: b.outstanding, b })), (r) => `${pct(r.b.share, 0)} · ${compact(r.b.outstanding)}`);
    const largest = [...m.open].sort((a, b) => b.outstanding - a.outstanding)[0];
    const worst = [...m.open].filter((c) => c.overdue > 1).sort((a, b) => b.daysLate - a.daysLate)[0];
    const topBorrower = m.borrowers[0];
    const unnamed = m.open.filter((c) => !c.borrower || /not specified|не указан/i.test(c.borrower)).length;
    const insights = [];
    if (topBorrower && topBorrower.share >= 30) insights.push(['alert', t('ins_conc_title', { name: esc(topBorrower.name), pct: pct(topBorrower.share, 0) }), t('ins_conc_text', { n: contractsWord(topBorrower.count), amount: money0.format(topBorrower.outstanding) })]);
    if (largest) insights.push(['wallet', t('ins_largest_title', { name: esc(largest.assetName) }), t('ins_largest_text', { amount: money0.format(largest.outstanding), pct: pct(m.outstanding ? largest.outstanding / m.outstanding * 100 : 0) })]);
    if (worst) insights.push(['pulse', t('ins_delinq_title', { name: esc(worst.assetName) }), t('ins_delinq_text', { days: daysWord(worst.daysLate), amount: money0.format(worst.overdue) })]);
    if (unnamed) insights.push(['file', t('ins_unnamed_title'), t('ins_unnamed_text', { n: contractsWord(unnamed) })]);
    const gaps = m.open.filter((c) => (c.assetType === 'Car' || c.assetType === 'Commercial vehicle') && (!c.licensePlate || !c.mileage)).length;
    if (gaps) insights.push(['car', t('ins_gap_title'), t('ins_gap_text', { n: contractsWord(gaps) })]);
    if (m.scheduleIssues.length) insights.unshift(['alert', t('ins_sched_title', { n: contractsWord(m.scheduleIssues.length) }), t('ins_sched_text', { ids: m.scheduleIssues.map((c) => esc(c.id)).join(', ') })]);
    $('analyticsInsights').innerHTML = insights.map(([ic, h, p]) => `<div class="insight"><span class="insight-ico">${icon(ic, 17)}</span><div><h3>${h}</h3><p>${p}</p></div></div>`).join('') || empty('—');
  }

  function renderCounts() {
    const overdue = contracts.filter((c) => !c.isClosed && c.overdue > 1).length;
    const el = $('tabTodayCount'); el.textContent = overdue; el.hidden = !overdue;
  }
  const renderers = { today: renderToday, contracts: renderContracts, payments: renderPayments, risk: renderRisk, analytics: renderAnalytics };
  function render() { renderCounts(); renderers[currentView](); if ($('detailDialog').open) renderDetail(); }

  function switchView(view, { push = true } = {}) {
    if (!VIEWS.includes(view)) view = 'today';
    currentView = view;
    document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `${view}View`));
    document.querySelectorAll('[data-view]').forEach((b) => { const on = b.dataset.view === view; b.classList.toggle('active', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    if (push && location.hash !== `#${view}`) history.pushState(null, '', `#${view}`);
    render();
    window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }

  // ---------- toast ----------
  let toastTimer;
  function showToast(text, action) {
    const el = $('toast'), btn = $('toastAction');
    $('toastText').textContent = text;
    btn.hidden = !action;
    btn.onclick = null;
    if (action) { btn.textContent = action.label; btn.onclick = () => { el.classList.remove('show'); action.onClick(); }; }
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), action ? 9000 : 4200);
  }

  // ---------- payments ----------
  async function quickPay(id) {
    const c = byId(id);
    if (!c || pending.has(id)) return;
    let result;
    try { result = C.payInstallment(c, { date: todayISO, method: 'cash', asOf }); }
    catch (err) { if (err.message === 'overdue_manual') openPaymentModal(id); else showToast(t('toast_nothing_due')); return; }
    pending.add(id); render();
    try {
      await saveContracts(result.draft);
      pending.delete(id); render();
      showToast(t('toast_paid', { amount: money(result.entry.amount), name: c.assetName, n: result.entry.sequence }), { label: t('btn_undo'), onClick: () => undoPayment(id, result.entry.id, false) });
    } catch (err) {
      pending.delete(id); render();
      showToast(t('toast_sync_failed', { error: err.message }));
    }
  }
  async function undoPayment(contractId, entryId, ask = true) {
    const c = byId(contractId);
    const entry = c?.paymentLog?.find((p) => p.id === entryId);
    if (!c || !entry) return;
    if (ask && !confirm(t('confirm_reverse', { amount: money(entry.amount), name: c.assetName, date: fmtDate(entry.date) }))) return;
    try {
      await saveContracts(C.reversePayment(c, entryId, asOf));
      render();
      showToast(t('toast_reversed', { amount: money(entry.amount), name: c.assetName }));
    } catch (err) { showToast(t('toast_sync_failed', { error: err.message })); }
  }

  function openPaymentModal(id = null) {
    const open = contracts.filter((c) => !c.isClosed).sort((a, b) => b.overdue - a.overdue || b.outstanding - a.outstanding);
    if (!open.length) { showToast(t('empty_queue')); return; }
    const select = $('paymentContract');
    select.innerHTML = open.map((c) => `<option value="${esc(c.id)}">${esc(c.assetName)} · ${esc(c.borrower)} · ${esc(c.id)}</option>`).join('');
    select.value = id && open.some((c) => c.id === id) ? id : open[0].id;
    $('paymentDate').value = todayISO;
    $('paymentMethod').value = 'cash';
    $('paymentNote').value = '';
    $('paymentError').hidden = true;
    fillPaymentChips(true);
    dirtyDialogs.delete('paymentDialog');
    $('paymentDialog').showModal();
  }
  function fillPaymentChips(setDefault) {
    const c = byId($('paymentContract').value); if (!c) return;
    const n = c.nextInstallment;
    const arrears = inArrears(c);
    const chips = [];
    $('pmSub').textContent = arrears ? t('pm_sub_arrears', { amount: money(c.overdue), days: daysWord(c.daysLate) }) : t('pm_sub');
    if (n && !arrears) chips.push({ label: t('chip_installment', { n: n.sequence }), amount: n.remaining });
    if (c.overdue > 1 && (!n || Math.abs(c.overdue - n.remaining) > 0.009)) chips.push({ label: t('chip_overdue'), amount: c.overdue });
    if (!chips.some((ch) => Math.abs(ch.amount - c.outstanding) < 0.009)) chips.push({ label: t('chip_payoff'), amount: c.outstanding });
    else chips[chips.length - 1].label += ` · ${t('chip_payoff').toLowerCase()}`;
    $('payChips').innerHTML = chips.map((ch) => `<button type="button" class="chip" data-amount="${ch.amount.toFixed(2)}"><span>${esc(ch.label)}</span><strong>${money(ch.amount)}</strong></button>`).join('');
    if (setDefault) $('paymentAmount').value = arrears ? '' : (n ? n.remaining : c.outstanding).toFixed(2);
    if (setDefault && arrears) setTimeout(() => $('paymentAmount').focus(), 50);
    updateAllocPreview();
  }
  function updateAllocPreview() {
    const c = byId($('paymentContract').value), amount = Number($('paymentAmount').value);
    document.querySelectorAll('#payChips .chip').forEach((b) => b.classList.toggle('active', Math.abs(Number(b.dataset.amount) - amount) < 0.005));
    if (!c || !(amount > 0)) { $('allocPreview').textContent = ''; return; }
    const work = C.clone(c), alloc = [];
    const applied = C.allocatePayment(work.schedule, amount, c.outstanding, alloc);
    const seqs = alloc.map((a) => a.sequence).sort((a, b) => a - b);
    const range = seqs.length ? (seqs.length === 1 ? `№${seqs[0]}` : `№${seqs[0]}–${seqs[seqs.length - 1]}`) : '—';
    $('allocPreview').innerHTML = `${t('alloc_preview', { range, left: money(Math.max(0, c.outstanding - applied)) })}${amount - applied > 0.004 ? ` <span class="warn">${t('alloc_excess', { amount: money(amount - applied) })}</span>` : ''}`;
  }

  // ---------- contract form ----------
  const CONTRACT_FIELDS = ['assetType', 'assetName', 'borrower', 'lender', 'licensePlate', 'vehicleYear', 'mileage', 'assetPrice', 'principal', 'interestRate', 'termMonths', 'contractDate', 'firstDueDate', 'notes'];
  function openContractModal(id = null) {
    const form = $('contractForm'); form.reset(); form.contractId.value = id || '';
    $('contractError').hidden = true;
    const editing = id ? byId(id) : null;
    $('contractModalTitle').textContent = t(editing ? 'cm_title_edit' : 'cm_title_new');
    $('contractModalSubtitle').textContent = t(editing ? 'cm_sub_edit' : 'cm_sub_new');
    $('contractSubmit').textContent = t(editing ? 'cm_submit_edit' : 'cm_submit_new');
    if (editing) CONTRACT_FIELDS.forEach((name) => { const f = form.elements[name]; if (f) f.value = editing[name] ?? ''; });
    else { form.lender.value = t('default_lender'); form.contractDate.value = todayISO; form.firstDueDate.value = C.isoDate(C.addMonths(asOf, 1)); }
    updateContractCalc();
    dirtyDialogs.delete('contractDialog');
    $('contractDialog').showModal();
  }
  function updateContractCalc() {
    const f = $('contractForm'), principal = +f.principal.value || 0, rate = +f.interestRate.value || 0, term = +f.termMonths.value || 0;
    const profit = principal * rate / 100, total = principal + profit;
    $('calcMonthly').textContent = money2.format(term ? total / term : 0);
    $('calcProfit').textContent = money2.format(profit);
    $('calcTotal').textContent = money2.format(total);
    $('calcYield').textContent = pct(term ? rate * 12 / term : 0);
    const eff = Number.isInteger(term) && term > 0 && principal > 0 && f.firstDueDate.value && f.contractDate.value
      ? C.effectiveRate(principal, f.contractDate.value, C.generateSchedule(f.firstDueDate.value, term, total)) : null;
    $('calcEffective').textContent = eff == null ? '—' : pct(eff);
    $('calcRate').textContent = pct(rate);
    const first = C.parseISO(f.firstDueDate.value);
    $('paymentDayHint').textContent = first ? t('payment_day_hint', { day: first.getDate(), last: term ? fmtDate(C.isoDate(C.addMonths(first, term - 1))) : '—' }) : '';
  }
  function formError(id, text) { const el = $(id); el.textContent = text; el.hidden = !text; }

  // ---------- detail drawer ----------
  function openDetail(id) {
    detailId = id; scheduleDraft = null;
    renderDetail();
    if (!$('detailDialog').open) $('detailDialog').showModal();
  }
  function renderDetail() {
    const c = byId(detailId); if (!c) { $('detailDialog').close(); return; }
    $('detailKicker').textContent = `${c.id}${c.sourceSheet ? ` · ${c.sourceSheet}` : ''}`;
    $('detailTitle').textContent = c.assetName;
    const n = c.nextInstallment;
    const schedule = scheduleDraft ? scheduleEditor() : scheduleTable(c);
    const log = [...(c.paymentLog || [])].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    $('detailBody').innerHTML = `
      <div class="detail-top">${statusTag(c.status)}<span>${esc(c.borrower)}</span>${c.licensePlate ? `<span class="meta">${esc(c.licensePlate)}</span>` : ''}</div>
      <div class="detail-stats">
        <div><span>${t('outstanding')}</span><strong>${c.isClosed ? t('settled') : money(c.outstanding)}</strong></div>
        <div><span>${t('collected')}</span><strong>${money(c.paidTotal)}</strong><em>${t('of_total', { total: money0.format(c.totalReceivable) })}</em></div>
        <div><span>${t('overdue_total')}</span><strong class="${c.overdue > 1 ? 'neg' : ''}">${c.overdue > 1 ? money(c.overdue) : '—'}</strong><em>${c.overdue > 1 ? daysWord(c.daysLate) : ''}</em></div>
        <div><span>${t('next_installment')}</span><strong>${n ? money(n.remaining) : '—'}</strong><em>${n ? fmtDate(n.dueDate) : ''}</em></div>
      </div>
      ${progress(c.paidShare, 'green')}
      ${n ? `<div class="detail-pay"><div><strong>${inArrears(c) ? t('arrears_box', { amount: money(c.overdue) }) : t('installment_of', { n: n.sequence, total: c.schedule.length })}</strong><span class="meta">${inArrears(c) ? t('arrears_unpaid', { n: c.unpaidDue }) : t('due_on', { date: fmtDate(n.dueDate) })}</span></div>${dueTag(n)}${payButton(c)}</div>` : ''}
      ${Math.abs(c.scheduleGap) > 0.5 || !(c.schedule || []).length ? `<p class="form-error">${t((c.schedule || []).length ? 'warn_schedule_gap' : 'warn_no_schedule', { schedule: money(c.scheduleTotal), total: money(c.totalReceivable), gap: money(Math.abs(c.scheduleGap)) })}</p>` : ''}
      ${schedule}
      <section class="detail-section"><h3>${t('dt_history')}</h3>${log.length ? `<ul class="history">${log.map((p) => `<li><span>${fmtDate(p.date)}</span><span>${p.sequence ? t('installment_short', { n: p.sequence }) : esc(methodLabel(p.method))}${p.note ? ` · ${esc(p.note)}` : ''}</span><strong>${money(p.amount)}</strong>${C.canReverse(p) ? `<button type="button" class="btn btn-sm btn-ghost" data-undo="${esc(c.id)}" data-entry="${esc(p.id)}">${icon('undo', 15)}<span>${t('btn_reverse')}</span></button>` : '<span></span>'}</li>`).join('')}</ul>` : `<p class="meta">${t('dt_history_empty')}</p>`}</section>
      <section class="detail-section"><h3>${t('dt_info_title')}</h3><dl class="kv kv-grid">
        <div><dt>${t('dr_asset_type')}</dt><dd>${esc(assetLabel(c.assetType))}</dd></div>
        <div><dt>${t('f_lender')}</dt><dd>${esc(c.lender || '—')}</dd></div>
        <div><dt>${t('f_contract_date')}</dt><dd>${fmtDate(c.contractDate)}</dd></div>
        <div><dt>${t('dr_term')}</dt><dd>${c.termMonths} ${t('months_short')}</dd></div>
        <div><dt>${t('th_principal')}</dt><dd>${money(c.principal)}</dd></div>
        <div><dt>${t('dr_markup')}</dt><dd>${money(c.markup)} · ${pct(c.simpleROI)}</dd></div>
        <div><dt>${t('calc_total')}</dt><dd>${money(c.totalReceivable)}</dd></div>
        <div><dt>${t('calc_monthly')}</dt><dd>${money2.format(c.monthlyPayment)}</dd></div>
        <div><dt>${t('dr_simple_annual')}</dt><dd>${pct(c.annualYield)}</dd></div>
        <div><dt>${t('dr_effective')}</dt><dd>${c.effectiveRate == null ? '—' : pct(c.effectiveRate)}</dd></div>
        <div><dt>${t('f_year')}</dt><dd>${c.vehicleYear || '—'}</dd></div>
        <div><dt>${t('f_mileage')}</dt><dd>${c.mileage ? `${num0.format(c.mileage)} km` : '—'}</dd></div>
        <div><dt>${t('f_price')}</dt><dd>${c.assetPrice ? money(c.assetPrice) : '—'}</dd></div>
        <div><dt>${t('dr_risk')}</dt><dd>${c.riskScore}/100</dd></div>
        ${c.writeOff > 0 ? `<div class="wide"><dt>${t('dr_writeoff')}</dt><dd>${money2.format(c.writeOff)}</dd></div>` : ''}
        ${c.notes ? `<div class="wide"><dt>${t('f_notes')}</dt><dd>${esc(c.notes)}</dd></div>` : ''}
      </dl></section>`;
    $('detailPaymentBtn').hidden = c.isClosed;
  }
  function scheduleTable(c) {
    const next = c.nextInstallment;
    const rows = (c.schedule || []).map((r) => {
      const due = C.parseISO(r.dueDate), isDue = due && due <= asOf, full = r.paid >= r.scheduled - 0.004;
      const state = full ? ['sched_paid', 'green'] : isDue ? (r.paid > 0 ? ['sched_partial', 'yellow'] : ['sched_unpaid', 'red']) : ['sched_upcoming', 'grey'];
      return `<tr class="${next && next.sequence === r.sequence ? 'is-next' : ''}"><td>${r.sequence}</td><td>${fmtDate(r.dueDate)}</td><td class="num">${money2.format(r.scheduled)}</td><td class="num">${money2.format(r.paid)}</td><td>${tag(t(state[0]), state[1])}</td></tr>`;
    }).join('');
    return `<section class="detail-section"><div class="section-head"><h3>${t('dt_schedule_title')}</h3><button type="button" class="btn btn-sm btn-ghost" data-edit-schedule>${icon('edit', 15)}<span>${t('btn_edit_schedule')}</span></button></div>
      <div class="table-wrap schedule"><table class="data-table compact"><thead><tr><th>№</th><th>${t('th_due_date')}</th><th class="num">${t('th_scheduled')}</th><th class="num">${t('th_paid')}</th><th>${t('th_status')}</th></tr></thead><tbody>${rows || `<tr><td colspan="5">${empty(t('empty_schedule'))}</td></tr>`}</tbody></table></div></section>`;
  }
  function scheduleEditor() {
    const rows = scheduleDraft.map((r, i) => `<tr><td>${i + 1}</td><td><input type="date" class="input input-sm" data-field="dueDate" value="${esc(r.dueDate || '')}"></td><td><input type="number" step="0.01" min="0" class="input input-sm mono" data-field="scheduled" value="${r.scheduled}"></td><td><input type="number" step="0.01" min="0" class="input input-sm mono" data-field="paid" value="${r.paid}"></td><td><button type="button" class="icon-btn" data-remove-row="${i}" aria-label="${esc(t('btn_remove'))}">${icon('x', 16)}</button></td></tr>`).join('');
    return `<section class="detail-section"><div class="section-head"><h3>${t('dt_schedule_title')}</h3><div class="btn-group"><button type="button" class="btn btn-sm btn-ghost" data-add-row>${icon('plus', 15)}<span>${t('btn_add_installment')}</span></button><button type="button" class="btn btn-sm btn-ghost" data-cancel-schedule>${t('btn_cancel')}</button><button type="button" class="btn btn-sm btn-primary" data-save-schedule>${t('btn_save_schedule')}</button></div></div>
      <p class="hint">${t('schedule_edit_hint')}</p>
      <div class="table-wrap schedule"><table class="data-table compact"><thead><tr><th>№</th><th>${t('th_due_date')}</th><th>${t('th_scheduled')}</th><th>${t('th_paid')}</th><th></th></tr></thead><tbody id="scheduleEditBody">${rows}</tbody></table></div></section>`;
  }
  function syncScheduleDraft() {
    document.querySelectorAll('#scheduleEditBody tr').forEach((tr, i) => {
      scheduleDraft[i] = { ...scheduleDraft[i], sequence: i + 1, dueDate: tr.querySelector('[data-field="dueDate"]').value, scheduled: +tr.querySelector('[data-field="scheduled"]').value || 0, paid: +tr.querySelector('[data-field="paid"]').value || 0 };
    });
  }
  async function saveSchedule() {
    syncScheduleDraft();
    const draft = C.clone(byId(detailId));
    draft.schedule = scheduleDraft.filter((r) => r.dueDate).sort((a, b) => a.dueDate.localeCompare(b.dueDate)).map((r, i) => ({ sequence: i + 1, dueDate: r.dueDate, scheduled: +(+r.scheduled).toFixed(2), paid: +(+r.paid).toFixed(2) }));
    try { await saveContracts(draft); scheduleDraft = null; render(); showToast(t('toast_schedule_updated', { name: draft.assetName })); }
    catch (err) { showToast(t('toast_sync_failed', { error: err.message })); }
  }

  function requestDialogClose(id) {
    if (dirtyDialogs.has(id) && !confirm(t('confirm_discard_changes'))) return;
    dirtyDialogs.delete(id);
    if (id === 'detailDialog') scheduleDraft = null;
    $(id).close();
  }

  // ---------- import / export ----------
  function exportData() {
    const payload = { exportedAt: new Date().toISOString(), asOf: todayISO, currency: 'USD', contracts };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = `autofinance-portfolio-${todayISO}.json`; a.click(); URL.revokeObjectURL(url);
    showToast(t('toast_export'));
  }
  async function importExcel(file) {
    if (!window.XLSX) { showToast(t('toast_import_error', { error: 'XLSX library not loaded' })); return; }
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
      const sheets = workbook.SheetNames.map((sheetName) => ({ sheetName, rows: XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '' }).map((row) => ({ ...row, __sheetName: sheetName })) }));
      const paymentSheet = /payment|плат[её]ж|оплат/i;
      const paymentRows = sheets.filter((s) => paymentSheet.test(s.sheetName)).flatMap((s) => s.rows);
      const rows = sheets.filter((s) => !paymentSheet.test(s.sheetName)).flatMap((s) => s.rows);
      let result, skipped = 0;
      const plain = async () => {
        const res = await fetch('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows, paymentRows }) });
        if (!res.ok) throw new Error(`API ${res.status}`);
        result = await res.json(); skipped = result.skippedCount || 0;
      };
      if (paymentRows.length || !rows.length) await plain();
      else if (confirm(t('confirm_ai_import'))) {
        try {
          const res = await fetch('/api/import-ai', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rows }) });
          if (!res.ok) throw new Error(`AI API ${res.status}`);
          result = await res.json(); skipped = result.issues?.length || 0;
        } catch (aiErr) { console.warn('AI import unavailable, plain import:', aiErr.message); await plain(); }
      } else await plain();
      await loadContracts(); render();
      showToast(t('toast_import_summary', { n: result.imported || 0, p: result.paymentsImported || 0, skipped: skipped ? t('toast_import_skipped', { n: skipped }) : '' }));
    } catch (err) { console.error(err); showToast(t('toast_import_error', { error: err.message })); }
  }

  // ---------- events ----------
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-pay],[data-pay-other],[data-open],[data-undo],[data-view],[data-record-payment],[data-open-contract],[data-close-dialog],[data-edit-schedule],[data-cancel-schedule],[data-save-schedule],[data-add-row],[data-remove-row],.chip,.seg-btn,.lang-btn');
    if (!el) return;
    if (el.dataset.pay) return quickPay(el.dataset.pay);
    if (el.dataset.payOther) return openPaymentModal(el.dataset.payOther);
    if (el.dataset.open) return openDetail(el.dataset.open);
    if (el.dataset.undo) return undoPayment(el.dataset.undo, el.dataset.entry, true);
    if (el.dataset.view) return switchView(el.dataset.view);
    if (el.hasAttribute('data-record-payment')) return openPaymentModal();
    if (el.hasAttribute('data-open-contract')) return openContractModal();
    if (el.dataset.closeDialog) return requestDialogClose(el.dataset.closeDialog);
    if (el.hasAttribute('data-edit-schedule')) { scheduleDraft = C.clone(byId(detailId).schedule || []); return renderDetail(); }
    if (el.hasAttribute('data-cancel-schedule')) { scheduleDraft = null; return renderDetail(); }
    if (el.hasAttribute('data-save-schedule')) return saveSchedule();
    if (el.hasAttribute('data-add-row')) { syncScheduleDraft(); const last = scheduleDraft[scheduleDraft.length - 1]; scheduleDraft.push({ sequence: scheduleDraft.length + 1, dueDate: last?.dueDate ? C.isoDate(C.addMonths(C.parseISO(last.dueDate), 1)) : '', scheduled: last?.scheduled || 0, paid: 0 }); return renderDetail(); }
    if (el.dataset.removeRow !== undefined) { syncScheduleDraft(); scheduleDraft.splice(+el.dataset.removeRow, 1); return renderDetail(); }
    if (el.classList.contains('chip')) { $('paymentAmount').value = el.dataset.amount; dirtyDialogs.add('paymentDialog'); return updateAllocPreview(); }
    if (el.classList.contains('lang-btn')) { if (el.dataset.lang !== lang) { lang = el.dataset.lang; localStorage.setItem(LANG_KEY, lang); applyTranslations(); render(); } return; }
    if (el.dataset.filter) { queueFilter = el.dataset.filter; return renderToday(); }
    if (el.dataset.scope) { contractScope = el.dataset.scope; return renderContracts(); }
  });

  ['contractDialog', 'paymentDialog'].forEach((id) => $(id).addEventListener('input', () => dirtyDialogs.add(id)));
  document.querySelectorAll('dialog').forEach((d) => d.addEventListener('cancel', (e) => { e.preventDefault(); requestDialogClose(d.id); }));
  $('detailDialog').addEventListener('click', (e) => { if (e.target === $('detailDialog') && !scheduleDraft) $('detailDialog').close(); });
  $('paymentContract').addEventListener('change', () => fillPaymentChips(true));
  $('paymentAmount').addEventListener('input', updateAllocPreview);
  $('paymentForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget, c = byId($('paymentContract').value), amount = Number($('paymentAmount').value);
    if (!c) return;
    if (!(amount > 0)) return formError('paymentError', t('err_amount'));
    if (amount - c.outstanding > 0.004) return formError('paymentError', t('err_amount_over', { amount: money(c.outstanding) }));
    if (!$('paymentDate').value) return formError('paymentError', t('err_date'));
    formError('paymentError', '');
    let result;
    try { result = C.recordPayment(c, amount, { date: $('paymentDate').value, method: $('paymentMethod').value, note: $('paymentNote').value.trim(), asOf }); }
    catch { return formError('paymentError', t('toast_nothing_due')); }
    const submit = form.querySelector('[type="submit"]'); submit.disabled = true;
    try {
      await saveContracts(result.draft);
      dirtyDialogs.delete('paymentDialog'); $('paymentDialog').close(); render();
      showToast(t('toast_payment_recorded', { amount: money(result.entry.amount), name: c.assetName }), { label: t('btn_undo'), onClick: () => undoPayment(c.id, result.entry.id, false) });
    } catch (err) { formError('paymentError', t('toast_sync_failed', { error: err.message })); }
    finally { submit.disabled = false; }
  });
  $('contractForm').addEventListener('input', updateContractCalc);
  $('contractDate').addEventListener('change', (e) => { const f = $('contractForm'); if (!f.contractId.value && e.target.value) f.firstDueDate.value = C.isoDate(C.addMonths(C.parseISO(e.target.value), 1)); updateContractCalc(); });
  $('contractForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget, d = Object.fromEntries(new FormData(form));
    if (!d.assetName.trim() || !d.borrower.trim()) return formError('contractError', t('err_required'));
    const principal = +d.principal, rate = +d.interestRate, term = +d.termMonths;
    if (!(principal > 0) || !(rate >= 0) || !Number.isInteger(term) || term <= 0) return formError('contractError', t('err_terms'));
    if (!d.contractDate || !d.firstDueDate) return formError('contractError', t('err_date'));
    formError('contractError', '');
    const submit = form.querySelector('[type="submit"]'); submit.disabled = true;
    try {
      const base = d.contractId ? C.clone(byId(d.contractId)) : { id: `AF-${String(Date.now()).slice(-7)}`, sourceSheet: t('manual_entry'), sourceTitle: t('manual_entry'), paymentLog: [] };
      ['assetType', 'assetName', 'borrower', 'lender', 'licensePlate', 'notes', 'contractDate', 'firstDueDate'].forEach((k) => { base[k] = String(d[k] || '').trim(); });
      ['vehicleYear', 'mileage', 'assetPrice'].forEach((k) => { base[k] = d[k] ? +d[k] : null; });
      base.principal = principal; base.interestRate = rate; base.termMonths = term;
      base.totalReceivable = +(principal * (1 + rate / 100)).toFixed(2);
      if (!d.contractId) base.schedule = C.generateSchedule(d.firstDueDate, term, base.totalReceivable);
      await saveContracts(base);
      dirtyDialogs.delete('contractDialog'); $('contractDialog').close(); render();
      showToast(t(d.contractId ? 'toast_contract_updated' : 'toast_contract_created', { id: base.id }));
      if (!d.contractId) openDetail(base.id);
    } catch (err) { formError('contractError', t('toast_sync_failed', { error: err.message })); }
    finally { submit.disabled = false; }
  });
  $('detailPaymentBtn').addEventListener('click', () => { const id = detailId; $('detailDialog').close(); openPaymentModal(id); });
  $('detailEditBtn').addEventListener('click', () => { const id = detailId; $('detailDialog').close(); openContractModal(id); });
  $('detailDeleteBtn').addEventListener('click', async () => {
    const c = byId(detailId); if (!c) return;
    if (!confirm(t('confirm_delete_contract', { name: c.assetName, id: c.id }))) return;
    try {
      const res = await fetch(`/api/contracts?id=${encodeURIComponent(c.id)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) throw new Error(`API ${res.status}`);
      contracts = contracts.filter((x) => x.id !== c.id); cacheWrite();
      $('detailDialog').close(); render();
      showToast(t('toast_contract_deleted', { name: c.assetName }));
    } catch (err) { showToast(t('toast_delete_failed', { error: err.message })); }
  });
  ['contractSearch', 'statusFilter', 'typeFilter'].forEach((id) => $(id).addEventListener(id === 'contractSearch' ? 'input' : 'change', renderContracts));
  $('ledgerSearch').addEventListener('input', () => { ledgerLimit = 40; renderPayments(); });
  $('ledgerIncludeClosed').addEventListener('change', () => { ledgerLimit = 40; renderPayments(); });
  $('ledgerMore').addEventListener('click', () => { ledgerLimit += 60; renderPayments(); });
  $('globalSearch').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    $('contractSearch').value = e.target.value; contractScope = 'all'; switchView('contracts');
  });
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) && !document.querySelector('dialog[open]')) { e.preventDefault(); $('globalSearch').focus(); }
  });
  $('exportBtn').addEventListener('click', exportData);
  $('printBtn').addEventListener('click', () => window.print());
  $('importExcelBtn').addEventListener('click', () => $('excelImportInput').click());
  $('excelImportInput').addEventListener('change', (e) => { const file = e.target.files[0]; e.target.value = ''; if (file) importExcel(file); });
  window.addEventListener('popstate', () => switchView(location.hash.slice(1), { push: false }));

  // ---------- boot ----------
  hydrateIcons();
  applyTranslations();
  switchView(location.hash.slice(1) || 'today', { push: false });
  loadContracts().then(render);
})();
