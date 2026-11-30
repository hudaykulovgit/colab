const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const html = read('index.html');
const appJs = read('assets/app.js');
const i18nJs = read('assets/i18n.js');
const css = read('assets/app.css');

test('index.html loads the split assets and keeps no bundled portfolio data', () => {
  for (const asset of ['/assets/app.css', '/assets/core.js', '/assets/i18n.js', '/assets/app.js']) assert.match(html, new RegExp(asset.replace(/\//g, '\\/')));
  assert.doesNotMatch(html, /SEED_DATA/);
  assert.doesNotMatch(appJs, /SEED_DATA/);
  assert.ok(Buffer.byteLength(html) < 40000, 'index.html should stay a light shell');
});

test('front-end scripts parse', () => {
  for (const [name, src] of [['core.js', read('assets/core.js')], ['i18n.js', i18nJs], ['app.js', appJs]]) {
    assert.doesNotThrow(() => new vm.Script(src, { filename: name }), name);
  }
});

test('every translation key exists in both Russian and English', () => {
  const ctx = { window: {} };
  vm.runInNewContext(i18nJs, ctx);
  const { ru, en } = ctx.window.AF_I18N;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ru).sort());
  const used = new Set([
    ...[...appJs.matchAll(/\bt\('([a-z0-9_]+)'/g)].map((m) => m[1]),
    ...[...html.matchAll(/data-i18n(?:-placeholder|-title|-aria)?="([a-z0-9_]+)"/g)].map((m) => m[1]),
  ]);
  for (const key of used) assert.ok(key in ru, `missing ru key: ${key}`);
});

test('closed contracts are hidden by default in contracts and payments', () => {
  assert.match(appJs, /let contractScope = 'open'/);
  assert.match(html, /data-scope="open"[^>]*>|class="seg-btn active" data-scope="open"/);
  assert.match(html, /<input type="checkbox" id="ledgerIncludeClosed">/);
  assert.match(appJs, /C\.ledger\(contracts, \{ includeClosed \}\)/);
});

test('one-click Pay posts the scheduled amount and can be undone', () => {
  assert.match(appJs, /data-pay="/);
  assert.match(appJs, /C\.payInstallment\(c, \{ date: todayISO, method: 'cash', asOf \}\)/);
  assert.match(appJs, /label: t\('btn_undo'\), onClick: \(\) => undoPayment\(id, result\.entry\.id, false\)/);
});

test('contracts in arrears get manual entry instead of one-click pay', () => {
  assert.match(appJs, /const inArrears = \(c\) => c\.overdue > 1/);
  assert.match(appJs, /if \(inArrears\(c\)\) return `<button type="button" class="btn btn-manual/);
  assert.match(css, /\.tabs \{ flex: 0 0 auto; \}/);
});

test('financial writes update the UI only after the API confirms', () => {
  assert.match(appJs, /res\.status !== 200 \|\| result\.errors\?\.length/);
  assert.match(appJs, /await saveContracts\(result\.draft\);\s*pending\.delete/);
});

test('entry dialogs ask before discarding typed data', () => {
  assert.match(appJs, /confirm_discard_changes/);
  assert.match(appJs, /addEventListener\('cancel'/);
});

test('Excel import still routes Payments sheets to the import API', () => {
  assert.match(appJs, /const paymentSheet = \/payment\|плат\[её\]ж\|оплат\/i/);
  assert.match(appJs, /JSON\.stringify\(\{ rows, paymentRows \}\)/);
});

test('design system: warm monochrome tokens, no Inter/Roboto, reduced-motion fallback', () => {
  assert.match(css, /--bg: #F7F6F3/);
  assert.match(css, /--line: #EAEAEA/);
  assert.match(html, /family=Geist/);
  assert.doesNotMatch(html + css, /Inter|Roboto|Material\+Symbols/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(html, /<form class="logout-form" method="post" action="\/logout">/);
  assert.match(i18nJs, /profile_name: 'Miraziz Mirjalolov'/);
});
