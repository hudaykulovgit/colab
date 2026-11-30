const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../assets/core.js');

const asOf = C.parseISO('2026-11-30');
function contract(overrides = {}) {
  const total = 1200;
  return C.recalculate({
    id: 'T-1', assetName: 'Test car', assetType: 'Car', borrower: 'Client', principal: 1000, interestRate: 20,
    totalReceivable: total, termMonths: 12, contractDate: '2026-05-01', firstDueDate: '2026-06-01',
    schedule: C.generateSchedule('2026-06-01', 12, total), paymentLog: [], ...overrides,
  }, asOf);
}

test('schedule generation balances to the cent', () => {
  const schedule = C.generateSchedule('2026-08-31', 12, 10000);
  assert.equal(schedule.reduce((s, r) => s + Math.round(r.scheduled * 100), 0), 1000000);
  assert.equal(schedule[11].scheduled, 833.37);
  assert.equal(schedule[6].dueDate, '2027-02-28');
});

test('allocation records cents and handles legacy schedule gaps', () => {
  const schedule = [{ sequence: 1, dueDate: '2026-01-01', scheduled: 100, paid: 99.99 }, { sequence: 2, dueDate: '2026-02-01', scheduled: 0, paid: 0 }];
  const alloc = [];
  assert.equal(C.allocatePayment(schedule, 0.02, 0.02, alloc), 0.02);
  assert.equal(schedule[0].paid, 100);
  assert.equal(schedule[1].paid, 0.01);
  assert.deepEqual(alloc, [{ sequence: 1, amount: 0.01 }, { sequence: 2, amount: 0.01 }]);
});

const onTime = (overrides = {}) => contract({ firstDueDate: '2026-12-01', schedule: C.generateSchedule('2026-12-01', 12, 1200), ...overrides });

test('payInstallment pays exactly the oldest unpaid instalment', () => {
  const c = onTime();
  assert.equal(c.nextInstallment.sequence, 1);
  const { draft, entry } = C.payInstallment(c, { date: '2026-11-30', asOf });
  assert.equal(entry.amount, 100);
  assert.equal(entry.sequence, 1);
  assert.equal(draft.schedule[0].paid, 100);
  assert.equal(draft.nextInstallment.sequence, 2);
  assert.equal(c.schedule[0].paid, 0, 'original contract is not mutated');
});

test('payInstallment finishes a partly paid instalment', () => {
  const c = onTime();
  c.schedule[0].paid = 60; C.recalculate(c, asOf);
  const { entry } = C.payInstallment(c, { asOf });
  assert.equal(entry.amount, 40);
});

test('reversePayment restores the schedule exactly', () => {
  const c = contract();
  const { draft, entry } = C.recordPayment(c, 250, { date: '2026-11-30', asOf });
  assert.deepEqual(draft.schedule.slice(0, 3).map((r) => r.paid), [100, 100, 50]);
  const back = C.reversePayment(draft, entry.id, asOf);
  assert.deepEqual(back.schedule.map((r) => r.paid), c.schedule.map((r) => r.paid));
  assert.equal(back.paymentLog.length, 0);
});

test('balances at or under $1 count as closed', () => {
  const c = contract();
  c.schedule.forEach((r) => { r.paid = r.scheduled; });
  c.schedule[11].paid -= 0.6;
  C.recalculate(c, asOf);
  assert.equal(c.status, 'Closed');
  assert.equal(c.isClosed, true);
  assert.equal(c.nextInstallment, null);
});

test('ledger hides closed contracts unless asked and avoids double counting', () => {
  const open = contract({ id: 'OPEN' });
  open.schedule[0].paid = 100; C.recalculate(open, asOf); // imported cash, no log entry
  const paid = C.recordPayment(open, 100, { date: '2026-11-29', asOf }).draft;
  const closed = contract({ id: 'CLOSED' });
  closed.schedule.forEach((r) => { r.paid = r.scheduled; }); C.recalculate(closed, asOf);
  const rows = C.ledger([paid, closed]);
  assert.ok(rows.every((r) => r.contract.id === 'OPEN'));
  assert.equal(rows.reduce((s, r) => s + r.amount, 0), 200);
  assert.equal(rows.filter((r) => r.source === 'import').length, 1);
  assert.ok(C.ledger([paid, closed], { includeClosed: true }).some((r) => r.contract.id === 'CLOSED'));
});

test('collection queue puts overdue first and skips closed contracts', () => {
  const late = contract({ id: 'LATE' });
  const fresh = contract({ id: 'FRESH', firstDueDate: '2026-12-03', schedule: C.generateSchedule('2026-12-03', 12, 1200) });
  const done = contract({ id: 'DONE' }); done.schedule.forEach((r) => { r.paid = r.scheduled; }); C.recalculate(done, asOf);
  const q = C.collectionQueue([fresh, done, late], asOf);
  assert.deepEqual(q.map((r) => [r.contract.id, r.group]), [['LATE', 'overdue'], ['FRESH', 'week']]);
});

test('aging buckets and PAR use days past due', () => {
  const late = contract({ id: 'LATE' }); // first instalment due 2026-06-01, unpaid
  assert.equal(late.bucket, 'd90');
  const m = C.portfolioMetrics([late, contract({ id: 'NEW', firstDueDate: '2026-12-15', schedule: C.generateSchedule('2026-12-15', 12, 1200) })], asOf);
  assert.equal(m.buckets.find((b) => b.key === 'd90').count, 1);
  assert.equal(m.buckets.find((b) => b.key === 'current').count, 1);
  assert.equal(Math.round(m.par30), 50);
});

test('one-click pay is refused for contracts in arrears', () => {
  const late = contract(); // instalments due since 2026-06-01, unpaid
  assert.ok(late.overdue > 1);
  assert.throws(() => C.payInstallment(late, { asOf }), /overdue_manual/);
  const { entry } = C.recordPayment(late, 333, { asOf });
  assert.equal(entry.amount, 333, 'manual amount is still accepted');
});

test('effective annual rate (XIRR) of a flat 25% / 12-month loan is about 53%, not 25%', () => {
  const rate = C.effectiveRate(9000, '2026-01-01', C.generateSchedule('2026-02-01', 12, 11250));
  assert.ok(rate > 52 && rate < 55, `got ${rate}`);
  const c = contract();
  assert.equal(Math.round(c.annualYield), 20); // simple: 20% markup over 12 months
  assert.ok(c.effectiveRate > c.annualYield * 1.7);
});

test('monthly payment comes from the schedule and gaps are flagged', () => {
  const c = contract({ totalReceivable: 1250 });
  assert.equal(c.monthlyPayment, 100);
  assert.equal(c.scheduleGap, 50);
  assert.equal(C.portfolioMetrics([c], asOf).scheduleIssues.length, 1);
});
