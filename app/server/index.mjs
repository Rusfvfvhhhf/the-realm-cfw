import { readEnvConfig } from './config.mjs';
import { createApp } from './app.mjs';

const config = readEnvConfig();

let app;
try {
  app = await createApp(config);
} catch (error) {
  console.error('[realm] فشل تشغيل الخادم:', error && error.message ? error.message : error);
  process.exit(1);
}

const address = await app.listen(config.port, config.host);
const host = !address || typeof address === 'string' ? config.host : address.address;
const port = address && typeof address === 'object' ? address.port : config.port;
const displayHost = host === '::' || host === '0.0.0.0' ? '127.0.0.1' : host;

console.log('');
console.log('  The Realm Cfw — لوحة التحكم الإدارية');
console.log('  ─────────────────────────────────');
console.log('  الموقع:        http://' + displayHost + ':' + port + (config.basePath || '') + '/');
console.log('  لوحة التحكم:   http://' + displayHost + ':' + port + (config.basePath || '') + '/admin');
console.log('  البيانات:      ' + config.dataDir);
if (app.passwordState && app.passwordState.isDefault) {
  console.log('  ⚠  كلمة المرور ما تزال الافتراضية. غيّرها من تبويب «عام».');
}
console.log('');

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[realm] إيقاف الخادم (' + signal + ')…');
  try {
    await app.close();
  } finally {
    process.exit(0);
  }
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
