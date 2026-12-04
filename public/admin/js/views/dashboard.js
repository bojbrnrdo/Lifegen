import { api } from '../api.js';
import { state, can } from '../app.js';
import { html, icon, fmtDate, fmtNum } from '../ui.js';

/**
 * Compact dashboard: People, Sunday attendance and the VIP pipeline.
 *
 * General Sunday attendance was restored (database/018): the Attendance card
 * shows the latest Sunday's marks plus a short trend and links to the roster.
 * VIP check-ins remain the VIP portal's source (gift tracker, streaks) and are
 * verified on the Registration screen; validated ones also appear on the
 * attendance roster automatically. Cell Leaders still track member continuity
 * per Cell meeting in the Lifegroup Tracker.
 */
export async function renderDashboard({ main }) {
  const d = await api.dashboard();
  state.demoLoaded = d.demo_loaded;

  main.innerHTML = html`
    <div class="page-header dashboard-welcome">
      <div>
        <h1>Dashboard</h1>
        <p class="sub">${fmtDate(d.today, { weekday: true })}</p>
      </div>
      <div class="page-actions">
        ${can('registrations:manage') && !state.standalone ? html`<a class="btn btn--primary" href="#/registrations">${icon('qr')} VIP registrations</a>` : ''}
        ${!state.browserDemo?html`<a class="btn" href="#/calendar">${icon('calendar')} Calendar</a>`:''}
      </div>
    </div>

    ${state.authDisabled && !state.standalone ? html`<div class="alert alert--warn mb-2">${icon('lock', 18)}<span><b>Sign-in is off.</b> Anyone who can open this address is treated as Admin. Turn it on before storing real records (<span class="mono">LIFEGEN_AUTH=on</span>).</span><a class="btn btn--sm" href="#/settings">Settings</a></div>` : ''}
    ${d.pending_registrations && !state.standalone ? html`<div class="alert alert--info mb-2">${icon('inbox', 18)}<span><b>${fmtNum(d.pending_registrations)} VIP registration${d.pending_registrations === 1 ? '' : 's'}</b> waiting for review.</span><a class="btn btn--sm" href="#/registrations">Review</a></div>` : ''}
    ${d.pending_checkins ? html`<div class="alert alert--info mb-2">${icon('check', 18)}<span><b>${fmtNum(d.pending_checkins)} VIP check-in${d.pending_checkins === 1 ? '' : 's'}</b> waiting to be verified at the service.</span><a class="btn btn--sm" href="#/registrations">Verify</a></div>` : ''}


    <div class="card mb-2 dashboard-panel">
      <div class="card__header"><div><h2>People</h2></div>${can('people:view') ? html`<a class="small" href="#/people">Open People ${icon('chevR', 13)}</a>` : ''}</div>
      <div class="card__body">
        <div class="kpi-row" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr))">
          <div class="kpi"><b>${fmtNum(d.people.total)}</b><span>Registered people</span></div>
          <div class="kpi"><b>${fmtNum(d.people.active)}</b><span>Active</span></div>
          <div class="kpi"><b>${fmtNum(d.people.members)}</b><span>Members</span></div>
          <div class="kpi"><b>${fmtNum(d.people.first_timers)}</b><span>First timers</span></div>
          <div class="kpi"><b>${fmtNum(d.people.registered_this_month)}</b><span>New this month</span></div>
        </div>
      </div>
    </div>

    ${d.attendance ? html`<div class="card mb-2 dashboard-panel">
      <div class="card__header"><div><h2>Sunday attendance</h2></div>${can('people:view') ? html`<a class="small" href="#/attendance">Open Attendance ${icon('chevR', 13)}</a>` : ''}</div>
      <div class="card__body">
        ${d.attendance.last_sunday ? html`
          <div class="kpi-row" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr))">
            <div class="kpi kpi--green"><b>${fmtNum(d.attendance.last_sunday.present)}</b><span>Present · ${fmtDate(d.attendance.last_sunday.date)}</span></div>
            <div class="kpi"><b>${fmtNum(d.attendance.last_sunday.first_timers)}</b><span>First timers</span></div>
            <div class="kpi"><b>${fmtNum(d.attendance.last_sunday.returning)}</b><span>Returning</span></div>
            <div class="kpi ${d.attendance.sundays.some((w) => !w.marked) ? 'kpi--teal' : ''}"><b>${fmtNum(d.attendance.sundays.filter((w) => !w.marked).length)}</b><span>Sundays without marks</span></div>
          </div>
          <div class="att-trend" aria-hidden="true">
            ${(() => { const max = Math.max(1, ...d.attendance.sundays.map((w) => w.present)); return d.attendance.sundays.map((w, i) => html`<span class="${i === d.attendance.sundays.length - 1 ? 'is-last' : ''}" style="height:${Math.max(10, Math.round((w.present / max) * 100))}%" title="${fmtDate(w.date)}: ${w.present} present"><b>${fmtDate(w.date).slice(0, 6)}</b></span>`); })()}
          </div>
          <p class="small muted mt-2">Latest Sundays, oldest to newest. Mark the roster on the Attendance page.</p>
        ` : html`<p class="small muted">No Sunday has been marked yet. <a href="#/attendance">Open the Attendance page</a> to record your first Sunday.</p>`}
      </div>
    </div>` : ''}

    <div class="card mb-2 dashboard-panel">
      <div class="card__header"><div><h2>VIP pipeline</h2></div>${can('registrations:manage') && !state.standalone ? html`<a class="small" href="#/registrations">Open Registration ${icon('chevR', 13)}</a>` : ''}</div>
      <div class="card__body">
        <div class="kpi-row" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr))">
          <div class="kpi"><b>${fmtNum(d.vip?.total)}</b><span>VIP registrations</span></div>
          <div class="kpi ${d.vip?.pending ? 'kpi--teal' : ''}"><b>${fmtNum(d.vip?.pending)}</b><span>Awaiting review</span></div>
          <div class="kpi ${d.vip?.pending_checkins ? 'kpi--green' : ''}"><b>${fmtNum(d.vip?.pending_checkins)}</b><span>Check-ins to verify</span></div>
          <div class="kpi"><b>${fmtNum(d.vip?.sundays_recorded)}</b><span>Sundays with check-ins</span></div>
        </div>
        <p class="small muted mt-1">VIP check-ins are verified at the service and feed the gift tracker and streaks; validated ones also mark the roster on the Attendance page. Cell Leaders still track member continuity at each Cell meeting.</p>
      </div>
    </div>
  `;
}
