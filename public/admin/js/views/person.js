import { api } from '../api.js';
import { can } from '../app.js';
import { html, raw, icon, esc, avatar, statusBadge, classBadge, attBadge, fmtDate, fmtNum, age, toast, confirmDialog, openModal, closeModal, withLoading, STATUS_LABELS, DAY_LABELS, DAY_SHORT, TIME_LABELS, fmtSchedule } from '../ui.js';

/**
 * Person profile: who they are, their contact details and their Sunday
 * attendance history.
 *
 * General Sunday attendance was restored (database/018): the attendance card
 * below merges the general roster marks with the person's validated VIP
 * check-ins, one entry per Sunday. The card hides itself until the migration
 * is applied; a VIP's check-ins still drive the Registration screen's gift
 * tracker and streaks.
 */
export async function renderPerson({ main }, id) {
  const p = await api.person(id);
  const locked = p.private_hidden;
  const inactive = p.status === 'inactive';
  const archived = Boolean(p.archived_at);
  let attendance = null;
  try { attendance = await api.personAttendance(p.id); } catch { /* pre-018 database: hide the card */ }

  const row = (label, value, fmt = (x) => x, sensitive = false) => {
    if (locked && (sensitive || value === undefined)) return html`<div><dt>${label}</dt><dd class="locked">${icon('lock', 13)} Restricted</dd></div>`;
    return html`<div><dt>${label}</dt>${value ? html`<dd>${fmt(value)}</dd>` : raw('<dd class="none">—</dd>')}</div>`;
  };

  main.innerHTML = html`
    <div class="page-header">
      <div class="profile-head">
        ${raw(avatar(p, 'lg'))}
        <div class="info">
          <a class="small" href="#/people">${icon('back', 14)} People</a>
          <h1 class="mt-1">${p.first_name} ${p.middle_name ? p.middle_name + ' ' : ''}${p.last_name}</h1>
          <div class="row mt-1"><span class="code mono">${p.person_code}</span>${archived ? raw('<span class="badge badge--nodot">Archived</span>') : ''}${raw(statusBadge(p.status))}${p.is_demo ? raw('<span class="badge badge--demo badge--nodot">Demo data</span>') : ''}</div>
        </div>
      </div>
      ${can('people:write') && !archived ? html`<div class="page-actions">
        <button class="btn" id="statusBtn">Change status</button>
        <a class="btn btn--primary" href="#/people/${p.id}/edit">${icon('edit')} Edit</a>
      </div>` : ''}
    </div>



    <div class="grid grid--2">
      <div class="card" id="personDetails">
        <div class="card__header"><h2>Personal information</h2>${locked ? raw(`<span class="hint">${icon('lock', 13).value} Contact details hidden for your role</span>`) : ''}</div>
        <div class="card__body"><dl class="dl">
          ${row('Contact number', p.contact_number, (v) => html`<a href="tel:${String(v).replace(/[^+0-9]/g, '')}">${v}</a>`, true)}
          ${row('Email', p.email, (v) => html`<a href="mailto:${v}">${v}</a>`, true)}
          ${row('Birthday', p.birthdate, (v) => `${fmtDate(v)} · ${age(v)} yrs`, true)}
          ${row('Sex', p.sex, (v) => v[0].toUpperCase() + v.slice(1))}
          ${row('School', p.school)}
          ${row('Course / Year', p.course_year)}
          ${row('Occupation', p.occupation)}
          ${!p.birthdate ? row('Age', p.age, (v) => `${v} yrs (self-reported)`, true) : ''}
          ${row('Ministry', p.ministry)}
          ${row('Registered', p.date_registered, (v) => fmtDate(v) + (p.registration_source === 'qr' ? ' · via QR registration' : ''))}
          <div><dt>Privacy consent</dt><dd>${locked ? html`<span class="locked">${icon('lock', 13)} Restricted</span>` : p.privacy_consent_at ? html`Given · ${fmtDate(p.privacy_consent_at)}` : raw('<span class="muted">Not yet recorded</span>')}</dd></div>
        </dl></div>
      </div>
    </div>

    <div class="card profile-address-card mt-2">
      <div class="card__header"><h2>Address & notes</h2>
        ${can('people:write') && !archived ? html`<a class="btn btn--sm" href="#/people/${p.id}/edit">${icon('edit',14)} Edit</a>` : ''}
      </div>
      <div class="card__body">
        <dl class="dl">
          ${row('Address', p.address, (v) => v, true)}
          ${!locked && p.notes ? html`<div><dt>Notes</dt><dd>${p.notes}</dd></div>` : ''}
        </dl>
      </div>
    </div>

    ${attendance ? html`<div class="card mt-2" id="personAttendance">
      <div class="card__header"><h2>Sunday attendance</h2><a class="small" href="#/attendance?date=${attendance.last_attended || ''}">Open Attendance ${icon('chevR', 13)}</a></div>
      <div class="card__body">
        <div class="kpi-row" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr))">
          <div class="kpi kpi--green"><b>${fmtNum(attendance.sundays_attended)}</b><span>Sundays attended</span></div>
          <div class="kpi"><b>${attendance.first_attended ? fmtDate(attendance.first_attended) : '—'}</b><span>First attended</span></div>
          <div class="kpi"><b>${attendance.last_attended ? fmtDate(attendance.last_attended) : '—'}</b><span>Last attended</span></div>
        </div>
        <h3 class="mt-2" style="font-size:.95rem">Attendance history</h3>
        ${attendance.history.length ? html`<ul class="attendance-history" style="list-style:none;margin:8px 0 0;padding:0">
          ${attendance.history.slice(0, 12).map((h) => html`<li class="row row--between" style="padding:7px 0;border-bottom:1px solid var(--line,#e5ece7)">
            <span class="row" style="gap:8px;align-items:center">${raw(attBadge(h.status))}${h.status === 'present' ? raw(classBadge(h.classification)) : ''}${h.source === 'vip' ? html`<span class="badge badge--nodot">VIP check-in</span>` : ''}</span>
            <span class="small muted">${fmtDate(h.date)}${h.recorded_by_name ? ' · ' + esc(h.recorded_by_name) : ''}</span>
          </li>`)}
        </ul>${attendance.history.length > 12 ? html`<p class="small muted mt-1">Showing the latest 12 of ${fmtNum(attendance.history.length)} recorded Sundays.</p>` : ''}` : html`<p class="small muted">No Sundays recorded yet.</p>`}
      </div>
    </div>` : ''}

    ${archived ? html`<div class="alert alert--info mt-3">This person is archived — hidden from People and search. Their records are kept.${can('people:write') ? html` <button class="btn btn--sm" id="restoreBtn" style="margin-left:8px">Restore</button>` : ''}</div>` : ''}
    ${can('people:write') && !archived ? html`<div class="row row--between mt-3" style="padding:0 4px">
      <span class="small muted">${inactive ? 'This person is inactive and not shown in the active lists.' : "Deactivating keeps the details but hides them from the active lists."}</span>
      <span class="row">
        <button class="btn ${inactive ? '' : 'btn--danger-ghost'}" id="toggleActive">${inactive ? 'Reactivate' : 'Deactivate'}</button>
        <button class="btn btn--ghost small" id="archiveBtn" style="color:var(--muted)" title="Hide from lists; keep history">Archive</button>
      </span>
    </div>` : ''}`;


  main.querySelector('#archiveBtn')?.addEventListener('click', async (e) => {
    const ok = await confirmDialog({
      title: `Archive ${p.first_name}?`,
      message: 'Archived people disappear from People, search and the Sunday roster. Their profile and records are kept and can be restored anytime from People → Archived.',
      confirmText: 'Archive',
    });
    if (!ok) return;
    await withLoading(e.currentTarget, async () => {
      try { await api.archivePerson(p.id); toast(`${p.first_name} archived.`, 'info'); renderPerson({ main }, id); }
      catch (err) { toast(err.message, 'error'); }
    });
  });
  main.querySelector('#restoreBtn')?.addEventListener('click', (e) => withLoading(e.currentTarget, async () => {
    try { await api.restorePerson(p.id); toast(`${p.first_name} restored.`); renderPerson({ main }, id); }
    catch (err) { toast(err.message, 'error'); }
  }));

  main.querySelector('#toggleActive')?.addEventListener('click', async (e) => {
    if (!inactive) {
      const ok = await confirmDialog({ title: `Deactivate ${p.first_name}?`, message: 'They will no longer appear on the Sunday attendance list. All past attendance is kept and this can be reversed anytime.', confirmText: 'Deactivate', danger: true });
      if (!ok) return;
      await withLoading(e.currentTarget, async () => {
        try { await api.setPersonStatus(p.id, 'inactive'); toast(`${p.first_name} deactivated.`, 'info'); renderPerson({ main }, id); }
        catch (err) { toast(err.message, 'error'); }
      });
    } else openStatusModal('regular');
  });

  main.querySelector('#statusBtn')?.addEventListener('click', () => openStatusModal(p.status));

  function openStatusModal(selected) {
    const modal = openModal({
      title: 'Change status',
      subtitle: `${p.first_name} ${p.last_name} · currently ${STATUS_LABELS[p.status]}`,
      body: `<div class="field"><label>New status</label><select id="newStatus">${Object.entries(STATUS_LABELS).map(([k, l]) => `<option value="${k}" ${k === selected ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`,
      footer: `<button class="btn" data-close>Cancel</button><button class="btn btn--primary" id="saveStatus">Save</button>`,
    });
    modal.querySelector('[data-close]').onclick = closeModal;
    modal.querySelector('#saveStatus').onclick = (e) => withLoading(e.currentTarget, async () => {
      const s = modal.querySelector('#newStatus').value;
      try { await api.setPersonStatus(p.id, s); closeModal(); toast(`Status updated to ${STATUS_LABELS[s]}.`); renderPerson({ main }, id); }
      catch (err) { toast(err.message, 'error'); }
    });
  }


}
