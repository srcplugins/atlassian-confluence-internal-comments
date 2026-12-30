// The deployed entry point, src/index.ts, with the real @forge/resolver dispatch, @forge/api and
// @forge/kvs over a fake Forge runtime. It pins what the other tests cannot, because they inject
// `appContext` and the SDK doubles: that each manifest handler exists, that the license checked is
// the one Forge reports for the invocation, and that reads leave as the user with the exact path.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { licenseStates } from './support/license-states.mjs';
import { runtime } from './support/forge-entry.mjs';

const manifest = parse(readFileSync(new URL('../manifest.yml', import.meta.url), 'utf8'));
const licensed = { environmentType: 'PRODUCTION', license: { active: true } };
const refusal = /has no active subscription on this site/;
// What Forge hands the function for the byline's `invoke('list')` on page 100.
const invocation = {
  call: { functionKey: 'list', payload: {} },
  context: {
    extension: { type: 'confluence:contentBylineItem', content: { id: '100', type: 'page' } },
  },
};
const signedIn = { principal: { accountId: 'synthetic-user' } };

runtime(licensed);
const entry = await import('../src/index.ts');

test('every manifest function names an export of src/index.ts', () => {
  for (const fn of manifest.modules.function) {
    const [file, name] = fn.handler.split('.');
    assert.equal(file, 'index', fn.key);
    assert.equal(typeof entry[name], 'function', `src/index.ts exports no ${name}`);
  }
});

test('the byline reads the page as the user first, under the license Forge reports', async () => {
  for (const [state, app, allowed] of licenseStates) {
    // A page the user can't view: refused after the one read.
    const requests = runtime(app, { status: 404, body: {} });
    const result = await entry.handler(structuredClone(invocation), signedIn);
    assert.equal(result.ok, false, state);
    if (allowed) {
      assert.equal(result.error, "You can't see internal comments on this page.", state);
      assert.deepEqual(
        requests,
        [{ provider: 'user', remote: 'confluence', path: '/wiki/api/v2/pages/100', method: 'GET' }],
        state,
      );
    } else {
      assert.match(result.error, refusal, state);
      assert.deepEqual(requests, [], state);
    }
  }
});

test('the weekly report runs with or without a license, reading stored accounts as the app', async () => {
  for (const [state, app] of licenseStates) {
    const requests = runtime(app, (request) =>
      request.path.endsWith('/query') ? { status: 200, body: { data: [] } } : undefined,
    );
    await entry.privacyReport();
    assert.ok(requests.length >= 1, state);
    assert.ok(
      requests.every((r) => r.provider !== 'user'),
      state,
    );
  }
});
