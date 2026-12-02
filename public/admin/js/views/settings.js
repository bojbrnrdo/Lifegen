import { api, downloadBlob } from '../api.js';
import { state, can } from '../app.js';
import { html, icon, toast, confirmDialog, withLoading, formData, fmtNum, openModal, closeModal, ROLE_LABELS } from '../ui.js';
export async function renderSettings({main}){
 if(state.browserDemo)return renderBrowserDemoSettings({main});
 const admin=can('settings:manage');let sys=null;try{if(admin)sys=await api.system();}catch(err){toast('Database details could not load. Other settings remain available.','error');}
 let demo=null;if(admin&&state.preview)try{demo=await api.demoStatus();}catch{}
 main.innerHTML=html`<div class="page-header"><div><h1>Settings</h1><p class="sub">Church details, staff accounts and backups.</p></div></div>
 <div class="alert alert--info mb-2">${icon('info')}<span><b>${state.preview?'Local PostgreSQL demonstration':'Supabase PostgreSQL (server-side)'}.</b> The public website, Admin portal, VIP registrations and Lifegroup Tracker use the same database. Member records are no longer stored only in this browser. Database passwords never appear in the website code.</span></div>
 <div class="grid grid--2"><div class="stack">
 ${admin?html`<div class="card"><div class="card__header"><h2>Church & service</h2></div><form id="churchForm" class="card__body"><div class="form-grid">${[['church_name','Church name'],['service_name','Service name'],['church_address','Church address'],['church_contact','Church contact'],['privacy_contact','Privacy contact']].map(([k,label])=>html`<div class="field"><label for="${k}">${label}</label><input id="${k}" name="${k}" value="${state.settings[k]||''}" ${k==='church_name'||k==='service_name'?'required':''}/></div>`)}</div><button class="btn btn--primary mt-2" type="submit">Save details</button></form></div>
 <div class="card"><div class="card__header"><h2>Monthly attendance prize</h2></div><form class="card__body" id="prizeForm"><p class="small muted mb-2">Uses distinct verified attendance in the current Asia/Manila month.</p><div class="field"><label for="prizeDescription">Prize description</label><input id="prizeDescription" name="prize" maxlength="1000" required/></div><p id="prizeMonth" class="small muted mt-1"></p><button class="btn btn--primary mt-2" type="submit">Save prize</button></form></div>`:''}
 <div class="card"><div class="card__header"><h2>Your account</h2></div><div class="card__body"><p class="small muted mb-2">Signed in as <b>${state.user.username}</b>. Password changes sign out other sessions.</p><form class="stack" id="passwordForm"><div class="field"><label for="currentPassword">Current password</label><input id="currentPassword" name="current" type="password" autocomplete="current-password" required/></div><div class="field"><label for="newPassword">New password</label><input id="newPassword" name="next" type="password" minlength="12" autocomplete="new-password" required/><span class="help">At least 12 characters.</span></div><div class="field"><label for="confirmPassword">Confirm new password</label><input id="confirmPassword" name="confirm" type="password" autocomplete="new-password" required/></div><button class="btn btn--primary" type="submit">Change password</button></form></div></div>
 ${admin?html`<div class="card"><div class="card__header"><h2>Staff accounts</h2><button class="btn btn--sm" id="addUser">${icon('plus')} Add account</button></div><div class="card__body" id="usersList">Loading…</div></div>`:''}
 </div><div class="stack">
 ${admin?html`<div class="card"><div class="card__header"><h2>Backup & connection</h2></div><div class="card__body"><dl class="dl"><div><dt>Database</dt><dd>${sys?.db_file||'Unavailable'}</dd></div><div><dt>People</dt><dd>${sys?.counts?fmtNum(sys.counts.people):'—'}</dd></div><div><dt>VIP registrations</dt><dd>${sys?.counts?fmtNum(sys.counts.vip_registrations):'—'}</dd></div><div><dt>VIP check-ins</dt><dd>${sys?.counts?fmtNum(sys.counts.vip_attendances):'—'}</dd></div></dl><button class="btn btn--primary mt-2" id="backupBtn">${icon('download')} Download database backup</button><p class="small muted mt-2">Backups contain private records. Keep them encrypted and access-restricted. Passwords and active sign-in sessions are not exported.</p><a class="btn mt-2" href="#/qr-poster">Registration QR poster</a></div></div>
 <div class="card"><div class="card__header"><h2>Browser demo mode</h2></div><div class="card__body"><p class="small muted mb-2">Explore fictional records without changing the ministry database. This browser keeps its own demo; it is not shared across devices and clearing site data removes it. The public website remains live.</p><a class="btn btn--primary" id="enterBrowserDemo" href="/admin/demo#/lifegroups">Enter demo mode</a></div></div>
 ${state.preview?html` <div class="card"><div class="card__header"><h2>Demo data</h2></div><div class="card__body"><p class="small muted mb-2">24 fictional people with VIP registrations and verified Sunday check-ins. Only available in an isolated local database; never mixed with real records.</p><p class="small mb-2">${demo ? (demo.loaded ? `${fmtNum(demo.people)} demo people loaded.` : 'No demo data loaded.') : 'Demo status could not load. Reload Settings to retry.'}</p>${demo?.reason?html`<p class="small muted mb-2">${demo.reason}</p>`:''}<button class="btn btn--primary" id="loadDemo" ${demo?.can_load?'':'disabled'}>Load demo data</button> <button class="btn" id="removeDemo" ${demo?.enabled&&demo?.loaded?'':'disabled'}>Remove demo data</button></div></div>`:''}
 <div class="card"><div class="card__header"><h2>Community board</h2></div><div class="card__body"><p class="small muted mb-2">Prayer requests, testimonies and praise on the public wall — edit messages, hide posts, or delete them permanently.</p><a class="btn btn--primary" href="#/community">${icon('inbox')} Open community board</a></div></div>`:html`<div class="card"><div class="card__header"><h2>Your access</h2></div><div class="card__body"><p>You are using a <b>${state.user.role_id}</b> account. Backups and account management are restricted to administrators.</p><a href="#/privacy" class="btn mt-2">Privacy notice</a></div></div>`}
 </div></div>`;
 main.querySelector('#passwordForm').onsubmit=e=>{e.preventDefault();withLoading(e.submitter,async()=>{const b=formData(e.target);if(b.next!==b.confirm)return toast('Passwords do not match.','error');try{await api.changePassword(b.current,b.next);e.target.reset();toast('Password changed.');}catch(err){toast(err.message,'error');}});};
 if(!admin)return;
 main.querySelector('#churchForm').onsubmit=e=>{e.preventDefault();withLoading(e.submitter,async()=>{try{state.settings={...state.settings,...await api.saveSettings(formData(e.target))};toast('Church details saved.');}catch(err){toast(err.message,'error');}});};
 try{const prize=await api.getPrize();main.querySelector('#prizeDescription').value=prize?.value||'';main.querySelector('#prizeMonth').textContent='Current month: '+(prize?.month||'Unavailable');}catch(err){main.querySelector('#prizeMonth').textContent='Prize details could not load. Please try again.';toast('Could not load monthly prize.','error');}
 main.querySelector('#prizeForm').onsubmit=e=>{e.preventDefault();withLoading(e.submitter,async()=>{try{await api.setPrize(formData(e.target).prize);toast('Prize saved for this month.');}catch(err){toast(err.message,'error');}});};
 for(const [selector,method,title,message] of [
  ['#loadDemo','demoLoad','Load fictional demo data?','This adds fictional people and VIP check-ins to this isolated database.'],
  ['#removeDemo','demoRemove','Remove demo data?','This permanently removes only demo people and their linked records. Real people are not removed.']
 ]) main.querySelector(selector)?.addEventListener('click',e=>withLoading(e.currentTarget,async()=>{
  if(!await confirmDialog({title,message,confirmText:method==='demoLoad'?'Load demo data':'Remove demo data'}))return;
  try{const result=await api[method]();state.demoLoaded=result.loaded;toast(result.message);await renderSettings({main});}catch(err){toast(err.message,'error');}
 }));
 main.querySelector('#backupBtn').onclick=e=>withLoading(e.currentTarget,async()=>{try{await api.backup();toast('Backup downloaded. Keep it private.');}catch(err){toast(err.message,'error');}});
 async function loadUsers(){let users;try{users=await api.users();}catch(err){main.querySelector('#usersList').textContent='Staff accounts could not load. Return to Settings to retry.';toast('Could not load staff accounts.','error');return;}main.querySelector('#usersList').innerHTML=html`<div class="stack">${users.map(u=>html`<div class="row row--between"><div><b>${u.display_name}</b><div class="small muted">${u.username} · ${ROLE_LABELS[u.role_id]||u.role_id}${u.is_active?'':' · Disabled'}</div></div><button class="btn btn--sm" data-user="${u.id}">Edit</button></div>`)}</div>`;main.querySelectorAll('[data-user]').forEach(b=>b.onclick=()=>editUser(users.find(u=>u.id===Number(b.dataset.user)),loadUsers));}
 main.querySelector('#addUser').onclick=()=>editUser(null,loadUsers);await loadUsers();
}
function editUser(user,reload){const modal=openModal({title:user?'Edit staff account':'New staff account',body:html`<form id="userForm" class="stack"><div class="field"><label for="userName">Name</label><input id="userName" name="display_name" value="${user?.display_name||''}" required/></div><div class="field"><label for="userLogin">Username / email</label><input id="userLogin" name="username" value="${user?.username||''}" required/></div><div class="field"><label for="userRole">Role</label><select id="userRole" name="role_id">${[['admin','Admin'],['staff','Staff'],['viewer','Viewer'],['youth_welfare_admin','Youth Welfare Admin (portal-only)'],['youth_welfare_staff','Youth Welfare Staff (portal-only)'],['youth_welfare_viewer','Youth Welfare Viewer (portal-only)']].map(([id,label])=>html`<option value="${id}" ${user?.role_id===id?'selected':''}>${label}</option>`)}</select><span class="help" id="roleHelp" hidden></span></div><div class="field"><label for="userPassword">${user?'New password (leave blank to keep current)':'Password'}</label><input id="userPassword" name="password" type="password" minlength="12" autocomplete="new-password" ${user?'':'required'}/></div>${user?html`<label class="toggle"><input id="userActive" type="checkbox" ${user.is_active?'checked':''}/>Account enabled</label>`:''}<button type="submit" class="btn btn--primary">Save account</button></form>`.value});const roleSelect=modal.querySelector('#userRole'),roleHelp=modal.querySelector('#roleHelp');const updateRoleHelp=()=>{const role=roleSelect.value;const youth=role==='youth_welfare_admin'||role==='youth_welfare_staff'||role==='youth_welfare_viewer';roleHelp.hidden=!youth;roleHelp.textContent=role==='youth_welfare_admin'?'Full access inside the separate Youth Welfare portal only. No main Admin, VIP or unrelated staff permissions.':role==='youth_welfare_staff'?'Limited Youth Welfare profile and education/LCSOL record management. No access to individual school-exit reasons, Youth Welfare access controls, or unrelated LIFEGEN functions.':role==='youth_welfare_viewer'?'Read-only access to the Youth Welfare dashboard and reports. No main Admin, VIP or unrelated access.':'';};roleSelect.addEventListener('change',updateRoleHelp);updateRoleHelp();modal.querySelector('#userForm').onsubmit=e=>{e.preventDefault();withLoading(e.submitter,async()=>{try{const data=formData(e.target);if(user)data.is_active=modal.querySelector('#userActive').checked;await (user?api.updateUser(user.id,data):api.createUser(data));closeModal();toast('Staff account saved.');reload();}catch(err){toast(err.message,'error');}});};}


