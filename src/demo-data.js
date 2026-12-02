import { transaction, allocateId, logAction } from './db.js';
import { httpError } from './domain.js';
import { demoNetworkMembersEnabled } from './demo-network-members.js';
import { demoNameAllocator } from './demo-member-names.js';
import { currentInstant, manilaDateKey } from './service-cycle.js';

export async function demoStatus(client) {
 const { rows: [counts] } = await client.query(`SELECT count(*) FILTER (WHERE is_demo)::int AS people,
  count(*) FILTER (WHERE NOT is_demo)::int AS real_people FROM people`);
 const enabled = demoNetworkMembersEnabled();
 return { ...counts, loaded: counts.people > 0, enabled,
  can_load: enabled && counts.real_people === 0 && counts.people === 0,
  reason: !enabled ? 'Demo tools require an isolated local database with LOCAL_DEMO=true, outside production.' : counts.real_people ? 'Demo data cannot be mixed with real people.' : null };
}

// All writes use the same advisory lock as normal application writes. The real
// record check belongs INSIDE this transaction, not in a racy HTTP preflight.
export async function demoOperation(method, actor) {
 const write = method !== 'demoStatus';
 if (write && !demoNetworkMembersEnabled()) throw httpError(403, 'Demo tools require an isolated local database, outside production.');
 return transaction(async client => {
  const status = await demoStatus(client);
  if (!write) return status;
  if (method === 'demoRemove') {
   const { rowCount } = await client.query('DELETE FROM people WHERE is_demo=true');
   await logAction(client, actor, 'people', null, 'demo_remove', { removed: rowCount });
   return { ...await demoStatus(client), message: 'Demo data removed.' };
  }
  if (method !== 'demoLoad') throw httpError(400, 'Unknown demo operation.');
  if (status.real_people) throw httpError(409, 'Do not mix demo data with real records.');
  if (status.loaded) return { ...status, message: 'Demo data is already loaded.' };
  const sunday = new Date(manilaDateKey(currentInstant()) + 'T12:00:00Z');
  sunday.setUTCDate(sunday.getUTCDate() - sunday.getUTCDay());
  const sundays = Array.from({ length: 10 }, (_, i) => {
   const date = new Date(sunday); date.setUTCDate(date.getUTCDate() - (9-i)*7);
   return date.toISOString().slice(0, 10);
  });
  const nextName = demoNameAllocator();
  for (let i=0; i<24; i++) {
   const id = await allocateId(client, 'people');
   const registrationId = await allocateId(client, 'vip_registrations');
   const { first, last } = nextName(i%2 ? 'girls' : 'boys');
   const joined = i%10;
   await client.query(`INSERT INTO people(id,person_code,first_name,last_name,full_name,sex,status,date_registered,date_first_attended,notes,is_demo)
    VALUES($1,$2,$3,$4,$5,$6,'first_timer',$7,$7,'FICTIONAL DEMO DATA — not a real person',true)`,
    [id, 'DEMO-'+id, first, last, first+' '+last, i%2 ? 'female' : 'male', sundays[joined]]);
   await client.query(`INSERT INTO vip_registrations(id,person_id,full_name,review_status,service_date)
    VALUES($1,$2,$3,'reviewed',$4)`, [registrationId,id,first+' '+last,sundays[joined]]);
   for (const date of sundays.slice(joined)) {
    const checkinId = await allocateId(client, 'vip_checkins');
    await client.query(`INSERT INTO vip_checkins(id,registration_id,date_key,status,validated_at)
     VALUES($1,$2,$3,'valid',now())`, [checkinId,registrationId,date]);
   }
  }
  await logAction(client, actor, 'people', null, 'demo_load', { people: 24 });
  return { ...await demoStatus(client), message: '24 fictional people and their VIP check-ins loaded.' };
 }, { write });
}
