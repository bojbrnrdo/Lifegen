// Private, per-browser demo adapter. It never sends demo records to the server.
// The server authorizes the real admin session before each local operation.
let worker = null, userId = null, releaseLock = null, starting = null, sequence = 0;
const pending = new Map();
const OPERATION_TIMEOUT_MS = 5 * 60 * 1000;
function progress(detail) { window.dispatchEvent(new CustomEvent('browser-demo:progress', { detail })); }
function failPending(error) { for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); } pending.clear(); }
function stop(error = new Error('The browser demo was closed.')) {
 worker?.terminate(); worker = null; userId = null; starting = null;
 failPending(error);
 releaseLock?.(); releaseLock = null;
}
window.addEventListener('pagehide', () => stop());
window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });

async function lockBrowserDatabase(id) {
 if (!navigator.locks?.request) throw new Error('This browser cannot safely lock local demo data. Use a current Chrome, Edge, Firefox, or Safari browser.');
 let release, resolveAcquired, rejectAcquired;
 const hold = new Promise(resolve => { release = resolve; });
 const acquired = new Promise((resolve, reject) => { resolveAcquired = resolve; rejectAcquired = reject; });
 navigator.locks.request(`lifegen-browser-demo-v1-${id}`, { ifAvailable: true }, async lock => {
  if (!lock) { rejectAcquired(new Error('This browser demo is already open in another tab. Close that tab and reload to protect its data.')); return; }
  releaseLock = release; resolveAcquired(); await hold;
 }).catch(rejectAcquired);
 await acquired;
}
function send(message) {
 return new Promise((resolve, reject) => {
  const id = ++sequence;
  const timer = setTimeout(() => stop(new Error('The browser demo did not respond. Reload and check available browser storage.')), OPERATION_TIMEOUT_MS);
  pending.set(id, { resolve, reject, timer });
  try { worker.postMessage({ ...message, id }); }
  catch (error) { clearTimeout(timer); pending.delete(id); reject(error); }
 });
}
async function start(id) {
 if (starting) {
  if (userId !== id) throw new Error('The signed-in account changed. Reload the demo before continuing.');
  return starting;
 }
 if (worker) throw new Error('The signed-in account changed. Reload the demo before continuing.');
 userId = id;
 starting = (async () => {
  await lockBrowserDatabase(id);
  worker = new Worker('/admin/demo-runtime/worker.js', { type: 'module' });
  worker.onmessage = event => {
   const { id: replyId, result, error, progress: update } = event.data || {};
   if (update) { progress(update); return; }
   const item = pending.get(replyId); if (!item) return;
   pending.delete(replyId); clearTimeout(item.timer);
   if (error) { const e = new Error(error.message); e.status = error.status; item.reject(e); }
   else item.resolve(result);
  };
  const workerFailed = () => stop(new Error('The local demo database could not start. Check browser storage and reload.'));
  worker.onerror = workerFailed;
  worker.onmessageerror = workerFailed;
  await send({ kind: 'init', userId: id });
 })();
 try { await starting; } catch (e) { stop(); throw e; }
}
export async function browserDemoCall(method, args, authorize) {
 try {
  const verified = await authorize();
  const id = Number(verified?.user_id);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error('An active administrator session is required.');
  await start(id);
  if (userId !== id) throw new Error('The signed-in account changed. Reload the demo before continuing.');
  return await send({ kind: 'call', method, args });
 } finally { progress({ phase: 'idle' }); }
}

// Recovery for an IndexedDB/worker initialization failure. This exact name is
// PGlite's mount name for worker.js's idb://lifegen-browser-demo-v1-${id}; it
// does not clear cookies, other site data, another user, or any server database.
export async function clearBrowserDemoStorage(authorize) {
 const verified = await authorize();
 const id = Number(verified?.user_id);
 if (!Number.isSafeInteger(id) || id < 1) throw new Error('An active administrator session is required.');
 if (worker || starting) throw new Error('The demo is still open. Reload before clearing its storage.');
 await lockBrowserDatabase(id);
 try {
  await new Promise((resolve, reject) => {
   const timer = setTimeout(() => reject(new Error('Demo storage is still in use. Close other tabs and reload.')), 30_000);
   try {
    const request = indexedDB.deleteDatabase(`/pglite/lifegen-browser-demo-v1-${id}`);
    request.onerror = () => { clearTimeout(timer); reject(new Error('Could not clear this browser’s demo storage.')); };
    request.onsuccess = () => { clearTimeout(timer); resolve(); };
   } catch { clearTimeout(timer); reject(new Error('Browser storage is unavailable. Check your browser settings.')); }
  });
 } finally { releaseLock?.(); releaseLock = null; }
}
