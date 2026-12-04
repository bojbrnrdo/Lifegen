import { api } from '../api.js';
import { state, can } from '../app.js';
import { html, raw, icon, esc, toast, fmtDate, fmtNum, statusBadge, classBadge, attBadge, withLoading, debounce, confirmDialog } from '../ui.js';
import { manilaToday, sundayOptions } from '../serviceQrDates.js';

/**
 * Sunday Attendance — the restored general attendance page.
 *
 * Staff mark every active person Present or Absent for one Sunday, with a
 * first-timer / returning classification on each Present mark, and can undo a
 * mark (the change stays in the attendance audit trail). Validated VIP
 * check-ins appear here automatically as Present (source "VIP check-in"); the
 * VIP portal, gift tracker and streaks keep reading vip_checkins.
 *
 * The Weekly report tab summarises the last N Sundays and each person's
 * attendance rate inside the range. Viewer/Leader accounts get read-only
 * rosters: every write control is hidden and the server blocks it anyway.
 */

const WEEK_OPTIONS = [4, 8, 12, 26];

function kpi(value, label, cls = '') {
  return html`<div class="kpi ${cls}"><b>${value}</b><span>${label}</span></div>`;
}

function notReady(err, main) {
  main.innerHTML = html`<div class="page-header"><div><h1>Sunday attendance</h1><p class="sub">Mark who attended each Sunday service.</p></div></div>
    <div class="card"><div class="card__body">
      <div class="alert alert--warn">${icon('warn', 18)}<span><b>Attendance is not set up on this database yet.</b> ${esc(err?.message || 'Apply the pending migration to enable it.')}</span></div>
      <p class="small muted">An administrator runs <span class="mono">npm run db:migrate</span> (or applies <span class="mono">database/018_restore_attendance.sql</span> in the Supabase SQL Editor). Historical attendance saved before the retirement is restored with it.</p>
    </div></div>`;
}

