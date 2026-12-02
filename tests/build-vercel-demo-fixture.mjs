// Build a disposable Vercel output locally. Never link to a real project, load
// a repository .env, deploy, or pass database credentials to the build.
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const root = process.cwd();
const fixture = path.join(root, '.cache', 'vercel-demo-fixture');
await rm(fixture, { recursive: true, force: true });
await mkdir(fixture, { recursive: true });
for (const entry of ['.gitignore', '.vercelignore', 'package.json', 'package-lock.json', 'vercel.json', 'api', 'src', 'scripts', 'database', 'frontend', 'public']) {
 await cp(path.join(root, entry), path.join(fixture, entry), {
  recursive: true,
  filter: source => !/[/\\]public[/\\]admin[/\\](?:demo-runtime|_assets-[^/\\]+)(?:[/\\]|$)/.test(source),
 });
}
await mkdir(path.join(fixture, '.vercel'), { recursive: true });
await writeFile(path.join(fixture, '.vercel', 'project.json'), JSON.stringify({
 projectId: 'prj_local_build_only', orgId: 'team_local_build_only', projectName: 'lifegen-local-build-only',
 settings: { createdAt: 0, framework: 'express', devCommand: null, installCommand: 'npm ci', buildCommand: 'npm run build', outputDirectory: null, rootDirectory: null, directoryListing: false, nodeVersion: '22.x' },
}));
await writeFile(path.join(fixture, '.vercel', '.env.production.local'), '');
await writeFile(path.join(fixture, '.vercel', '.env.preview.local'), '');
const result = spawnSync('npx', ['--yes', 'vercel@68.2.0', 'build', '--cwd', fixture, '--prod', '--yes'], {
 cwd: root, stdio: 'inherit', timeout: 600_000,
 env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR || '/tmp', CI: '1', VERCEL_TELEMETRY_DISABLED: '1' },
});
if (result.error) throw result.error;
if (result.status !== 0) throw new Error(`Local Vercel build failed (${result.status ?? result.signal}). No deployment was attempted.`);
console.log('Local build only:', path.join(fixture, '.vercel', 'output'));
