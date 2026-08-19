// F2-A: Hafif operasyonel metrikler. İstek sayısı, gecikme (ortalama/p95/max),
// başarı-başarısızlık oranı ve son hataları bellekte tutar; /api/metrics üzerinden
// process-mem değil, uygulama düzeyi sağlık göstergeleri sunar. Admin+JWT ile.
//
// Metrikler yalnızca bellekte (process içi) tutulur — tek process deployment için
// yeterlidir; çoklu process'ta harici bir toplayıcıya bağlanmak WAL yerine monolog
// gerektirir (F2-B kaos senaryosunda tek instance varsayılır).

const crypto = require('crypto');

const HISTORY = new Map(); // key: (method, route) -> { count, errors, latencies[] }
const TOTAL = { count: 0, errors: 0, sum: 0 };
const RECENT_ERRORS = []; // son 100 hata { at, method, url, status, msg }
const STARTED_AT = Date.now();

function recordRoute(req, durationMs, status) {
  const key = `${req.method} ${(req.route && req.route.path) || req.baseUrl || req.path}`;
  const entry = HISTORY.get(key) || { count: 0, errors: 0, latencies: [] };
  entry.count += 1;
  entry.latencies.push(durationMs);
  if (entry.latencies.length > 200) entry.latencies.shift();
  if (status >= 400) entry.errors += 1;
  HISTORY.set(key, entry);

  TOTAL.count += 1;
  TOTAL.sum += durationMs;
  if (status >= 400) TOTAL.errors += 1;
  if (status >= 500) {
    RECENT_ERRORS.push({ at: new Date().toISOString(), method: req.method, url: req.originalUrl, status });
    if (RECENT_ERRORS.length > 100) RECENT_ERRORS.shift();
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return Math.round(sorted[Math.max(0, idx)]);
}

function snapshot() {
  const totalMs = TOTAL.count ? TOTAL.sum / TOTAL.count : 0;
  const routes = [];
  for (const [key, e] of HISTORY.entries()) {
    const sorted = [...e.latencies].sort((a, b) => a - b);
    routes.push({
      route: key,
      count: e.count,
      errors: e.errors,
      errorRate: e.count ? Math.round((e.errors / e.count) * 1000) / 10 : 0,
      avgMs: e.count ? Math.round((e.latencies.reduce((a, b) => a + b, 0) / e.count) * 10) / 10 : 0,
      p95Ms: percentile(sorted, 95),
      maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
    });
  }
  routes.sort((a, b) => b.count - a.count);
  return {
    startedAt: new Date(STARTED_AT).toISOString(),
    uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
    total: {
      count: TOTAL.count,
      errors: TOTAL.errors,
      errorRate: TOTAL.count ? Math.round((TOTAL.errors / TOTAL.count) * 1000) / 10 : 0,
      avgMs: Math.round(totalMs * 10) / 10,
    },
    routes,
    recentErrors: RECENT_ERRORS,
    instanceId: crypto.createHash('sha256').update(String(STARTED_AT)).digest('hex').slice(0, 12),
  };
}

// Tüm /api isteklerini ölçer; yanıt tamamlanınca kaydeder.
function metricsMiddleware(req, res, next) {
  if (!req.originalUrl.startsWith('/api')) return next();
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    recordRoute(req, ms, res.statusCode);
  });
  next();
}

module.exports = { metricsMiddleware, snapshot };