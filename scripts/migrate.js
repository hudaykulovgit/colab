// Creates the tables if missing. Optionally seeds contracts from a JSON file
// (an export from the dashboard, or { contracts: [...] }). Safe to re-run:
// upsertContract does INSERT ... ON CONFLICT DO UPDATE.
//
// Usage:
//   npx dotenv -e .env.local -- node scripts/migrate.js [path/to/export.json]

const fs = require('fs');
const path = require('path');
const { getSql } = require('../lib/db');
const { upsertContract } = require('../lib/contracts');

async function main() {
  const sql = getSql();
  console.log('Creating tables (if not present)...');
  const schema = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  for (const statement of schema.split(';').map((s) => s.trim()).filter(Boolean)) await sql.query(statement);

  const file = process.argv[2];
  if (!file) { console.log('No seed file given; tables are ready.'); return; }
  const parsed = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const contracts = Array.isArray(parsed) ? parsed : parsed.contracts || [];
  console.log(`Seeding ${contracts.length} contracts from ${file}...`);
  for (const contract of contracts) { await upsertContract(contract); process.stdout.write('.'); }
  console.log('\nDone.');
}

main().catch((err) => { console.error(err); process.exit(1); });