async function renderBrowserDemoSettings({main}) {
 main.innerHTML=html`<div class="page-header"><div><h1>Demo settings</h1><p class="sub">Fictional data stored only in this browser.</p></div></div>
 <div class="alert alert--warn mb-2"><span><strong>DEMO MODE — fictional data.</strong> This is a separate browser database. It is not shared with other devices; clearing browser site data removes it. Do not enter real people. An internet connection is needed to verify your administrator session. Dashboard, People and Lifegroups are available; other admin screens require exiting demo mode. The public website remains live: do not submit fictional registrations there.</span></div>
 <div class="card"><div class="card__header"><h2>Load, fill or reset</h2></div><div class="card__body">
 <p class="small muted mb-2">Fill the Bishop and Pastora hierarchy: 24 Network Leaders, 144 Cell Leaders and 864 members. Repeating a fill preserves existing assignments and tops up missing data. Totals include the pastors’ Networks and leadership Cells.</p>
 <p id="browserDemoCounts" class="small mb-2" role="status" aria-live="polite">Opening this browser's demo database…</p>
 <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn btn--primary" id="loadDemo" disabled>Load / Fill demo data</button><button class="btn" id="removeDemo" disabled>Reset / Remove demo data</button><button class="btn" id="exportDemo" disabled>Export demo JSON</button><button class="btn" id="retryDemo" hidden>Retry opening demo</button><button class="btn" id="clearDemoStorage" hidden>Clear broken demo storage</button></div>
 <div id="browserDemoResult" class="small mt-2" role="status" aria-live="polite"></div></div></div>
 <div class="card mt-2"><div class="card__header"><h2>Leave demo</h2></div><div class="card__body"><p class="small muted mb-2">Returning to the real Admin portal does not remove this browser's fictional data.</p><a class="btn" href="/admin#/settings">Exit demo mode</a></div></div>`;
 const counts=main.querySelector('#browserDemoCounts'), resultEl=main.querySelector('#browserDemoResult');
 const load=main.querySelector('#loadDemo'), remove=main.querySelector('#removeDemo'), exportButton=main.querySelector('#exportDemo'), clearStorage=main.querySelector('#clearDemoStorage');
 let busy=false;
 const updateButtons=()=>{for(const button of [load,remove,exportButton])button.disabled=busy;};
 const showStatus=status=>{counts.textContent=`${fmtNum(status.people)} fictional people · ${fmtNum(status.networks)} Networks · ${fmtNum(status.cells)} Cells in this browser.`;updateButtons();};
 // Serialize controls. Reset remains available even when there are no people:
 // settings or other dependent demo data may still need to be cleared.
 const perform=async(button,action)=>{
  if(busy)return;busy=true;button.classList.add('is-loading');updateButtons();
  try{return await action();}finally{busy=false;button.classList.remove('is-loading');updateButtons();}
 };
 try { showStatus(await api.demoStatus()); }
 catch(e) {
  counts.textContent=e.message || 'Could not open browser demo storage. Reload to try again.';
  const retry=main.querySelector('#retryDemo');retry.hidden=false;retry.onclick=()=>location.reload();
  clearStorage.hidden=false;
  clearStorage.onclick=event=>withLoading(event.currentTarget,async()=>{
   if(!await confirmDialog({title:'Clear this browser demo storage?',message:'Delete the entire fictional demo database for this administrator on this browser, then reopen it. The real database and other site data are not changed.',confirmText:'Clear demo storage',danger:true}))return;
   try{await api.clearBrowserDemoStorage();location.reload();}
   catch(err){counts.textContent=err.message||'Could not clear browser demo storage.';toast(counts.textContent,'error');}
  });
  return;
 }
 load.onclick=e=>perform(e.currentTarget,async()=>{
  if(!await confirmDialog({title:'Load or fill fictional demo data?',message:'Build or top up the complete hierarchy in this browser only. Existing assignments will not be moved.',confirmText:'Load / Fill'}))return;
  resultEl.textContent='Building fictional hierarchy…';
  try {
   const result=await api.demoLoad();
   resultEl.innerHTML=html`<span>${result.message}</span>${result.conflicts?.length?html`<ul>${result.conflicts.map(c=>html`<li><a href="#/people/${c.person_id}">Person #${c.person_id}</a> ${c.reason==='cell_full'?html`could not be added because <a href="#/lifegroups/${c.expected_cell_id}">Cell #${c.expected_cell_id}</a> is full` : html`remains in <a href="#/lifegroups/${c.current_cell_id}">Cell #${c.current_cell_id}</a>; expected <a href="#/lifegroups/${c.expected_cell_id}">Cell #${c.expected_cell_id}</a>`}.</li>`)}</ul>`:''}`;
   toast(result.message,result.conflicts?.length?'info':undefined);showStatus(await api.demoStatus());
  }
  catch(err){resultEl.textContent=err.message||'Demo fill failed; try again.';toast(resultEl.textContent,'error');}
 });
 remove.onclick=e=>perform(e.currentTarget,async()=>{
  if(!await confirmDialog({title:'Reset this browser demo?',message:'Permanently remove all fictional demo records, Cells, Networks, meetings and related data from this browser. The real ministry database will not be touched.',confirmText:'Reset demo'}))return;
  resultEl.textContent='Removing browser demo data…';
  try {const result=await api.demoRemove();resultEl.textContent=result.message;toast(result.message);showStatus(result);}
  catch(err){resultEl.textContent=err.message||'Demo reset failed; try again.';toast(resultEl.textContent,'error');}
 });
 exportButton.onclick=e=>perform(e.currentTarget,async()=>{
  try {const data=await api.demoExport();downloadBlob(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),'lifegen-fictional-demo.json');toast('Fictional demo exported.');}
  catch(err){toast(err.message,'error');}
 });
}
