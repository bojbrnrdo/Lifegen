import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('the source deployment archive includes the demo builder, not generated WASM assets', async t => {
 for (const command of ['zip', 'unzip']) {
  if (spawnSync(command, ['-v'], { encoding: 'utf8' }).error?.code === 'ENOENT') return t.skip(`${command} is not installed`);
 }
 const root = await mkdtemp(path.join(os.tmpdir(), 'lifegen-demo-package-'));
 try {
  const files = {
   '.env.example': '', '.gitignore': '', '.vercelignore': '', 'DEPLOY-FIRST.md': '', 'README.md': '',
   'package.json': JSON.stringify({ version: 'test' }), 'package-lock.json': '{}', 'vercel.json': '{}',
   'database/001_init.sql': '', 'docs/readme.md': '', 'api/index.js': '', 'src/app.js': '', 'src/admin-assets.js': '',
   'frontend/demo/db.js': '', 'frontend/demo/runtime.js': '', 'frontend/demo/worker.js': '',
   'scripts/build-browser-demo.mjs': '', 'public/admin/js/app.js': '',
   'public/admin/demo-runtime/worker.js': 'generated worker',
   'public/admin/demo-runtime/postgres.wasm': 'generated wasm',
   'public/admin/demo-runtime/postgres.data': 'generated data',
   'public/admin/_assets-2.4.11/js/app.js': 'generated copy',
  };
  for (const [name, contents] of Object.entries(files)) {
   const file = path.join(root, name);
   await mkdir(path.dirname(file), { recursive: true });
   await writeFile(file, contents);
  }
  await copyFile('scripts/package-vercel.mjs', path.join(root, 'scripts/package-vercel.mjs'));
  const archive = path.join(root, 'release.zip');
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/package-vercel.mjs')], {
   cwd: root, env: { ...process.env, LIFEGEN_ZIP_PATH: archive }, encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const listing = spawnSync('unzip', ['-Z1', archive], { encoding: 'utf8' });
  assert.equal(listing.status, 0, listing.stderr);
  const names = listing.stdout.split(/\r?\n/);
  for (const file of ['api/index.js', 'src/admin-assets.js', 'frontend/demo/runtime.js', 'frontend/demo/worker.js', 'scripts/build-browser-demo.mjs', 'public/admin/js/app.js']) assert.ok(names.includes(file), file);
  assert.ok(!names.some(name => name.startsWith('public/admin/demo-runtime/') || name.startsWith('public/admin/_assets-')));
 } finally { await rm(root, { recursive: true, force: true }); }
});
