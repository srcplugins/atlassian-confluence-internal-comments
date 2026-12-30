// The Confluence adapter at the SDK boundary: every read goes as the user, with the exact path the
// spec's Verified APIs name, and each failure becomes its own outcome. Also the UI's envelope
// readers, and that every resolver has a UI caller.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confluenceContract } from './support/confluence-contract.mjs';
import { assertEnvelopeReader, assertResolversCalled } from './support/contracts.mjs';
import { memoryEntities } from './support/entities.mjs';

const { createConfluence } = await import('../src/integration.ts');
const { registerResolvers } = await import('../src/resolvers.ts');
const { readThread, readComment, readRemoved, readSettings, readGroups } =
  await import('../src/client.ts');

const group = '00000000-0000-4000-8000-000000000001';
const get = (path) => ({
  actor: 'asUser',
  path,
  method: 'GET',
  headers: { Accept: 'application/json' },
});
const resolversOver = (sdk, appContext = () => ({ environmentType: 'DEVELOPMENT' })) => {
  const storage = memoryEntities();
  return registerResolvers({
    ...sdk,
    kvs: storage.kvs,
    Sort: storage.Sort,
    Filter: storage.Filter,
    FilterConditions: storage.FilterConditions,
    appContext,
  });
};

test('each read goes as the user to the documented path', async () => {
  const sdk = confluenceContract(
    { body: { id: '100', spaceId: '42', status: 'current' } },
    { body: { id: '200', spaceId: '42', status: 'current' } },
    { body: { results: [{ id: group, name: 'staff' }], _links: {} } },
    { body: { operations: [{ operation: 'administer', targetType: 'space' }] } },
    { body: { operations: [{ operation: 'use', targetType: 'application' }] } },
    { body: { id: group, name: 'staff' } },
    { body: { results: [{ id: group, name: 'staff' }] } },
  );
  const confluence = createConfluence(sdk);
  assert.deepEqual(await confluence.content('page', '100'), {
    id: '100',
    spaceId: '42',
    status: 'current',
  });
  await confluence.content('blogpost', '200');
  assert.equal(await confluence.inAnyGroup('5b10:a/b', new Set([group])), true);
  assert.equal(await confluence.administersSpace('42'), true);
  assert.equal(await confluence.administersSite(), false);
  assert.deepEqual(await confluence.group(group), { id: group, name: 'staff' });
  assert.deepEqual(await confluence.findGroups('st&aff'), [{ id: group, name: 'staff' }]);
  assert.deepEqual(sdk.calls, [
    get('/wiki/api/v2/pages/100'),
    get('/wiki/api/v2/blogposts/200'),
    get('/wiki/rest/api/user/memberof?accountId=5b10%3Aa%2Fb&start=0&limit=200'),
    get('/wiki/api/v2/spaces/42/operations'),
    get('/wiki/rest/api/user/current?expand=operations'),
    get(`/wiki/rest/api/group/by-id?id=${group}`),
    get('/wiki/rest/api/group/picker?query=st%26aff&limit=20'),
  ]);
  sdk.assertDrained();
});

test('a membership list with a next link is read on, from the next start', async () => {
  const sdk = confluenceContract(
    { body: { results: [{ id: 'a' }], _links: { next: '/x' } } },
    { body: { results: [{ id: 'b' }], _links: {} } },
  );
  assert.equal(await createConfluence(sdk).inAnyGroup('u', new Set(['b'])), true);
  assert.equal(sdk.calls[1].path, '/wiki/rest/api/user/memberof?accountId=u&start=1&limit=200');
});

test('a membership read stops at the first group found, and says no only at the end of the list', async () => {
  const found = confluenceContract({ body: { results: [{ id: 'a' }], _links: { next: '/x' } } });
  assert.equal(await createConfluence(found).inAnyGroup('u', new Set(['a'])), true);
  found.assertDrained();
  const absent = confluenceContract(
    { body: { results: [{ id: 'a' }], _links: { next: '/x' } } },
    { body: { results: [{ id: 'b' }] } },
  );
  assert.equal(await createConfluence(absent).inAnyGroup('u', new Set(['c'])), false);
  absent.assertDrained();
  // A page with a malformed row is unreadable as a whole, even beside a group that is on the list.
  const broken = confluenceContract({ body: { results: [{ id: 'a' }, { name: 'no id' }] } });
  await assert.rejects(createConfluence(broken).inAnyGroup('u', new Set(['a'])), /unreadable data/);
});