export async function renderAttendance({ main, query: params = {} }) {
  const writable = can('people:write');
  let tab = params.tab === 'report' ? 'report' : 'roster';
  let date = null;          // selected Sunday (ISO)
  let search = '';
  let overview = null;      // recent Sundays for the picker
  let roster = null;        // current Sunday detail
  let report = null;        // weekly report payload
  let reportWeeks = Number(params.weeks) || 8;

  main.innerHTML = html`
    <div class="page-header">
      <div><h1>Sunday attendance</h1><p class="sub">Mark who attended each Sunday service. VIP check-ins verified in Registration appear here automatically.</p></div>
      <div class="page-actions">
        ${can('registrations:manage') && !state.standalone ? html`<a class="btn" href="#/checkin-qr">${icon('qr')} Check-in QR</a>` : ''}
        <button class="btn" id="attRefresh">${icon('undo')} Refresh</button>
      </div>
    </div>
    <div class="row mb-2" role="tablist" aria-label="Attendance views" id="attTabs">
      <button class="btn btn--sm ${tab === 'roster' ? 'btn--primary' : ''}" role="tab" aria-selected="${tab === 'roster'}" data-tab="roster">${icon('check', 15)} Sunday roster</button>
      <button class="btn btn--sm ${tab === 'report' ? 'btn--primary' : ''}" role="tab" aria-selected="${tab === 'report'}" data-tab="report">${icon('chart', 15)} Weekly report</button>
    </div>
    <div id="attBody"><div class="loading">Loading…</div></div>`;

  const body = main.querySelector('#attBody');
  const setTab = (next) => {
    tab = next;
    main.querySelectorAll('#attTabs [data-tab]').forEach((b) => {
      const active = b.dataset.tab === tab;
      b.classList.toggle('btn--primary', active);
      b.setAttribute('aria-selected', String(active));
    });
    load();
  };
  main.querySelector('#attTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) setTab(b.dataset.tab);
  });
  main.querySelector('#attRefresh').onclick = () => load();

  // ------------------------------------------------------------------ roster
  function dateOptions() {
    const set = new Set(sundayOptions(manilaToday(), 8));
    for (const s of overview?.sundays || []) set.add(s.date);
    for (const s of overview?.recent || []) set.add(s);
    return [...set].sort().reverse();
  }

  function rosterView() {
    const counts = roster.counts;
    const options = dateOptions();
    if (date && !options.includes(date)) options.unshift(date);
    const future = roster.date > manilaToday();
    body.innerHTML = html`
      <section class="card mb-2" aria-label="Choose Sunday">
        <div class="card__body">
          <div class="row row--between" style="gap:12px;flex-wrap:wrap">
            <label class="row" style="gap:8px">Sunday
              <select id="attDate" aria-label="Choose Sunday service date">
                ${options.map((d) => html`<option value="${d}" ${d === roster.date ? 'selected' : ''}>${fmtDate(d, { weekday: true })}</option>`)}
              </select>
            </label>
            <div class="row" style="gap:8px">
              <button class="btn btn--sm" id="attPrev" aria-label="Previous Sunday">← Previous</button>
              <button class="btn btn--sm" id="attNext" aria-label="Next Sunday">Next →</button>
            </div>
          </div>
          ${future ? html`<p class="small muted mt-1">${icon('info', 14)} This Sunday has not happened yet — the roster is empty and marks unlock after the service.</p>` : ''}
          ${roster.service?.notes ? html`<p class="small mt-1">${icon('info', 14)} <b>Note:</b> ${esc(roster.service.notes)}</p>` : ''}
          ${writable && !future ? html`<form class="row mt-1" id="attNoteForm" style="gap:8px;flex-wrap:wrap">
            <input class="input" id="attNote" style="flex:1;min-width:220px" maxlength="2000" placeholder="Note for this Sunday (optional)" value="${esc(roster.service?.notes || '')}" aria-label="Service note" />
            <button class="btn btn--sm" type="submit">Save note</button>
          </form>` : ''}
        </div>
      </section>

      <div class="kpi-row mb-2" style="grid-template-columns:repeat(auto-fit,minmax(120px,1fr))">
        ${kpi(fmtNum(counts.present), 'Present', 'kpi--green')}
        ${kpi(fmtNum(counts.first_timer), 'First timers')}
        ${kpi(fmtNum(counts.returning), 'Returning')}
        ${kpi(fmtNum(counts.absent), 'Absent')}
        ${kpi(fmtNum(counts.unmarked), 'Not marked yet', counts.unmarked ? 'kpi--teal' : '')}
        ${kpi(fmtNum(counts.roster_total), 'On the roster')}
      </div>

      <section class="card" aria-label="Sunday roster">
        <div class="card__header">
          <h2>${fmtDate(roster.date, { weekday: true })}</h2>
          <div class="row" style="gap:8px">
            <input class="input att-filter" id="attSearch" type="search" placeholder="Search name or code…" value="${esc(search)}" aria-label="Search the roster" />
          </div>
        </div>
        <div class="card__body" style="padding:0">
          <div class="table-wrap">
            <table class="table attendance-table">
              <thead><tr><th>Person</th><th>Sundays attended</th><th>VIP check-in</th><th>This Sunday</th>${writable ? html`<th>Mark</th>` : ''}</tr></thead>
              <tbody id="attRows">${rowsHtml()}</tbody>
            </table>
          </div>
        </div>
      </section>`;

    const searchInput = body.querySelector('#attSearch');
    searchInput?.addEventListener('input', debounce((e) => {
      search = e.target.value;
      body.querySelector('#attRows').innerHTML = rowsHtml();
      bindRowActions();
    }, 200));

    body.querySelector('#attDate').onchange = (e) => { date = e.target.value; load(); };
    body.querySelector('#attPrev').onclick = () => shiftDate(-7);
    body.querySelector('#attNext').onclick = () => shiftDate(7);
    body.querySelector('#attNoteForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button');
      await withLoading(btn, async () => {
        try {
          await api.updateService(roster.date, { notes: body.querySelector('#attNote').value });
          toast('Note saved for ' + fmtDate(roster.date) + '.');
          await load();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    bindRowActions();
  }

  function shiftDate(days) {
    const d = new Date(`${date || roster.date}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    date = d.toISOString().slice(0, 10);
    load();
  }

  function filteredRoster() {
    const q = search.trim().toLowerCase();
    if (!q) return roster.roster;
    return roster.roster.filter((p) =>
      `${p.first_name} ${p.last_name}`.toLowerCase().includes(q) ||
      `${p.last_name} ${p.first_name}`.toLowerCase().includes(q) ||
      (p.person_code || '').toLowerCase().includes(q));
  }

  function rowsHtml() {
    const people = filteredRoster();
    if (!people.length) return html`<tr><td colspan="${writable ? 5 : 4}"><div class="empty"><h3>${search ? 'No matching people' : 'Nobody on the roster'}</h3><p>${search ? 'Try a different name or clear the search.' : 'Add people in the People directory first.'}</p></div></td></tr>`;
    return people.map((p) => {
      const marked = Boolean(p.att_status);
      const vip = p.checkin_status === 'valid' ? html`<span class="badge badge--present">Verified</span>`
        : p.checkin_status === 'pending' ? html`<span class="badge">Pending</span>`
        : p.checkin_status === 'invalid' ? html`<span class="badge badge--nodot">Declined</span>` : '';
      return html`<tr data-person="${p.id}">
        <td><a href="#/people/${p.id}">${esc(p.first_name)} ${esc(p.last_name)}</a><div class="small muted">${esc(p.person_code || '')} · ${p.sundays_attended} Sunday${p.sundays_attended === 1 ? '' : 's'}${p.last_attended ? ' · last ' + fmtDate(p.last_attended) : ''}</div>${raw(statusBadge(p.status))}</td>
        <td>${fmtNum(p.sundays_attended)}</td>
        <td>${vip}</td>
        <td>${raw(attBadge(p.att_status))}${p.att_status === 'present' ? raw(classBadge(p.classification)) : ''}${p.source === 'vip' ? html`<div class="small muted">via VIP check-in</div>` : p.recorded_by_name ? html`<div class="small muted">by ${esc(p.recorded_by_name)}</div>` : ''}</td>
        ${writable ? html`<td class="att-actions">
          ${!marked || p.att_status !== 'present' ? html`<select class="input input--sm att-class" aria-label="Classification if marked present" data-role="class">
            <option value="first_timer" ${p.attended_before === 0 ? 'selected' : ''}>First timer</option>
            <option value="returning" ${p.attended_before > 0 ? 'selected' : ''}>Returning</option>
          </select>
          <button class="btn btn--sm btn--primary" data-role="present" ${marked && p.att_status === 'present' ? 'disabled' : ''}>Present</button>` : ''}
          ${!marked || p.att_status !== 'absent' ? html`<button class="btn btn--sm" data-role="absent" ${marked && p.att_status === 'absent' ? 'disabled' : ''}>Absent</button>` : ''}
          ${marked ? html`<button class="btn btn--sm btn--ghost" data-role="undo" title="Remove this mark">Undo</button>` : ''}
        </td>` : ''}
      </tr>`;
    });
  }

  function bindRowActions() {
    body.querySelectorAll('#attRows tr[data-person]').forEach((tr) => {
      const personId = Number(tr.dataset.person);
      tr.querySelector('[data-role="present"]')?.addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
        try {
          const cls = tr.querySelector('[data-role="class"]')?.value;
          await api.mark(date, personId, 'present', cls);
          toast('Marked present.');
          await load();
        } catch (err) { toast(err.message, 'error'); }
      }));
      tr.querySelector('[data-role="absent"]')?.addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
        try {
          await api.mark(date, personId, 'absent', null);
          toast('Marked absent.');
          await load();
        } catch (err) { toast(err.message, 'error'); }
      }));
      tr.querySelector('[data-role="undo"]')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const name = tr.querySelector('a')?.textContent || 'this person';
        const ok = await confirmDialog({ title: 'Undo this mark?', message: `Remove the attendance mark for <b>${esc(name)}</b> on ${fmtDate(date)}? The change is kept in the audit trail.`, confirmText: 'Undo', danger: true });
        if (!ok) return;
        await withLoading(btn, async () => {
          try { await api.undoMark(date, personId); toast('Mark removed.'); await load(); }
          catch (err) { toast(err.message, 'error'); }
        });
      });
    });
  }

  // ------------------------------------------------------------------ report
  function reportView() {
    const totals = report.weeks.reduce((a, w) => ({ present: a.present + w.present, first: a.first_timers + w.first_timers, returning: a.returning + w.returning }), { present: 0, first: 0, returning: 0 });
    body.innerHTML = html`
      <section class="card mb-2" aria-label="Report range">
        <div class="card__body row" style="gap:12px;flex-wrap:wrap;align-items:center">
          <label class="row" style="gap:8px">Range
            <select id="attWeeks" aria-label="Report range in Sundays">
              ${WEEK_OPTIONS.map((w) => html`<option value="${w}" ${w === reportWeeks ? 'selected' : ''}>Last ${w} Sundays</option>`)}
            </select>
          </label>
          <span class="small muted">${fmtDate(report.from)} → ${fmtDate(report.to)}</span>
        </div>
      </section>

      <div class="kpi-row mb-2" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr))">
        ${kpi(fmtNum(Math.round(totals.present / Math.max(report.weeks.filter((w) => w.date <= report.today).length, 1))), 'Average present / Sunday', 'kpi--green')}
        ${kpi(fmtNum(report.averages.first_timers), 'Avg first timers / Sunday')}
        ${kpi(fmtNum(report.averages.returning), 'Avg returning / Sunday')}
      </div>

      <section class="card mb-2" aria-label="Weekly totals">
        <div class="card__header"><h2>Weekly totals</h2></div>
        <div class="card__body" style="padding:0">
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Sunday</th><th>Present</th><th>First timers</th><th>Returning</th><th>Absent</th><th>Marks</th></tr></thead>
              <tbody>
                ${[...report.weeks].reverse().map((w) => html`<tr>
                  <td><a href="#/attendance?date=${w.date}">${fmtDate(w.date, { weekday: true })}</a></td>
                  <td><b>${fmtNum(w.present)}</b></td><td>${fmtNum(w.first_timers)}</td><td>${fmtNum(w.returning)}</td><td>${fmtNum(w.absent)}</td>
                  <td>${w.marked ? fmtNum(w.marked) : html`<span class="muted">no marks yet</span>`}</td>
                </tr>`)}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section class="card" aria-label="Per-person attendance">
        <div class="card__header"><h2>Per person</h2>
          <input class="input att-filter" id="attPeopleSearch" type="search" placeholder="Search name…" aria-label="Search people in the report" />
        </div>
        <div class="card__body" style="padding:0">
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>Person</th><th>Attended</th><th>Rate</th><th>Last attended</th></tr></thead>
              <tbody id="attPeopleRows">${peopleRowsHtml()}</tbody>
            </table>
          </div>
        </div>
      </section>`;

    body.querySelector('#attWeeks').onchange = (e) => { reportWeeks = Number(e.target.value); load(); };
    let peopleSearch = '';
    body.querySelector('#attPeopleSearch').addEventListener('input', debounce((e) => {
      peopleSearch = e.target.value.trim().toLowerCase();
      body.querySelector('#attPeopleRows').innerHTML = peopleRowsHtml();
    }, 200));

    function peopleRowsHtml() {
      const denom = Math.max(report.sundays.filter((d) => d <= report.today).length, 1);
      let people = report.people;
      if (peopleSearch) people = people.filter((p) => `${p.first_name} ${p.last_name}`.toLowerCase().includes(peopleSearch) || (p.person_code || '').toLowerCase().includes(peopleSearch));
      people = [...people].sort((a, b) => b.sundays_attended - a.sundays_attended || `${a.last_name}`.localeCompare(`${b.last_name}`));
      if (!people.length) return html`<tr><td colspan="4"><div class="empty"><h3>Nothing to show</h3><p>No people match this search.</p></div></td></tr>`;
      return people.map((p) => html`<tr>
        <td><a href="#/people/${p.person_id}">${esc(p.first_name)} ${esc(p.last_name)}</a>${raw(statusBadge(p.status))}</td>
        <td><b>${fmtNum(p.sundays_attended)}</b> / ${denom}</td>
        <td>${p.attendance_rate === null ? '—' : Math.round(p.attendance_rate * 100) + '%'}</td>
        <td>${p.last_attended ? fmtDate(p.last_attended) : html`<span class="muted">Never</span>`}</td>
      </tr>`);
    }
  }

  // ------------------------------------------------------------------ loader
  async function load() {
    try {
      if (tab === 'roster') {
        if (!overview) overview = await api.attendanceOverview();
        if (!date) date = params.date && /^\d{4}-\d{2}-\d{2}$/.test(params.date) ? params.date : overview.suggested;
        roster = await api.attendanceSunday(date);
        date = roster.date;
        rosterView();
      } else {
        const todayStr = manilaToday();
        const from = (() => { const d = new Date(`${todayStr}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - reportWeeks * 7); return d.toISOString().slice(0, 10); })();
        report = await api.attendanceReport({ from, to: todayStr });
        reportView();
      }
    } catch (err) {
      if (err?.status === 503) return notReady(err, main);
      body.innerHTML = html`<div class="card"><div class="empty"><div class="empty__icon">${icon('warn', 26)}</div><h3>Could not load attendance</h3><p>${esc(err?.message || 'Unexpected error.')}</p><button class="btn mt-2" id="attRetry">Try again</button></div></div>`;
      body.querySelector('#attRetry')?.addEventListener('click', () => load());
    }
  }
  main.__liveReload = load;
  await load();
}