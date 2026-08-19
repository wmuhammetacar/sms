// Yapılandırılmış loglama: LOG_LEVEL ile filtreleme, LOG_FORMAT ile çıktı biçimi.
// JSON formatı ELK/Loki gibi toplayıcılar için; text formatı geliştirme için.
//
// Env:
//   LOG_LEVEL  — debug | info | warn | error | silent (varsayılan: info)
//   LOG_FORMAT — json | text (varsayılan: text)

const LOG_LEVELS = { debug: 0, info: 1, warn: 2, error: 3, silent: 4 };

const LEVEL = LOG_LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LOG_LEVELS.info;
const FORMAT = (process.env.LOG_FORMAT || 'text').toLowerCase();

function write(level, message, meta) {
  if (LOG_LEVELS[level] < LEVEL) return;

  const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;

  if (FORMAT === 'json') {
    const entry = { ts: new Date().toISOString(), level, msg: message };
    if (meta && typeof meta === 'object' && Object.keys(meta).length) {
      Object.assign(entry, meta);
    }
    stream.write(JSON.stringify(entry) + '\n');
  } else {
    const prefix = `[${new Date().toISOString()}] [${level.toUpperCase()}]`;
    const metaStr = meta && typeof meta === 'object' && Object.keys(meta).length
      ? ' ' + JSON.stringify(meta)
      : '';
    stream.write(`${prefix} ${message}${metaStr}\n`);
  }
}

module.exports = {
  debug: (msg, meta) => write('debug', msg, meta),
  info:  (msg, meta) => write('info', msg, meta),
  warn:  (msg, meta) => write('warn', msg, meta),
  error: (msg, meta) => write('error', msg, meta),
};
