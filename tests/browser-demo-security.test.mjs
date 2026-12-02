import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { guardBrowserDemoRequests } from '../src/browser-demo-security.js';

test('demo-tagged and same-origin demo page requests fail closed without blocking the real public site', async () => {
 const app = express();
 app.set('trust proxy', 1);
 app.use('/api', guardBrowserDemoRequests);
 app.use('/api', (req, res) => res.json({ reached: req.path }));
 const server = app.listen(0, '127.0.0.1');
 await new Promise(resolve => server.once('listening', resolve));
 const base = `http://127.0.0.1:${server.address().port}`;
 try {
  const get = (path, headers = {}) => fetch(base + path, { headers });
  // Normal public and admin operations are unchanged when no demo signals exist.
  assert.equal((await get('/api/public/registrations')).status, 200);
  assert.equal((await get('/api/tracker/people')).status, 200);
  assert.equal((await get('/api/tracker/people', { Referer: `${base}/admin` })).status, 200);
  for (const path of ['/api/tracker/people', '/api/backup', '/api/events/stream', '/api/vip-designs', '/api/public/registrations', '/api/auth/password']) {
   assert.equal((await get(path, { 'X-Lifegen-Browser-Demo': '1' })).status, 409, path);
   assert.equal((await get(path, { Referer: `${base}/admin/demo#/people` })).status, 409, path);
  }
  // Only these authentication operations may reach the server from a demo page.
  for (const path of ['/api/browser-demo/session', '/api/browser-demo/authorize', '/api/auth/logout']) {
   assert.equal((await get(path, { 'X-Lifegen-Browser-Demo': '1', Referer: `${base}/admin/demo` })).status, 200, path);
  }
  assert.equal((await get('/api/backup', { 'X-Forwarded-Host': 'preview.example.test', Referer: 'https://preview.example.test/admin/demo/' })).status, 409);
 } finally { await new Promise(resolve => server.close(resolve)); }
});
