// Public registration update — browser-level (jsdom) checks.
//
// This file is NOT part of `npm test`: it needs a running server and the jsdom
// package, which is not a project dependency. Run it from a folder that has
// jsdom installed (npm install jsdom@30 --no-save) with the site running locally:
//
//   node tests/public-registration-ui.jsdom.mjs
//
// It fetches the real page and the real app.js/backend.js and stubs only the API
// answers, so the shipped UI code is what gets exercised.
// Browser-level check of the public registration update, run in jsdom against
// the live local server. Fetches the real page + real app.js/backend.js and
// stubs only the API answers, so what is exercised is the shipped UI code.
//
//   node reg-ui-check.mjs            (server on http://127.0.0.1:3000)
import { JSDOM, VirtualConsole } from 'jsdom';

// A missing app behaviour must never take this checker down with it.
process.on('uncaughtException', (e) => console.log('[uncaught]', String((e && e.stack) || e).split('\n')[0]));
process.on('unhandledRejection', (e) => console.log('[unhandled]', String((e && e.stack) || e).split('\n')[0]));

const BASE = process.env.LIFEGEN_BASE_URL || 'http://127.0.0.1:3000';
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => {
  if (ok) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};
const section = (t) => console.log(`\n=== ${t} ===`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The page links Google Fonts; a sandboxed run has no internet, and jsdom would
// sit on that request for minutes. Only that one stylesheet link is dropped —
// every script and stylesheet of the site itself is still fetched and executed.
const html = (await (await fetch(BASE + '/')).text()).replace(/<link[^>]+fonts\.googleapis\.com[^>]*>/g, '');
const styles = await (await fetch(BASE + '/lifegen/styles.css')).text();

check('the served page contains the selection screen', html.includes('id="reg-choice"'));
check('the served page contains the unified wizard without welfare questions', html.includes('id="regular-registration"') && !html.includes('id="rg-education-status"') && html.includes('data-step="3"') && html.includes('Additional Information'));
check('the served page contains the success panel', html.includes('id="reg-success"'));
check('the page nowhere offers "Go to dashboard"', !/go to dashboard/i.test(html));

// ---- the API the UI will talk to (fixtures, mirrors the real shapes) --------
const LEADERS = {
  male: [
    { leader_person_id: '11', leader_name: 'Kuya Mark', lifegroup_id: '21', lifegroup_name: 'Open Cell A', network_leader_name: 'Kuya Josh', network_name: 'Boys Network' },
    { leader_person_id: '12', leader_name: 'Kuya Dan', lifegroup_id: '22', lifegroup_name: 'Open Cell B', network_leader_name: null, network_name: null },
  ],
  female: [
    { leader_person_id: '31', leader_name: 'Ate Grace', lifegroup_id: '41', lifegroup_name: 'Open Cell C', network_leader_name: 'Ate Yhail', network_name: 'Girls Network' },
  ],
  other: [], prefer_not_to_say: [],
};
const calls = [];
const jsonResponse = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
let regularError = null;
let regularDelay = 0;
let leadersEmpty = false;
let regularResponse = { ok: true, person_created: true, person: { id: '900', name: 'Reg Check Person', person_code: 'LG-2026-0900' }, membership: { created: true, tier: 'new', lifegroup_id: '21', lifegroup_name: 'Open Cell A' }, review: null, leader: { leader_person_id: '11', leader_name: 'Kuya Mark' } };

const apiFetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, BASE);
  const path = url.pathname + url.search;
  calls.push({ path, method: (init.method || 'GET').toUpperCase(), body: init.body ? JSON.parse(init.body) : null });
  if (path === '/api/public/registration-count') return jsonResponse({ total: 12345 });
  if (path.startsWith('/api/public/leaders')) {
    const gender = url.searchParams.get('gender');
    return jsonResponse({ gender, group_gender: gender === 'male' ? 'boys' : gender === 'female' ? 'girls' : null, leaders: leadersEmpty ? [] : LEADERS[gender] || [] });
  }
  if (path === '/api/public/registrations/regular') {
    if (regularDelay) await sleep(regularDelay);
    if (regularError) return jsonResponse(regularError.body, regularError.status);
    return jsonResponse(regularResponse, regularResponse.person_created ? 201 : 200);
  }
  if (path === '/api/public/registrations') return jsonResponse({ vip: { id: '1', person_id: '2', name: 'Vip Person', created_at: new Date().toISOString() }, recovery_code: 'LG-testrecoverycode123' });
  if (path === '/api/public/vip/restore') return jsonResponse({ vip: { id: '1', person_id: '2', name: 'Vip Person' } });
  if (path === '/api/public/vip') return jsonResponse({ registered: true, vip: { id: '1', person_id: '2', name: 'Returning VIP' }, checkins: [], attendance: [], state: null });
  if (path.startsWith('/api/public/vip')) return jsonResponse({ registered: false, vip: null, checkins: [], attendance: [], state: null });
  if (path === '/api/public/config') return jsonResponse({ server_time: new Date().toISOString(), legacy_restore_enabled: false, hosted_preview: false, preview: false, church_name: 'Lifegiver Church of Faith' });
  if (path === '/api/public/posts') return jsonResponse([]);
  if (path === '/api/public/verse') return jsonResponse({ text: 'The Lord is my shepherd.', reference: 'Psalm 23:1' });
  if (path.startsWith('/api/public/')) return jsonResponse({ ok: true, services: [], events: [], checkins: [], state: null });
  return jsonResponse({ ok: true });
};

