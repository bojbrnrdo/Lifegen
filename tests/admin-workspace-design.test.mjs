import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const shell=readFileSync(new URL('../public/admin/js/app.js',import.meta.url),'utf8');
const dashboard=readFileSync(new URL('../public/admin/js/views/dashboard.js',import.meta.url),'utf8');
const css=readFileSync(new URL('../public/admin/styles.css',import.meta.url),'utf8');
test('Admin shell uses one navigation and no duplicate page titles',()=>{
 assert.doesNotMatch(shell,/id="workspacePageTitle"/);
 assert.doesNotMatch(shell,/workspace-quicklink|peopleMenuToggle/);
 assert.match(shell,/aria-current/);
 assert.match(shell,/navLink\('#\/people', 'people', 'People'/);
 assert.match(shell,/navLink\('#\/lifegroups', 'lifegroups', 'Lifegroups'/);
 assert.match(shell,/class="nav__group">Workspace/);
 assert.match(shell,/nav__group--system/);
 assert.match(shell,/can\('registrations:manage'\)\s*&&\s*!state\.standalone/);
 assert.doesNotMatch(shell,/#\/dev\/(?:git|ide|packaging)/);
});
test('Shared design system covers components, mobile layouts and reduced motion',()=>{
 for(const token of ['--sidebar-w:264px','--topbar-h:76px','--bg:#f6f8f6'])assert.ok(css.includes(token),token);
 for(const part of ['.table tbody tr:hover','.dashboard-welcome','.workspace-context','.nav a.active',':focus-visible','@media(prefers-reduced-motion:reduce)'])assert.ok(css.includes(part),part);
 assert.match(css,/@media\(max-width:640px\)/);
 assert.match(css,/@media\(min-width:1024px\)/);
 assert.match(css,/\.connection-bar\{top:var\(--topbar-h\)\}/);
});
test('Dashboard retains data-driven People and VIP metrics and accessible actions',()=>{
 assert.match(dashboard,/<h1>Dashboard<\/h1>/);
 assert.match(dashboard,/d\.people\.total/);
 assert.match(dashboard,/d\.vip\?\.pending/);
 assert.match(dashboard,/can\('registrations:manage'\)/);
 assert.match(dashboard,/#\/calendar/);
});

test('each routed page renders into an isolated host, guarding async navigation',()=>{
 assert.match(shell,/const routeHost = document\.createElement\('div'\);/);
 assert.match(shell,/main\.replaceChildren\(routeHost\)/);
 assert.match(shell,/r\.view\(\{ main: routeHost, query, params: m \}/);
 assert.match(shell,/main\.__liveReload = routeHost\.__liveReload \|\| null/);
 assert.match(css,/\.route-host\{width:100%;min-width:0\}/);
});

test('retired Developer environment and Dev tools are not Admin routes',()=>{
 assert.doesNotMatch(shell,/renderDeveloper|path: \/\^\\\/developer/);
 assert.doesNotMatch(shell,/#\/dev\/(?:ide|git|packaging)/);
});

test('Vercel redirects retired LifeIDE and Dev JS asset paths before the public filesystem',()=>{
 const config=JSON.parse(readFileSync(new URL('../vercel.json',import.meta.url),'utf8'));
 const filesystem=config.routes.findIndex(route=>route.handle==='filesystem');
 assert.ok(filesystem>0);
 for(const url of ['/lifeide','/lifeide/','/lifeide/editor/app.js','/admin/js/views/devWorkspace.js','/admin/js/views/developer.js']) {
  const route=config.routes.slice(0,filesystem).find(r=>r.src&&!r.continue&&new RegExp(`^(?:${r.src})$`).test(url));
  assert.equal(route?.status,307,url);
  assert.equal(route.headers.Location,'/admin',url);
 }
});

test('People and LifeGroups remain separate functional Admin modules',()=>{
 const groups=readFileSync(new URL('../public/admin/js/views/lifegroups.js',import.meta.url),'utf8');
 const people=readFileSync(new URL('../public/admin/js/views/people.js',import.meta.url),'utf8');
 assert.match(shell,/path: \/\^\\\/people\$\/, view: renderPeople, nav: 'people', perm: 'people:view'/);
 assert.doesNotMatch(shell,/location\.replace\('#\/lifegroups\?tab=people'\)/);
 assert.match(shell,/path: \/\^\\\/lifegroups\$\/, view: renderLifegroups, nav: 'lifegroups'/);
 assert.match(people,/id="peopleResultCount"/);
 assert.match(people,/id="peopleSort"/);
 assert.match(people,/id="exportPeople"/);
 assert.match(groups,/id="lifegroupsDirectory"/);
 assert.match(groups,/id="lgPanel-needs"/);
 assert.match(groups,/id="lgPanel-find"/);
 assert.match(groups,/#\/people/);
});
