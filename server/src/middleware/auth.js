const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const dotenv = require('dotenv');
const path = require('path');
const { prepareGet, prepareExecute } = require('../models/db');
const { getJwtSecret } = require('../utils/jwtSecret');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const JWT_SECRET = getJwtSecret();

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Yetkilendirme gerekli' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    // Her istekte kullanıcının güncel durumunu DB'den al: pasifleştirilmiş veya
    // silinmiş kullanıcılar (ve rolü düşürülenler) token bitmeden yetkisini yitirir.
    const user = prepareGet('SELECT id, username, role, is_active, token_version FROM users WHERE id = ?', [decoded.id]);
    if (!user || !user.is_active) {
      return res.status(401).json({ error: 'Hesap pasif veya geçersiz' });
    }
    // token_version eşleşmezse (şifre değişti / pasifleştirildi) eski token geçersizdir
    if (decoded.tv !== user.token_version) {
      return res.status(401).json({ error: 'Oturum geçersiz, lütfen yeniden giriş yapın' });
    }
    req.user = user;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Geçersiz token' });
  }
}

// API anahtarı: dış sistemler (bahis sitesi) JWT yerine oluşturduğu anahtarla istek yapar.
// Anahtar biçimi: "<prefix>_<48 hex>" — DB'de yalnız sha256 özeti saklanır; anahtarın kendisi
// bir kez gösterilir. Aktif/seçili kullanıcı bulunamazsa JWT yoluna düşülmez, 401 döner.
function sha256(v) {
  return crypto.createHash('sha256').update(String(v)).digest('hex');
}

const HMAC_WINDOW_SEC = 300; // imzada izin verilen saat sapması (replay/paylaşılan-saati korur)

// IP'yi "X-Forwarded-For" ilk girişi ya da doğrudan bağlantı adresiyle normalize eder.
function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || '';
}

// Verilen allowlist içindeki (virgülle ayrılmış IP veya CIDR) girişlerden biri ip'yle eşleşir mi?
// Boş allowlist her IP'ye izin verir. Geçersiz CIDR tümüyle eşleşmez (sıkı davran).
function ipAllowed(ip, allowlist) {
  if (!allowlist) return true;
  const entries = String(allowlist).split(',').map((s) => s.trim()).filter(Boolean);
  if (entries.length === 0) return true;
  if (!ip) return false;
  const clean = ip.replace(/^::ffff:/, '');
  for (const entry of entries) {
    if (entry === clean) return true;
    if (entry.includes('/')) {
      const [net, bitsRaw] = entry.split('/');
      const bits = parseInt(bitsRaw, 10);
      if (isIPv4(clean) !== false && isIPv4(net) !== false) {
        if (cidr4(clean, net, bits)) return true;
      } else if (isIPv6(clean) && isIPv6(net)) {
        if (cidr6(clean, net, bits)) return true;
      }
    }
  }
  return false;
}

