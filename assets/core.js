// Autofinance core: pure portfolio maths shared by the browser and Node tests.
// No DOM access here. Money is handled in integer cents to avoid drift.
(function (root) {
  'use strict';

  const DAY_MS = 86400000;
  const CLOSE_TOLERANCE = 1; // balances at or below $1 count as settled
  const toCents = (value) => Math.round((Number(value) || 0) * 100);
  const fromCents = (value) => Math.round(value) / 100;
  const sum = (rows, field) => rows.reduce((total, row) => total + (Number(row[field]) || 0), 0);
  const clone = (value) => JSON.parse(JSON.stringify(value));

  function parseISO(value) { return value ? new Date(`${String(value).slice(0, 10)}T12:00:00`) : null; }
  function isoDate(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }
  function today() { const d = new Date(); d.setHours(12, 0, 0, 0); return d; }
  function daysBetween(a, b) { return Math.max(0, Math.floor((b - a) / DAY_MS)); }
  function addMonths(dateValue, months) {
    const d = new Date(dateValue);
    const originalDay = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + months);
    d.setDate(Math.min(originalDay, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
    return d;
  }
  function addDays(dateValue, days) { const d = new Date(dateValue); d.setDate(d.getDate() + days); return d; }
  function uid(prefix) { return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`; }

  // Effective annual rate (XIRR, actual/365) of lending `principal` on
  // `startDate` and receiving the scheduled instalments. Flat markup quoted
  // "for the whole term" understates this, because principal is repaid monthly.
  function xirr(flows) {
    if (!flows.length || !flows.some((f) => f.amount < 0) || !flows.some((f) => f.amount > 0)) return null;
    const t0 = flows[0].date;
    const npv = (r) => flows.reduce((s, f) => s + f.amount / Math.pow(1 + r, (f.date - t0) / DAY_MS / 365), 0);
    let lo = -0.99, hi = 20;
    if (npv(lo) * npv(hi) > 0) return null;
    for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (npv(lo) * npv(mid) <= 0) hi = mid; else lo = mid; }
    return (lo + hi) / 2;
  }
  function effectiveRate(principal, startDate, schedule) {
    const start = parseISO(startDate);
    if (!start || !(principal > 0)) return null;
    const flows = [{ date: start, amount: -principal }, ...(schedule || []).filter((r) => r.dueDate && r.scheduled > 0).map((r) => ({ date: parseISO(r.dueDate), amount: +r.scheduled }))];
    const r = xirr(flows);
    return r == null ? null : r * 100;
  }
  function mostCommon(values) {
    const counts = new Map();
    values.forEach((v) => counts.set(v, (counts.get(v) || 0) + 1));
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
  }

  // Equal instalments in cents; the last row absorbs the rounding remainder.
  function generateSchedule(firstDue, term, total) {
    if (!Number.isInteger(term) || term <= 0 || !Number.isFinite(total) || total < 0) return [];
    const totalCents = Math.round(total * 100), monthlyCents = Math.floor(totalCents / term);
    return Array.from({ length: term }, (_, i) => ({
      sequence: i + 1,
      dueDate: isoDate(addMonths(parseISO(firstDue), i)),
      scheduled: (i === term - 1 ? totalCents - monthlyCents * (term - 1) : monthlyCents) / 100,
      paid: 0,
    }));
  }

  // Applies cash to the earliest unpaid instalments. When `allocations` is an
  // array, each touched row is recorded so the payment can be reversed later.
  function allocatePayment(schedule, amount, outstanding, allocations) {
    const rows = Array.isArray(schedule) ? schedule : [];
    let remainingCents = Math.min(Math.max(0, Math.round(Number(amount) * 100)), Math.max(0, Math.round(Number(outstanding) * 100)));
    const requestedCents = remainingCents;
    const track = (row, addCents) => {
      if (!Array.isArray(allocations) || addCents <= 0) return;
      const existing = allocations.find((a) => a.sequence === row.sequence);
      if (existing) existing.amount = fromCents(toCents(existing.amount) + addCents);
      else allocations.push({ sequence: row.sequence, amount: fromCents(addCents) });
    };
    [...rows].sort((a, b) => (a.dueDate || '').localeCompare(b.dueDate || '')).forEach((row) => {
      if (remainingCents <= 0) return;
      const paidCents = Math.round((Number(row.paid) || 0) * 100);
      const gapCents = Math.max(0, Math.round((Number(row.scheduled) || 0) * 100) - paidCents);
      const amountCents = Math.min(gapCents, remainingCents);
      row.paid = (paidCents + amountCents) / 100;
      remainingCents -= amountCents;
      track(row, amountCents);
    });
    // Legacy imports can have a schedule total below totalReceivable: the valid
    // excess lands on the final row so the balance reflects cash received.
    if (remainingCents > 0 && rows.length) {
      const last = [...rows].sort((a, b) => (b.dueDate || '').localeCompare(a.dueDate || ''))[0];
      last.paid = (Math.round((Number(last.paid) || 0) * 100) + remainingCents) / 100;
      track(last, remainingCents);
      remainingCents = 0;
    }
    return (requestedCents - remainingCents) / 100;
  }

  // Oldest instalment that still has money owed on it.
  function nextUnpaidRow(contract) {
    return [...(contract.schedule || [])]
      .filter((row) => row.dueDate && toCents(row.scheduled) - toCents(row.paid) > 0)
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0] || null;
  }

  function recalculate(contract, asOf = today()) {
    const schedule = contract.schedule || [];
    contract.paidTotal = fromCents(schedule.reduce((t, row) => t + toCents(row.paid), 0));
    contract.totalReceivable = +(Number(contract.totalReceivable) || (contract.principal * (1 + contract.interestRate / 100))).toFixed(2);
    contract.markup = +(contract.totalReceivable - contract.principal).toFixed(2);
    contract.outstanding = +Math.max(0, contract.totalReceivable - contract.paidTotal).toFixed(2);
    const due = schedule.filter((row) => row.dueDate && parseISO(row.dueDate) <= asOf);
    contract.dueScheduled = +sum(due, 'scheduled').toFixed(2);
    contract.duePaid = +sum(due, 'paid').toFixed(2);
    contract.overdue = +Math.max(0, contract.dueScheduled - contract.duePaid).toFixed(2);
    let paidPool = contract.duePaid, earliest = null;
    [...due].sort((a, b) => a.dueDate.localeCompare(b.dueDate)).forEach((row) => {
      const allocated = Math.min(paidPool, row.scheduled);
      paidPool -= allocated;
      if (!earliest && row.scheduled - allocated > 1) earliest = parseISO(row.dueDate);
    });
    contract.daysLate = earliest ? daysBetween(earliest, asOf) : 0;
    contract.simpleROI = contract.principal ? contract.markup / contract.principal * 100 : 0;
    contract.annualYield = contract.termMonths ? contract.simpleROI * 12 / contract.termMonths : 0;
    // The instalment the client actually pays is what the schedule says.
    const regular = mostCommon(schedule.filter((r) => r.scheduled > 0).map((r) => +r.scheduled));
    contract.monthlyPayment = regular ?? (contract.termMonths ? contract.totalReceivable / contract.termMonths : 0);
    contract.scheduleTotal = fromCents(schedule.reduce((t, row) => t + toCents(row.scheduled), 0));
    contract.scheduleGap = +(contract.totalReceivable - contract.scheduleTotal).toFixed(2);
    contract.effectiveRate = effectiveRate(contract.principal, contract.contractDate, schedule);
    const closed = contract.outstanding <= CLOSE_TOLERANCE;
    const overdueShare = contract.outstanding ? contract.overdue / contract.outstanding : 0;
    let score = Math.min(85, Math.round(Math.min(45, overdueShare * 100) + Math.min(40, contract.daysLate / 90 * 40)));
    if (contract.mileage) score += Math.min(8, Math.max(0, (contract.mileage - 50000) / 25000));
    if (contract.vehicleYear) score += Math.min(7, Math.max(0, (asOf.getFullYear() - contract.vehicleYear - 4) * 1.5));
    contract.riskScore = closed ? 0 : Math.min(100, Math.round(score));
    if (closed) contract.status = 'Closed';
    else if (contract.overdue <= 1) contract.status = 'Current';
    else if (contract.daysLate <= 30 && overdueShare < 0.5) contract.status = 'Watch';
    else if (contract.daysLate <= 60 || overdueShare < 0.4) contract.status = 'At risk';
    else contract.status = 'Critical';
    if (contract.status === 'Watch') contract.riskScore = Math.max(contract.riskScore, 25);
    if (contract.status === 'At risk') contract.riskScore = Math.max(contract.riskScore, 50);
    if (contract.status === 'Critical') contract.riskScore = Math.max(contract.riskScore, 75);
    contract.isClosed = closed;
    contract.writeOff = closed ? contract.outstanding : 0; // sub-dollar rounding left on settled contracts
    contract.nextDueDate = schedule.filter((r) => r.dueDate && parseISO(r.dueDate) > asOf).sort((a, b) => a.dueDate.localeCompare(b.dueDate))[0]?.dueDate || null;
    contract.lastPaymentDate = lastPaymentDate(contract);
    const next = closed ? null : nextUnpaidRow(contract);
    contract.nextInstallment = next ? {
      sequence: next.sequence,
      dueDate: next.dueDate,
      scheduled: next.scheduled,
      remaining: fromCents(toCents(next.scheduled) - toCents(next.paid)),
      isDue: parseISO(next.dueDate) <= asOf,
      daysLate: parseISO(next.dueDate) <= asOf ? daysBetween(parseISO(next.dueDate), asOf) : 0,
      daysUntil: parseISO(next.dueDate) > asOf ? Math.ceil((parseISO(next.dueDate) - asOf) / DAY_MS) : 0,
    } : null;
    contract.unpaidDue = due.filter((r) => toCents(r.scheduled) - toCents(r.paid) > 100).length;
    contract.paidShare = contract.totalReceivable ? Math.min(1, contract.paidTotal / contract.totalReceivable) : 0;
    contract.bucket = closed ? 'closed' : agingBucket(contract.overdue > 1 ? contract.daysLate : 0);
    return contract;
  }

  function lastPaymentDate(contract) {
    const logged = (contract.paymentLog || []).map((p) => p.date).filter(Boolean).sort();
    const fromSchedule = (contract.schedule || []).filter((r) => r.dueDate && r.paid > 0).map((r) => r.dueDate).sort();
    const candidates = [logged[logged.length - 1], fromSchedule[fromSchedule.length - 1]].filter(Boolean).sort();
    return candidates[candidates.length - 1] || contract.lastPaymentDate || null;
  }

  function agingBucket(days) {
    if (days <= 0) return 'current';
    if (days <= 30) return 'd1_30';
    if (days <= 60) return 'd31_60';
    if (days <= 90) return 'd61_90';
    return 'd90';
  }
  const BUCKETS = ['current', 'd1_30', 'd31_60', 'd61_90', 'd90'];

  // Records a payment on a copy of the contract. Returns { draft, entry }.
  function recordPayment(contract, amount, meta = {}) {
    const draft = clone(contract);
    recalculate(draft, meta.asOf || today());
    const allocations = [];
    const applied = allocatePayment(draft.schedule, amount, draft.outstanding, allocations);
    if (applied <= 0) throw new Error('nothing_to_apply');
    const entry = {
      id: uid('pay'),
      date: meta.date || isoDate(today()),
      amount: applied,
      method: meta.method || 'cash',
      note: meta.note || '',
      kind: meta.kind || 'manual',
      recordedAt: new Date().toISOString(),
      allocations,
    };
    if (meta.sequence) entry.sequence = meta.sequence;
    draft.paymentLog = [...(draft.paymentLog || []), entry];
    recalculate(draft, meta.asOf || today());
    return { draft, entry };
  }

  // One-click payment: exactly what the schedule says is owed on the oldest
  // unpaid instalment (or a specific instalment when `sequence` is given).
  function payInstallment(contract, meta = {}) {
    const work = clone(contract);
    recalculate(work, meta.asOf || today());
    const row = meta.sequence
      ? (work.schedule || []).find((r) => r.sequence === meta.sequence)
      : nextUnpaidRow(work);
    if (!row) throw new Error('nothing_to_apply');
    // One-click payment is only for instalments that are on schedule. When a
    // contract is in arrears the amount actually received must be entered.
    if (work.overdue > 1 && !meta.allowOverdue) throw new Error('overdue_manual');
    const remaining = fromCents(toCents(row.scheduled) - toCents(row.paid));
    if (remaining <= 0) throw new Error('nothing_to_apply');
    // Earlier unpaid rows are always settled first, so a specific later row is
    // only paid directly when everything before it is already covered.
    return recordPayment(work, remaining, { ...meta, kind: 'installment', sequence: row.sequence });
  }

  function canReverse(entry) { return Array.isArray(entry?.allocations) && entry.allocations.length > 0; }

  function reversePayment(contract, entryId, asOf = today()) {
    const draft = clone(contract);
    const entry = (draft.paymentLog || []).find((p) => p.id === entryId);
    if (!entry) throw new Error('payment_not_found');
    if (!canReverse(entry)) throw new Error('payment_not_reversible');
    entry.allocations.forEach((a) => {
      const row = (draft.schedule || []).find((r) => r.sequence === a.sequence);
      if (row) row.paid = fromCents(Math.max(0, toCents(row.paid) - toCents(a.amount)));
    });
    draft.paymentLog = draft.paymentLog.filter((p) => p.id !== entryId);
    recalculate(draft, asOf);
    return draft;
  }

  // Unified ledger: logged payments carry real dates; cash that arrived via
  // Excel import only exists on schedule rows and is listed by due date.
  function ledger(contracts, { includeClosed = false } = {}) {
    const out = [];
    contracts.forEach((c) => {
      if (!includeClosed && c.isClosed) return;
      const log = c.paymentLog || [];
      log.forEach((p) => out.push({ ...p, source: 'log', contract: c, reversible: canReverse(p) }));
      let legacyCents = toCents(c.paidTotal) - log.reduce((t, p) => t + toCents(p.amount), 0);
      if (legacyCents <= 0) return;
      [...(c.schedule || [])].filter((r) => r.dueDate && r.paid > 0).sort((a, b) => a.dueDate.localeCompare(b.dueDate)).forEach((r) => {
        if (legacyCents <= 0) return;
        const part = Math.min(toCents(r.paid), legacyCents);
        legacyCents -= part;
        out.push({ id: `imp-${c.id}-${r.sequence}`, date: r.dueDate, amount: fromCents(part), method: 'import', note: '', source: 'import', sequence: r.sequence, scheduled: r.scheduled, contract: c, reversible: false });
      });
    });
    return out.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.recordedAt || '').localeCompare(a.recordedAt || ''));
  }

  function monthBounds(asOf, offset) {
    const start = new Date(asOf.getFullYear(), asOf.getMonth() + offset, 1, 12);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 0, 12);
    return { start, end };
  }

  function monthSeries(contracts, asOf, startOffset, endOffset) {
    const rows = [];
    for (let offset = startOffset; offset <= endOffset; offset++) {
      const { start, end } = monthBounds(asOf, offset);
      let scheduled = 0, paid = 0;
      contracts.forEach((c) => (c.schedule || []).forEach((row) => {
        const d = parseISO(row.dueDate);
        if (d && d >= start && d <= end) { scheduled += +row.scheduled || 0; paid += +row.paid || 0; }
      }));
      rows.push({ start, scheduled, paid, isCurrent: offset === 0, isFuture: offset > 0 });
    }
    return rows;
  }

  // Collections worklist: one row per open contract, keyed on the oldest
  // unpaid instalment. Overdue first (oldest first), then by due date.
  function collectionQueue(contracts, asOf = today(), horizonDays = 31) {
    const horizon = addDays(asOf, horizonDays);
    return contracts
      .filter((c) => !c.isClosed && c.nextInstallment)
      .filter((c) => parseISO(c.nextInstallment.dueDate) <= horizon)
      .map((c) => {
        const n = c.nextInstallment;
        const group = n.isDue ? 'overdue' : n.daysUntil <= 7 ? 'week' : 'month';
        return { contract: c, installment: n, group };
      })
      .sort((a, b) => {
        const order = { overdue: 0, week: 1, month: 2 };
        return order[a.group] - order[b.group] || a.installment.dueDate.localeCompare(b.installment.dueDate) || b.contract.overdue - a.contract.overdue;
      });
  }

  function portfolioMetrics(contracts, asOf = today()) {
    const open = contracts.filter((c) => !c.isClosed);
    const closed = contracts.filter((c) => c.isClosed);
    const outstanding = sum(open, 'outstanding');
    const atRisk = open.filter((c) => c.riskScore >= 50);
    const dueScheduled = sum(open, 'dueScheduled');
    const duePaid = sum(open, 'duePaid');
    const principalAll = sum(contracts, 'principal');
    const markupAll = sum(contracts, 'markup');
    const openPrincipal = sum(open, 'principal');
    const weightedAnnualYield = openPrincipal ? open.reduce((t, c) => t + c.annualYield * c.principal, 0) / openPrincipal : 0;
    const rated = open.filter((c) => c.effectiveRate != null);
    const ratedPrincipal = sum(rated, 'principal');
    const weightedEffectiveRate = ratedPrincipal ? rated.reduce((t, c) => t + c.effectiveRate * c.principal, 0) / ratedPrincipal : null;
    const scheduleIssues = contracts.filter((c) => Math.abs(c.scheduleGap || 0) > 0.5 || !(c.schedule || []).length);
    const par = (days) => outstanding ? sum(open.filter((c) => c.overdue > 1 && c.daysLate > days), 'outstanding') / outstanding * 100 : 0;
    const { start, end } = monthBounds(asOf, 0);
    const monthRows = [];
    contracts.forEach((c) => (c.schedule || []).forEach((r) => { const d = parseISO(r.dueDate); if (d && d >= start && d <= end) monthRows.push(r); }));
    const collectedThisMonth = ledger(contracts, { includeClosed: true })
      .filter((p) => { const d = parseISO(p.date); return d && d >= start && d <= end; })
      .reduce((t, p) => t + p.amount, 0);
    const weekEnd = addDays(asOf, 7);
    const dueNext7 = open.reduce((t, c) => t + (c.schedule || []).filter((r) => { const d = parseISO(r.dueDate); return d && d > asOf && d <= weekEnd; }).reduce((s, r) => s + Math.max(0, r.scheduled - r.paid), 0), 0);
    const buckets = BUCKETS.map((key) => {
      const rows = open.filter((c) => c.bucket === key);
      return { key, count: rows.length, outstanding: sum(rows, 'outstanding'), overdue: sum(rows, 'overdue'), share: outstanding ? sum(rows, 'outstanding') / outstanding * 100 : 0 };
    });
    const borrowers = [...new Set(open.map((c) => c.borrower))].map((name) => {
      const rows = open.filter((c) => c.borrower === name);
      return { name, count: rows.length, outstanding: sum(rows, 'outstanding'), overdue: sum(rows, 'overdue'), share: outstanding ? sum(rows, 'outstanding') / outstanding * 100 : 0 };
    }).sort((a, b) => b.outstanding - a.outstanding);
    return {
      open, closed, atRisk, activeCount: open.length, closedCount: closed.length,
      outstanding, overdue: sum(open, 'overdue'), atRiskExposure: sum(atRisk, 'outstanding'),
      overdueCount: open.filter((c) => c.overdue > 1).length,
      collected: sum(open, 'paidTotal'), dueScheduled, duePaid,
      collectionRate: dueScheduled ? duePaid / dueScheduled * 100 : 0,
      originated: principalAll, contractedProfit: markupAll, roi: principalAll ? markupAll / principalAll * 100 : 0,
      openProfit: sum(open, 'markup'), weightedAnnualYield, weightedEffectiveRate, scheduleIssues,
      par30: par(30), par90: par(90), buckets, borrowers,
      plannedThisMonth: sum(monthRows, 'scheduled'), collectedThisMonth, dueNext7,
      avgTerm: contracts.length ? sum(contracts, 'termMonths') / contracts.length : 0,
    };
  }

  const api = {
    CLOSE_TOLERANCE, BUCKETS, toCents, fromCents, sum, clone, parseISO, isoDate, today, daysBetween, addMonths, addDays,
    xirr, effectiveRate, generateSchedule, allocatePayment, nextUnpaidRow, recalculate, agingBucket, recordPayment, payInstallment,
    canReverse, reversePayment, ledger, monthSeries, monthBounds, collectionQueue, portfolioMetrics,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.AFCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
