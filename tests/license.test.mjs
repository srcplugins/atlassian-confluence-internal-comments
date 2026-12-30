// Every resolver runs only for a licensed installation, and checks the license before any read or
// write (spec, Features: paid app).
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './support/app.mjs';
import { licenseStates } from './support/license-states.mjs';

const refusal =
  /^Internal Comments for Confluence has no active subscription on this site\. A site administrator can subscribe in Atlassian Administration\.$/;
const calls = [
  ['list', {}],
  ['add', { payload: { text: 'x' } }],
  ['edit', { payload: { id: '00000000-0000-4000-8000-000000000001', rev: 1, text: 'x' } }],
  ['remove', { payload: { id: '00000000-0000-4000-8000-000000000001', rev: 1 } }],
  ['settings', {}],
  ['findGroups', { payload: { query: 'staff' } }],
  ['saveGroups', { payload: { groupIds: [], rev: 0 } }],
  ['settings', { module: 'space' }],
];

test('each resolver runs only under an active license, and checks before it reads', async () => {
  for (const [state, license, allowed] of licenseStates) {
    const a = app({ appContext: () => structuredClone(license) });
    a.site.content('100', { viewers: ['u'] });
    for (const [name, options] of calls) {
      const result = await a.call('u', name, options);
      if (allowed) assert.doesNotMatch(String(result.error), refusal, `${state} ${name}`);
      else {
        assert.equal(result.ok, false, `${state} ${name}`);
        assert.match(result.error, refusal, `${state} ${name}`);
      }
    }
    if (!allowed) {
      assert.deepEqual(a.site.calls, [], state);
      assert.deepEqual(a.storage.calls, [], state);
    }
  }
});
