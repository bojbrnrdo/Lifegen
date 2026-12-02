import { PGlite } from '@electric-sql/pglite';
import { initializeDemo, dispatchDemo } from './runtime.js';

// The database lives in this worker's IndexedDB filesystem. There is no network
// connection to PostgreSQL and no production credentials in this bundle.
let db, ready;
let queue = Promise.resolve();
const parsers = {
 20: value => { const n = Number(value); if (!Number.isSafeInteger(n)) throw new Error('ID outside safe range'); return n; },
 1082: value => value,
 1184: value => new Date(value).toISOString(),
};
self.onmessage = event => {
 // A dedicated worker is addressable only by its creating page. Its standard
 // MessageEvents have an empty origin; reject any nonempty foreign origin as
 // well, without confusing worker messages with window.postMessage events.
 if (event.origin !== '' && event.origin !== self.location.origin) return;
 const { id, kind, userId, method, args } = event.data || {};
 const progress = detail => self.postMessage({ id, progress: detail });
 queue = queue.catch(() => {}).then(async () => {
  try {
   let result;
   if (kind === 'init') {
    if (!Number.isSafeInteger(userId) || userId < 1) throw new Error('A verified administrator is required.');
    if (!ready) {
     db = new PGlite({ dataDir: `idb://lifegen-browser-demo-v1-${userId}`, parsers });
     ready = initializeDemo(db, progress);
    }
    await ready;
    result = { ready: true };
   } else if (kind === 'call') {
    if (!ready) throw new Error('The browser demo has not been initialized.');
    await ready;
    result = await dispatchDemo(method, args, progress);
   } else throw new Error('Unknown browser demo request.');
   self.postMessage({ id, result });
  } catch (error) {
   self.postMessage({ id, error: { message: error?.message || 'The browser demo failed.', status: error?.status || 500 } });
  }
 });
};
