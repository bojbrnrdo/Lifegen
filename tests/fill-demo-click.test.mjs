import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('../public/admin/js/views/lifegroups.js', import.meta.url), 'utf8');
const start = source.indexOf(" main.querySelector('#fillDemoNetworkMembers')?.addEventListener");
const binding = source.slice(start, source.indexOf('\n const openTab=', start));

function harness({ result={created:24,cells:4,structure_created:true}, error, confirm=Promise.resolve(true) }={}) {
 let handler, calls=0, renders=0;
 const status={textContent:''};
 const button={disabled:false,classList:{add(){},remove(){}},addEventListener(_event,fn){handler=fn;}};
 const main={querySelector:selector=>selector==='#fillDemoNetworkMembers'?button:status};
 const toasts=[];
 new Function('main','query','confirmDialog','withLoading','api','toast','renderLifegroups',binding)(
  main,{},()=>confirm,
  async(btn,fn)=>{assert.equal(btn,button);btn.disabled=true;try{return await fn();}finally{btn.disabled=false;}},
  {fillDemoNetworkMembers:async()=>{calls++;if(error)throw error;return result;}},
  (message,type)=>toasts.push({message,type}),async()=>{renders++;status.textContent='';},
 );
 return {status,button,toasts,click:()=>handler({currentTarget:button}),calls:()=>calls,renders:()=>renders};
}

test('fill captures the button and remains busy through asynchronous confirmation and refresh', async()=>{
 let confirm;
 const h=harness({confirm:new Promise(resolve=>{confirm=resolve;})});
 const work=h.click();
 assert.equal(h.button.disabled,true);
 assert.equal(h.calls(),0);
 confirm(true);await work;
 assert.equal(h.calls(),1);
 assert.equal(h.renders(),1);
 assert.equal(h.button.disabled,false);
 assert.match(h.status.textContent,/Built or topped up the Bishop\/Pastora hierarchy/);
 assert.match(h.status.textContent,/Added 24/);
});

test('cancel does not call the API',async()=>{
 const h=harness({confirm:Promise.resolve(false)});await h.click();
 assert.equal(h.calls(),0);assert.equal(h.button.disabled,false);
});

test('empty/full states and server errors remain visible instead of a silent no-op',async()=>{
 for(const [result,pattern] of [
  [{created:0,reason:'no_eligible_cells'},/No eligible active Cells/],
  [{created:0,reason:'already_full'},/already have six/],
 ]) {const h=harness({result});await h.click();assert.match(h.status.textContent,pattern);}
 const h=harness({error:new Error('Database unavailable')});await h.click();
 assert.equal(h.status.textContent,'Database unavailable');assert.equal(h.toasts[0].type,'error');assert.equal(h.button.disabled,false);
});