function isIPv4(addr) {
  if (addr.includes(':')) return false;
  const parts = addr.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function isIPv6(addr) {
  return addr.includes(':') && typeof parseIpv6(addr) === 'bigint';
}

function v4ToInt(addr) {
  return addr.split('.').reduce((acc, p) => (acc * 256 + Number(p)) >>> 0, 0);
}

function cidr4(ip, net, bits) {
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const addr = v4ToInt(ip);
  const network = v4ToInt(net);
  const mask = bits === 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
  return (addr & mask) === (network & mask);
}

function cidr6(ip, net, bits) {
  if (!Number.isInteger(bits) || bits < 0 || bits > 128) return false;
  const a = parseIpv6(ip);
  const n = parseIpv6(net);
  if (a === null || n === null) return false;
  const mask = bits === 128 ? BigInt('0xffffffffffffffffffffffffffffffff') : ((BigInt(1) << BigInt(128 - bits)) - BigInt(1));
  return (a & mask) === (n & mask);
}

// ::/::ffff: v4-mapped adreslerle birlikte nokta ayırıcılı IPv6'yı BigInt yapar.
function parseIpv6(str) {
  let s = str.trim();
  const v4m = s.match(/(.*):(\d+\.\d+\.\d+\.\d+)$/);
  if (v4m) {
    const v4 = v4m[2].split('.').map((n) => parseInt(n, 10));
    if (v4.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
    const hi = BigInt((v4[0] << 8) | v4[1]);
    const lo = BigInt((v4[2] << 8) | v4[3]);
    s = `${v4m[1]}:${hi.toString(16)}:${lo.toString(16)}`;
  }
  if (s.startsWith('::ffff:')) {
    // v4-mapped: ön ek bitlerini kaldır, ikili BigInt sadece alt 32 bit
    const v4 = s.replace(/^::ffff:/, '.');
    const parts = v4.split('.');
    if (parts.length === 4) {
      const n = parts.map((p) => parseInt(p, 10));
      if (n.some((x) => Number.isNaN(x) || x < 0 || x > 255)) return null;
      return (BigInt(n[0]) << 24n) | (BigInt(n[1]) << 16n) | (BigInt(n[2]) << 8n) | BigInt(n[3]);
    }
  }
  const double = s.indexOf('::');
  if (double !== -1) {
    const left = double === 0 ? [] : s.slice(0, double).split(':').filter(Boolean);
    const right = double === s.length - 2 ? [] : s.slice(double + 2).split(':').filter(Boolean);
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    const groups = left.concat(Array(missing).fill('0'), right);
    return groupsToBigInt(groups);
  }
  const groups = s.split(':');
  if (groups.length !== 8) return null;
  return groupsToBigInt(groups);
}

function groupsToBigInt(groups) {
  let val = 0n;
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    val = (val << 16n) | BigInt(parseInt(g, 16));
  }
  return val;
}

// Anahtar seçiliyse ve HMAC etkinse X-Timestamp + X-Signature doğrular.
// İmza = HMAC-SHA256(hmac_secret, `${timestamp}\n${method}\n${path}\n${rawBody}`) hex.
// Saat sapması HMAC_WINDOW_SEC içinde olmalı; imza hatalı/talep olmazsa 403 mantıklıdır.
function verifyHmac(req, row) {
  if (!row.hmac_secret) return true; // HMAC zorunlu değil
  const ts = req.headers['x-timestamp'];
  const sig = req.headers['x-signature'];
  if (!ts || !sig) return false;

  const t = parseInt(ts, 10);
  if (!Number.isFinite(t)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - t) > HMAC_WINDOW_SEC) return false;

  const payload = `${t}\n${req.method}\n${req.originalUrl || req.path}\n${req.rawBody || ''}`;
  const expected = crypto.createHmac('sha256', String(row.hmac_secret)).update(payload).digest('hex');
  // sabit süreli karşılaştırma (timing side-channel'a karşı)
  const a = Buffer.from(String(sig));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// API anahtarını dener; anahtar geçerli ise req.user'ı doldurur ve 1 döner.
// Anahtar BULUNDU ama güvenlik denetiminden geçemezse 2 döner (çağıran 401 vermeli —
// bozuk anahtarın JWT akışına sessizce düşmemesi gerekir). Hiç anahtar bulunamazsa 0.
function tryApiKey(req) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return 0;
  const token = header.slice(7).trim();
  if (!token.includes('_')) return 0; // JWT biçimine kaydır

  // Anahtar biçimi "<prefix>_<değer>"; DB'de saklanan prefix son alt çizgiye kadarki
  // kısımdır (örn. sk_a1b2c3). Ekleme sırasında aynı kural kullanılmıştır.
  const prefix = token.slice(0, token.lastIndexOf('_'));

  const row = prepareGet('SELECT * FROM api_keys WHERE prefix = ? AND is_active = 1', [prefix]);
  if (!row) return 0;

  // Asıl anahtar özeti uyuşmuyor — anahtar değeri yanlış ama prefix doğru: 401.
  if (!row.key_hash || sha256(token) !== row.key_hash) return 2;

  // Süre dolmuşsa geçersiz say (expires_at geçmiş <= şimdi).
  if (row.expires_at) {
    const exp = new Date(String(row.expires_at)).getTime();
    if (!Number.isNaN(exp) && exp <= Date.now()) return 2;
  }

  // IP allowlist: set edildiyse istek IP'si listede olmalı.
  if (!ipAllowed(clientIp(req), row.allowed_ips)) return 2;

  // HMAC (opsiyonel): etkinse istek imzalı ve taze olmalı.
  if (!verifyHmac(req, row)) return 2;

  const user = prepareGet('SELECT id, username, role, is_active, token_version FROM users WHERE id = ?', [row.user_id]);
  if (!user || !user.is_active) return 2;

  req.user = user;
  req.authMethod = 'api_key';
  req.apiKeyId = row.id;
  req.apiKeyScopes = String(row.scopes || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  req.apiKeyCap = row.daily_credit_cap || 0;
  try { prepareExecute('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [row.id]); } catch (e) { /* best-effort */ }
  return 1;
}

// API anahtarı yetki kontrolü: istek API anahtarıyla geldiyse anahtarın listede
// verilen scope'a sahip olması gerekir. Panel kullanıcısı (JWT) bu denetime tabi değildir
// (anahtar sahibi/panel yöneticisi tüm işlemleri yapabilir).
function requireScope(scope) {
  return (req, res, next) => {
    if (req.authMethod !== 'api_key') return next();
    if (req.apiKeyScopes && req.apiKeyScopes.includes(scope)) return next();
    return res.status(403).json({ error: `Bu API anahtarının '${scope}' yetkisi yok` });
  };
}

// API anahtarı ya da JWT — iki akıştan hangisi geçerliyse onu kabul eder (sunucu tarafı entegrasyon).
function authAny(req, res, next) {
  const k = tryApiKey(req);
  if (k === 1) return next();
  if (k === 2) {
    // Anahtar bulundu ama (özet/IP/süre/HMAC) denetimini geçemedi. JWT'ye düşmek yerine
    // sıkı 401 ver; bozuk/süresi dolmuş anahtarın gizlice JWT akışına karışmasın.
    return res.status(401).json({ error: 'API anahtarı geçersiz, süresi dolmuş veya yetkisiz kaynaktan' });
  }
  return authMiddleware(req, res, next);
}

function adminMiddleware(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Bu işlem için admin yetkisi gerekli' });
  }
  next();
}

module.exports = { authMiddleware, adminMiddleware, authAny, sha256, requireScope };