// jsdom has no IntersectionObserver/ResizeObserver; the site uses them for
// scroll effects. Without the shims the page's own script stops early, which
// would look like an app error when it is only a missing browser API.
function prepare(window) {
  window.fetch = (input, init) => apiFetch(input, init);
  window.__registrationSyncCallbacks = [];
  const nativeSetInterval = window.setInterval.bind(window);
  window.setInterval = (callback, delay, ...args) => {
    if (delay === 15000) {
      window.__registrationSyncCallbacks.push(() => callback(...args));
      return 0;
    }
    return nativeSetInterval(callback, delay, ...args);
  };
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  window.IntersectionObserver = class { constructor(cb) { this.cb = cb; } observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
  window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.scrollTo = () => {};
  window.Element.prototype.scrollIntoView = function () {};
  if (!window.crypto?.randomUUID) window.crypto = { ...(window.crypto || {}), randomUUID: () => crypto.randomUUID(), getRandomValues: (a) => crypto.getRandomValues(a) };
}

const virtualConsole = new VirtualConsole();
const jsErrors = [];
virtualConsole.on('jsdomError', (e) => jsErrors.push(e.message));
virtualConsole.on('error', (m) => jsErrors.push(String(m)));

const dom = new JSDOM(html, {
  url: BASE + '/',
  runScripts: 'dangerously',
  resources: 'usable',
  pretendToBeVisual: true,
  virtualConsole,
  beforeParse(window) { prepare(window); },
});
const { window } = dom;
const registrationSyncCallbacks = window.__registrationSyncCallbacks;
const doc = window.document;
const $ = (id) => doc.getElementById(id);
const visible = (el) => Boolean(el) && !el.hidden;
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
const change = (el) => el.dispatchEvent(new window.Event('change', { bubbles: true }));
const submit = (form) => form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
const type = (el, value) => { el.value = value; el.dispatchEvent(new window.Event('input', { bubbles: true })); };

// Wait until the deferred scripts have wired the page up.
for (let i = 0; i < 100 && !window.Lifegen?.DB; i++) await sleep(50);
check('the page scripts loaded (Lifegen.DB exists)', Boolean(window.Lifegen?.DB));
await sleep(150);

section('UNIFIED REGISTRATION');
const choose = type => { doc.querySelector('input[name="rg-attendee-type"][value="'+type+'"]').checked=true; };
const fillBasic = () => { type($('rg-name'),'Reg Check Person'); type($('rg-birthdate'),'2003-06-15'); $('rg-gender').value='male'; type($('rg-school'),'Reg Check School'); };
check('registration starts on the shared entry screen',visible($('reg-choice')) && !visible($('regular-registration')));
check('VIP recovery remains available',Boolean($('show-vip-recovery')));
click($('startRegistration'));
check('only one registration form is present',visible($('regular-registration')) && !$('vip-signup-form'));
choose('regular');
submit($('regular-form'));
check('empty identity is rejected',visible(doc.querySelector('.reg-step[data-step="1"]')));
fillBasic();
submit($('regular-form'));
check('regular requires email',visible(doc.querySelector('.reg-step[data-step="1"]')));
type($('rg-email'),'regcheck@example.com');
submit($('regular-form')); await sleep(150);
check('regular questions appear',visible($('rgRegularDetails')) && !visible($('rgVipDetails')));
check('welfare questions are absent',!$('rg-education-status') && !$('rg-youth-consent'));
registrationSyncCallbacks[0]?.(); await sleep(50);
check('background refresh preserves form',visible($('regular-registration')));
$('rg-ministry').value='Prayer';
click($('rgNextWelfare')); await sleep(60);
check('no leader can proceed to review',visible(doc.querySelector('.reg-step[data-step="3"]')));
check('review preserves identity and ministry',$('rgReview').textContent.includes('Reg Check Person') && $('rgReview').textContent.includes('Prayer'));
const beforeConsent=calls.length;
click($('rgSubmit')); await sleep(50);
check('consent is required',!calls.slice(beforeConsent).some(c=>c.method==='POST' && c.path.includes('/registrations')));
$('rg-consent').checked=true;
regularError={status:500,body:{message:'Database request failed'}};
regularDelay=80;
const beforeFailure=calls.length;
click($('rgSubmit')); click($('rgSubmit')); await sleep(250);
const failedCalls=calls.slice(beforeFailure).filter(c=>c.path==='/api/public/registrations/regular');
check('only one in-flight submit',failedCalls.length===1);
check('failed submit preserves answers and shows error',!$('rgSubmitError').hidden && $('rg-name').value==='Reg Check Person');
const failedKey=failedCalls[0]?.body?.idempotency_key;
regularError=null; regularDelay=0;
const beforeRetry=calls.length;
click($('rgSubmit')); await sleep(250);
const retry=calls.slice(beforeRetry).find(c=>c.path==='/api/public/registrations/regular');
check('retry uses same request key',Boolean(failedKey) && retry?.body?.idempotency_key===failedKey);
check('regular payload excludes welfare',Boolean(retry) && !('youth_welfare' in retry.body) && retry.body.privacy_consent===true);
check('successful save displays confirmation',visible($('reg-success')));
section('VIP CONDITIONAL FLOW');
const vipDom=new JSDOM(html,{url:BASE+'/',runScripts:'dangerously',resources:'usable',pretendToBeVisual:true,virtualConsole,beforeParse(w){prepare(w);}});
const vd=vipDom.window.document, v=id=>vd.getElementById(id);
for(let i=0;i<100 && !vipDom.window.Lifegen?.DB;i++) await sleep(50);
await sleep(150);
v('startRegistration').click();
vd.querySelector('input[name="rg-attendee-type"][value="vip"]').checked=true;
v('rg-name').value='VIP Example';v('rg-birthdate').value='2003-01-01';v('rg-gender').value='female';v('rg-school').value='Example School';
v('regular-form').dispatchEvent(new vipDom.window.Event('submit',{bubbles:true,cancelable:true}));
check('VIP does not require email and sees VIP fields',visible(v('rgVipDetails')) && !visible(v('rgRegularDetails')));
v('rg-vip-inviter').value='Example Inviter';
v('rgNextWelfare').click();
check('VIP review contains inviter',v('rgReview').textContent.includes('Example Inviter'));
v('rg-consent').checked=true;
const beforeVip=calls.length;
v('rgSubmit').click();await sleep(250);
const vip=calls.slice(beforeVip).find(c=>c.path==='/api/public/registrations' && c.method==='POST');
check('VIP uses VIP endpoint and shared consent',vip?.body?.inviter==='Example Inviter' && vip?.body?.privacy_consent===true);
check('VIP success appears',visible(v('reg-success')));
vipDom.window.close();

section('PAGE HEALTH');
{
  const realErrors = jsErrors.filter((m) => !/fonts\.googleapis\.com|Could not load link/.test(m));
  check('no script errors while the flows ran', realErrors.length === 0, realErrors.slice(0, 2).join(' | '));
  window.close();
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
