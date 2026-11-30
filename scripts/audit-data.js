// Read-only integrity audit. Reads contracts from Neon (DATABASE_URL), or
// from a JSON export when a path is given. Never writes anything.
//   npx dotenv -e .env.local -- node scripts/audit-data.js [--strict]
//   node scripts/audit-data.js path/to/export.json
const fs = require('node:fs');
const path = require('node:path');

async function loadContracts() {
  const file = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
  if (file) {
    const parsed = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
    return Array.isArray(parsed) ? parsed : parsed.contracts || [];
  }
  const { fetchAllContracts } = require('../lib/contracts');
  return fetchAllContracts();
}

(async () => {
  const contracts = await loadContracts();
  const issues = [];
  const cents = (value) => Math.round((Number(value) || 0) * 100);
  for (const contract of contracts) {
    const schedule = Array.isArray(contract.schedule) ? contract.schedule : [];
    const scheduleCents = schedule.reduce((sum, row) => sum + cents(row.scheduled), 0);
    const paidCents = schedule.reduce((sum, row) => sum + cents(row.paid), 0);
    const expectedCents = cents(contract.totalReceivable);
    const loggedCents = (contract.paymentLog || []).reduce((sum, p) => sum + cents(p.amount), 0);
    if (schedule.length !== Number(contract.termMonths)) issues.push({ id: contract.id, check: 'term rows', expected: contract.termMonths, actual: schedule.length });
    if (scheduleCents !== expectedCents) issues.push({ id: contract.id, check: 'schedule total', expected: expectedCents / 100, actual: scheduleCents / 100, difference: (scheduleCents - expectedCents) / 100 });
    if (paidCents > expectedCents) issues.push({ id: contract.id, check: 'overpaid', expected: expectedCents / 100, actual: paidCents / 100 });
    if (loggedCents > paidCents) issues.push({ id: contract.id, check: 'log exceeds schedule paid', expected: paidCents / 100, actual: loggedCents / 100 });
    for (let i = 1; i < schedule.length; i += 1) {
      if (String(schedule[i].dueDate) <= String(schedule[i - 1].dueDate)) issues.push({ id: contract.id, check: 'due-date order', expected: `after ${schedule[i - 1].dueDate}`, actual: schedule[i].dueDate });
    }
    if (!contract.borrower || /not specified/i.test(contract.borrower)) issues.push({ id: contract.id, check: 'borrower missing', expected: 'name', actual: contract.borrower || '' });
  }
  console.log(`Audited ${contracts.length} contracts.`);
  if (issues.length) { console.table(issues); console.log(`${issues.length} issue(s) need source review; no records were changed.`); }
  else console.log('No data-integrity issues found.');
  if (process.argv.includes('--strict') && issues.length) process.exitCode = 1;
})().catch((err) => { console.error(err); process.exit(1); });