test('an empty membership page that still links on is unreadable, not complete', async () => {
  const sdk = confluenceContract({ body: { results: [], _links: { next: '/x' } } });
  await assert.rejects(createConfluence(sdk).inAnyGroup('u', new Set(['a'])), /unreadable data/);
});

const refused = /^Confluence refused the request \(HTTP \d+\)\. Check your Confluence access\.$/;
test('each failure is its own outcome, without raw details', async () => {
  for (const [response, expected] of [
    [{ status: 401 }, refused],
    [{ status: 403 }, refused],
    [{ status: 404 }, refused],
    [{ status: 429 }, /^Confluence is busy \(HTTP 429\)\. Try again later\.$/],
    [{ status: 503 }, /^Confluence is unavailable \(HTTP 503\)\. Try again later\.$/],
    [{ invalidJson: true }, /^Confluence returned unreadable data\.$/],
    [Error('PRIVATE'), /^Confluence connection failed\. Try again\.$/],
    [{ body: null }, /^Confluence returned unreadable data\.$/],
    [{ body: { id: '101', spaceId: '42', status: 'current' } }, /unreadable data/],
    [{ body: { id: '100', spaceId: 'x', status: 'current' } }, /unreadable data/],
  ]) {
    const sdk = confluenceContract(response);
    await assert.rejects(createConfluence(sdk).content('page', '100'), (e) =>
      expected.test(e.message),
    );
    sdk.assertDrained();
  }
  for (const body of [{}, { results: [{ name: 'no id' }] }, { results: 'x' }]) {
    const sdk = confluenceContract({ body });
    await assert.rejects(createConfluence(sdk).inAnyGroup('u', new Set(['a'])), /unreadable data/);
  }
  for (const body of [{}, { operations: 'administer' }]) {
    const sdk = confluenceContract({ body });
    await assert.rejects(createConfluence(sdk).administersSite(), /unreadable data/);
  }
});

test("Forge's missing-access error leaves the resolver so Forge can prompt for access", async () => {
  const consent = Object.assign(new Error('Authentication Required'), {
    name: 'NEEDS_AUTHENTICATION_ERR',
  });
  const sdk = confluenceContract(consent);
  await assert.rejects(
    resolversOver(sdk).list({
      context: {
        accountId: 'u',
        extension: { type: 'confluence:contentBylineItem', content: { id: '100', type: 'page' } },
      },
    }),
    (error) => error === consent,
  );
});

test('the UI reads only well-formed envelopes', () => {
  const comment = {
    id: 'c1',
    author: 'u',
    createdAt: '2026-12-12T10:00:00.000Z',
    editedAt: null,
    text: 'Hello',
    rev: 1,
    mine: true,
  };
  assertEnvelopeReader(readComment, comment, { text: '' });
  assertEnvelopeReader(readComment, { ...comment, author: null }, { mine: 'yes' });
  assertEnvelopeReader(readThread, { comments: [comment], cursor: null }, { cursor: 5 });
  assert.throws(() =>
    readThread({ ok: true, value: { comments: [{ ...comment, rev: -1 }], cursor: null } }),
  );
  assertEnvelopeReader(readRemoved, { id: 'c1' }, { id: '' });
  const settings = {
    scope: 'space',
    groups: [{ id: group, name: 'staff' }],
    rev: 1,
    siteGroups: [],
    changed: { by: 'acc-1', at: '2026-12-01T09:30:00.000Z' },
  };
  assertEnvelopeReader(readSettings, settings, { scope: 'page' });
  assert.throws(() => readSettings({ ok: true, value: { ...settings, groups: [{ id: group }] } }));
  for (const changed of [undefined, {}, { by: 'acc-1' }, { by: '', at: settings.changed.at }])
    assert.throws(() => readSettings({ ok: true, value: { ...settings, changed } }));
  for (const changed of [null, { by: null, at: settings.changed.at }])
    assert.deepEqual(readSettings({ ok: true, value: { ...settings, changed } }).changed, changed);
  assertEnvelopeReader(readGroups, { groups: [{ id: group, name: 'staff' }] }, { groups: 'staff' });
});

test('every resolver has a UI caller', () => {
  assertResolversCalled(
    Object.keys(resolversOver(confluenceContract())),
    ['byline.tsx', 'settings.tsx'].map((f) =>
      readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8'),
    ),
  );
});
