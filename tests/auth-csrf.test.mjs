import test from 'node:test';
import assert from 'node:assert/strict';
import { checkCsrf } from '../src/auth.js';

test('staff CSRF requires a nonempty token bound to the verified actor', () => {
 const actor = { csrf_token: 'session-secret' };
 const request = (user, token, currentActor = actor) => ({ user, actor: currentActor, get: () => token });
 assert.doesNotThrow(() => checkCsrf(request(actor, 'session-secret')));
 for (const req of [
  request(actor, undefined),
  request(actor, ''),
  request(actor, 'wrong-secret'),
  request(undefined, undefined, undefined),
  request({ csrf_token: '' }, undefined),
  request({ csrf_token: 'session-secret' }, 'session-secret'),
 ]) assert.throws(() => checkCsrf(req), error => error.status === 403);
});
