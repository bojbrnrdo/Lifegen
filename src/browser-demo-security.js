// Defense in depth: a page in the browser demo may never accidentally call an
// live-data endpoint. Public pages still use the ordinary public APIs.
// The browser adapter adds the header, and the same-origin Referer also catches
// ordinary direct fetches, EventSource requests and downloads from the demo page.
// This guard protects against accidental UI crossover, not a malicious admin who
// intentionally removes both signals; normal authorization still applies there.
export function isBrowserDemoRequest(req) {
 if (req.get('x-lifegen-browser-demo') === '1') return true;
 const value = req.get('referer');
 if (!value) return false;
 try {
  const ref = new URL(value);
  const host = (req.app.get('trust proxy') ? req.get('x-forwarded-host') || req.get('host') : req.get('host'))?.split(',')[0].trim();
  return ref.host === host && /^\/admin\/demo\/?$/.test(ref.pathname);
 } catch { return false; }
}
export function guardBrowserDemoRequests(req, res, next) {
 if (!isBrowserDemoRequest(req)) return next();
 const path = req.path;
 if (path === '/browser-demo/session' || path === '/browser-demo/authorize' || path === '/auth/logout') return next();
 return res.status(409).json({ message: 'This live operation is unavailable in demo mode. Exit demo mode before using live data.' });
}
