// Local static preview. Serves the app shell and /assets/*. The contracts API
// answers from an optional local JSON file (never committed) or returns 503,
// in which case the app shows its "database unreachable" banner.
//   node scripts/preview.js [path/to/contracts.json]
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const port = Number(process.env.PORT) || 43127;
const samplePath = process.argv[2] ? path.resolve(process.argv[2]) : null;
let sample = samplePath && fs.existsSync(samplePath) ? JSON.parse(fs.readFileSync(samplePath, 'utf8')) : null;
if (sample && !Array.isArray(sample)) sample = sample.contracts || [];

const middlewareSource = fs.readFileSync(path.join(root, 'middleware.js'), 'utf8');
const loginStart = middlewareSource.indexOf('function loginPage');
const loginEnd = middlewareSource.indexOf('export default', loginStart);
const loginContext = {};
vm.runInNewContext(middlewareSource.slice(loginStart, loginEnd), loginContext);

const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };

http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  if (url.pathname === '/api/contracts') {
    if (!sample) return json(res, 503, { error: 'API unavailable in static preview' });
    if (req.method === 'GET') return json(res, 200, { contracts: sample });
    if (req.method === 'PUT') {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        const list = (JSON.parse(body || '{}').contracts) || [];
        list.forEach((c) => { const i = sample.findIndex((x) => x.id === c.id); if (i >= 0) sample[i] = c; else sample.unshift(c); });
        json(res, 200, { saved: list.length });
      });
      return undefined;
    }
    if (req.method === 'DELETE') { sample = sample.filter((c) => c.id !== url.searchParams.get('id')); return json(res, 200, { deleted: url.searchParams.get('id') }); }
  }
  if (url.pathname.startsWith('/api/')) return json(res, 503, { error: 'API unavailable in static preview' });
  if (url.pathname === '/login') {
    if (req.method === 'POST') { res.writeHead(303, { Location: '/' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(loginContext.loginPage(false));
  }
  if (url.pathname.startsWith('/assets/')) {
    const file = path.join(root, 'assets', path.basename(url.pathname));
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    return fs.createReadStream(file).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  return fs.createReadStream(path.join(root, 'index.html')).pipe(res);
}).listen(port, '127.0.0.1', () => {
  console.log(`Autofinance preview: http://127.0.0.1:${port}${sample ? ` (sample: ${sample.length} contracts)` : ' (no sample data)'}`);
});
