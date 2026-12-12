'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const port = Number(process.env.PORT || 3000);
const dbPath = process.env.DATABASE_PATH || path.join(__dirname, 'pulsewatch.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS endpoints (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    mode TEXT NOT NULL,
    color TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'UP',
    last_latency INTEGER,
    last_status_code INTEGER,
    last_checked TEXT,
    total_checks INTEGER NOT NULL DEFAULT 0,
    successful_checks INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS probe_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp_utc TEXT NOT NULL,
    endpoint_id TEXT,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    status_code TEXT,
    latency_ms INTEGER NOT NULL,
    status TEXT NOT NULL,
    error TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS alerts (
    id TEXT PRIMARY KEY,
    time TEXT NOT NULL,
    severity TEXT NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    latency_ms INTEGER,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

const colors = ['#10b981', '#38bdf8', '#a855f7', '#f43f5e', '#fb923c', '#14b8a6', '#818cf8'];
const defaults = [
  ['ep-1', 'Example.com Primary', 'https://example.com', 'live', colors[0]],
  ['ep-2', 'GitHub Public API', 'https://api.github.com', 'live', colors[1]],
  ['ep-3', 'HTTPBin Edge Echo', 'https://httpbin.org/get', 'live', colors[2]],
  ['ep-4', 'Checkout Service (US-East)', 'https://checkout.acme-store.internal/health', 'simulated', colors[3]],
  ['ep-5', 'Search Indexer Cluster', 'https://search.acme-store.internal/v1/ping', 'simulated', colors[4]],
];

const endpointCount = db.prepare('SELECT COUNT(*) AS count FROM endpoints').get().count;
if (endpointCount === 0) {
  const insert = db.prepare(`
    INSERT INTO endpoints (id, name, url, mode, color)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const endpoint of defaults) insert.run(...endpoint);
}

if (!db.prepare("SELECT 1 FROM settings WHERE key = 'slow_threshold_ms'").get()) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('slow_threshold_ms', '1500');
}

function getThreshold() {
  return Number(db.prepare("SELECT value FROM settings WHERE key = 'slow_threshold_ms'").get()?.value || 1500);
}

function getJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1_000_000) reject(new Error('Request body too large'));
    });
    req.on('end', () => {
      try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Invalid JSON')); }
    });
  });
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function formatTime(date) {
  return date.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function dashboardData() {
  const endpoints = db.prepare('SELECT * FROM endpoints ORDER BY rowid').all().map(endpoint => {
    const history = db.prepare(`
      SELECT latency_ms FROM probe_logs
      WHERE endpoint_id = ?
      ORDER BY id DESC LIMIT 20
    `).all(endpoint.id).reverse().map(row => row.latency_ms);
    return {
      id: endpoint.id,
      name: endpoint.name,
      url: endpoint.url,
      mode: endpoint.mode,
      color: endpoint.color,
      status: endpoint.status,
      lastLatency: endpoint.last_latency,
      lastStatusCode: endpoint.last_status_code,
      lastChecked: endpoint.last_checked,
      totalChecks: endpoint.total_checks,
      successfulChecks: endpoint.successful_checks,
      history,
    };
  });
  const alerts = db.prepare('SELECT * FROM alerts ORDER BY created_at DESC LIMIT 50').all().map(row => ({
    id: row.id,
    time: row.time,
    severity: row.severity,
    name: row.name,
    url: row.url,
    latencyMs: row.latency_ms,
    message: row.message,
  }));
  const timestamps = db.prepare(`
    SELECT timestamp_utc FROM probe_logs
    GROUP BY timestamp_utc ORDER BY id DESC LIMIT 20
  `).all().reverse().map(row => formatTime(new Date(row.timestamp_utc)));
  const csvLogs = db.prepare('SELECT * FROM probe_logs ORDER BY id DESC LIMIT 500').all().reverse();

  return { endpoints, alerts, timestamps, csvLogs, slowThresholdMs: getThreshold() };
}

async function probeEndpoint(endpoint, forceSpike) {
  if (endpoint.mode === 'simulated') {
    await new Promise(resolve => setTimeout(resolve, 80 + Math.random() * 140));
    if (Math.random() < 0.025) {
      return { ok: false, statusCode: 503, latencyMs: 1850 + Math.round(Math.random() * 600), error: 'HTTP 503 Service Unavailable' };
    }
    const latency = forceSpike
      ? getThreshold() + 320 + Math.round(Math.random() * 650)
      : Math.max(55, Math.round((endpoint.last_latency || 260) + (Math.random() - 0.45) * 110));
    return { ok: true, statusCode: 200, latencyMs: latency, error: '' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  const start = performance.now();
  try {
    const response = await fetch(endpoint.url, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timeout);
    const latency = Math.round(performance.now() - start) + (forceSpike ? getThreshold() + 320 : 0);
    const ok = response.status >= 200 && response.status < 400;
    return { ok, statusCode: response.status, latencyMs: Math.max(12, latency), error: ok ? '' : `HTTP ${response.status}` };
  } catch (error) {
    clearTimeout(timeout);
    return {
      ok: false,
      statusCode: null,
      latencyMs: Math.round(performance.now() - start),
      error: error.name === 'AbortError' ? 'Request Timed Out (>8000ms)' : 'Unreachable / DNS or Network Error',
    };
  }
}

async function runChecks() {
  const endpoints = db.prepare('SELECT * FROM endpoints ORDER BY rowid').all();
  const now = new Date();
  const iso = now.toISOString();
  const timeLabel = formatTime(now);
  const threshold = getThreshold();
  const results = await Promise.all(endpoints.map(endpoint => probeEndpoint({
    ...endpoint,
    last_latency: endpoint.last_latency,
  }, false)));

  const updateEndpoint = db.prepare(`
    UPDATE endpoints SET status = ?, last_latency = ?, last_status_code = ?, last_checked = ?,
      total_checks = total_checks + 1,
      successful_checks = successful_checks + ?
    WHERE id = ?
  `);
  const insertLog = db.prepare(`
    INSERT INTO probe_logs (timestamp_utc, endpoint_id, name, url, status_code, latency_ms, status, error)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertAlert = db.prepare(`
    INSERT OR REPLACE INTO alerts (id, time, severity, name, url, latency_ms, message, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (let index = 0; index < endpoints.length; index++) {
    const endpoint = endpoints[index];
    const result = results[index];
    const status = !result.ok ? 'DOWN' : result.latencyMs > threshold ? 'SLOW' : 'UP';
    updateEndpoint.run(status, result.latencyMs, result.statusCode, timeLabel, result.ok ? 1 : 0, endpoint.id);
    insertLog.run(iso, endpoint.id, endpoint.name, endpoint.url, result.statusCode ?? 'ERR',
      result.latencyMs, status, result.error);
    if (status !== 'UP') {
      const message = status === 'DOWN'
        ? (result.error || 'Endpoint failed health check')
        : `Latency ${result.latencyMs}ms exceeded ${threshold}ms threshold`;
      insertAlert.run(`al-${Date.now()}-${index}`, timeLabel, status, endpoint.name, endpoint.url,
        result.latencyMs, message, iso);
    }
  }
  db.prepare('DELETE FROM alerts WHERE id NOT IN (SELECT id FROM alerts ORDER BY created_at DESC LIMIT 50)').run();
  return dashboardData();
}

const server = http.createServer(async (req, res) => {
  const requestUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    if (req.method === 'GET' && requestUrl.pathname === '/api/dashboard') {
      return sendJson(res, 200, dashboardData());
    }
    if (req.method === 'GET' && requestUrl.pathname === '/api/export.csv') {
      const rows = db.prepare('SELECT * FROM probe_logs ORDER BY id ASC').all();
      const headers = ['timestamp_utc', 'name', 'url', 'status_code', 'latency_ms', 'status', 'error'];
      const csvCell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
      const csv = [headers.join(','), ...rows.map(row => headers.map(header => csvCell(row[header])).join(','))].join('\n');
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="performance_log.csv"' });
      return res.end(csv);
    }
    if (req.method === 'POST' && requestUrl.pathname === '/api/checks') {
      return sendJson(res, 200, await runChecks());
    }
    if (req.method === 'POST' && requestUrl.pathname === '/api/endpoints') {
      const body = await getJsonBody(req);
      if (!body.name || !body.url) return sendJson(res, 400, { error: 'Name and URL are required' });
      const id = `ep-${Date.now()}`;
      const color = colors[db.prepare('SELECT COUNT(*) AS count FROM endpoints').get().count % colors.length];
      db.prepare('INSERT INTO endpoints (id, name, url, mode, color) VALUES (?, ?, ?, ?, ?)')
        .run(id, body.name, body.url, body.mode === 'simulated' ? 'simulated' : 'live', color);
      return sendJson(res, 201, dashboardData());
    }
    if (req.method === 'PUT' && /^\/api\/endpoints\/[^/]+$/.test(requestUrl.pathname)) {
      const id = decodeURIComponent(requestUrl.pathname.split('/').pop());
      const body = await getJsonBody(req);
      if (!body.name || !body.url) return sendJson(res, 400, { error: 'Name and URL are required' });
      const result = db.prepare('UPDATE endpoints SET name = ?, url = ?, mode = ? WHERE id = ?')
        .run(body.name, body.url, body.mode === 'simulated' ? 'simulated' : 'live', id);
      if (!result.changes) return sendJson(res, 404, { error: 'Endpoint not found' });
      return sendJson(res, 200, dashboardData());
    }
    if (req.method === 'DELETE' && /^\/api\/endpoints\/[^/]+$/.test(requestUrl.pathname)) {
      const id = decodeURIComponent(requestUrl.pathname.split('/').pop());
      db.prepare('DELETE FROM probe_logs WHERE endpoint_id = ?').run(id);
      const result = db.prepare('DELETE FROM endpoints WHERE id = ?').run(id);
      if (!result.changes) return sendJson(res, 404, { error: 'Endpoint not found' });
      return sendJson(res, 200, dashboardData());
    }
    if (req.method === 'PUT' && requestUrl.pathname === '/api/settings/threshold') {
      const body = await getJsonBody(req);
      const threshold = Math.max(50, Number(body.value) || 1500);
      db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('slow_threshold_ms', ?)").run(String(threshold));
      return sendJson(res, 200, { slowThresholdMs: threshold });
    }
    if (req.method === 'DELETE' && requestUrl.pathname === '/api/alerts') {
      db.prepare('DELETE FROM alerts').run();
      return sendJson(res, 200, dashboardData());
    }

    if (req.method === 'GET') {
      let pathname = requestUrl.pathname === '/' ? '/index.html' : requestUrl.pathname;
      const filePath = path.join(__dirname, path.normalize(pathname).replace(/^[/\\]+/, ''));
      if (!filePath.startsWith(__dirname) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        return res.end('Not found');
      }
      const contentType = filePath.endsWith('.html') ? 'text/html; charset=utf-8'
        : filePath.endsWith('.js') ? 'text/javascript; charset=utf-8'
        : filePath.endsWith('.css') ? 'text/css; charset=utf-8' : 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': contentType });
      return fs.createReadStream(filePath).pipe(res);
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

server.listen(port, () => {
  console.log(`PulseWatch running at http://localhost:${port}`);
});
