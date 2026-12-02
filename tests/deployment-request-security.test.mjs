import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { safeKey, safeArchiveHash, safeScope, safePublishBody, DEPLOY_SETTINGS, inspectArchive } from '../src/deployment.js';

test('deployment IDs reject objects, arrays, empty strings and path separators',()=>{
 for(const value of [null,undefined,{},[],['team_1'],42,'','../../api','team/id'])
  assert.throws(()=>safeKey(value,'project ID'));
 assert.equal(safeKey('prj_ABC-123','project ID'),'prj_ABC-123');
});
test('deployment scope accepts personal account but rejects tampered types',()=>{
 assert.equal(safeScope(''),'');
 assert.equal(safeScope('team_123'),'team_123');
 for(const value of [null,{},[],['team_123'],2])assert.throws(()=>safeScope(value));
});
test('archive hash must be exactly a hexadecimal SHA-256 string',()=>{
 const hash='a'.repeat(64);
 assert.equal(safeArchiveHash(hash),hash);
 for(const value of [null,{},42,'A'.repeat(64),'a'.repeat(63),'x'.repeat(64)])
  assert.throws(()=>safeArchiveHash(value));
});
test('publish body rejects tampered parameter types and requires literal confirmation',()=>{
 const base={project_id:'prj_abc',archive_hash:'f'.repeat(64),confirm:true};
 assert.deepEqual(safePublishBody(base),base);
 assert.equal(safePublishBody({...base,confirm:'true'}).confirm,false);
 for(const payload of [undefined,null,[],{...base,project_id:{}},{...base,archive_hash:['f'.repeat(64)]}])
  assert.throws(()=>safePublishBody(payload));
});

test('the publishing helper removes migration-bearing build commands from trusted archives',()=>{
 const files={
  'package.json':JSON.stringify({name:'lifegen-neon',version:'test',dependencies:{express:'1'},scripts:{build:'node scripts/check.mjs'}}),
  'package-lock.json':'{}','vercel.json':JSON.stringify({buildCommand:'npm run build && npm run db:migrate'}),
  'api/index.js':'','src/app.js':'','src/admin-assets.js':'',
  'frontend/demo/runtime.js':'','frontend/demo/worker.js':'','scripts/build-browser-demo.mjs':'',
  'public/lifegen/index.html':'','public/admin/index.html':'',
  'database/001_init.sql':'','scripts/migrate.mjs':''
 };
 const zipped=Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name,text])=>[name,strToU8(text)]))));
 const inspected=inspectArchive(zipped);
 const normalized=JSON.parse(Buffer.from(inspected.files.find(file=>file.file==='vercel.json').data,'base64').toString());
 assert.equal(DEPLOY_SETTINGS.buildCommand,'npm run build');
 assert.equal(normalized.buildCommand,'npm run build');
 assert.equal(normalized.outputDirectory,'public');
 assert.equal(normalized.framework,null);
 assert.doesNotMatch(DEPLOY_SETTINGS.buildCommand,/migrat|db:|supabase/i);
});
