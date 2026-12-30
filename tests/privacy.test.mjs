// The weekly personal data report (spec, Data): every comment author is reported; a closed
// account's comments keep their text and lose the account ID; an account no comment names any
// more stops being kept. Failures are counted and fail the run so Forge shows them.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './support/app.mjs';
import { memoryEntities } from './support/entities.mjs';

const { createPrivacyReport } = await import('../src/privacy.ts');
const { createStore } = await import('../src/integration.ts');

const day = 86_400_000;

async function setup(options = {}) {
  let t = Date.parse('2026-12-01T00:00:00Z');
  const clock = { now: () => t, advance: (ms) => (t += ms) };
  const storage = memoryEntities(options);
  const a = app({ storage, now: clock.now });
  const internal = a.site.group('internal', ['alice', 'bob', 'root']);
  a.site.siteAdmin('root');
  a.site.content('100', { viewers: ['alice', 'bob'] });
  await a.ok('root', 'saveGroups', { payload: { groupIds: [internal], rev: 0 } });
  const store = createStore({ ...storage, now: clock.now });
  return { ...a, clock, store };
}
const report = (store, reported) =>
  createPrivacyReport({
    store,
    privacy: { reportPersonalData: async (accounts) => reported(accounts) },
  })();

test('a closed account keeps its comments, as a former user', async () => {
  const a = await setup();
  await a.ok('alice', 'add', { payload: { text: 'From alice' } });
  a.clock.advance(1000);
  await a.ok('bob', 'add', { payload: { text: 'From bob' } });
  a.storage.settle();
  const sent = [];
  await report(a.store, (accounts) => {
    sent.push(...accounts.map((x) => x.accountId));
    return [{ accountId: 'alice', status: 'closed' }];
  });
  // The administrator who saved the list is reported too.
  assert.deepEqual(sent.sort(), ['alice', 'bob', 'root']);
  a.storage.settle();
  const seen = (await a.ok('bob', 'list')).comments.map((c) => [c.author, c.text]);
  assert.deepEqual(seen, [
    [null, 'From alice'],
    ['bob', 'From bob'],
  ]);
  assert.deepEqual(a.storage.keys('account').sort(), ['bob', 'root']);
  assert.deepEqual(
    a.storage
      .values('comment')
      .map((c) => c.author)
      .sort(),
    ['bob', 'former'],
  );
});

test('an account whose comments were all deleted is forgotten after a day', async () => {
  const a = await setup();
  const c = await a.ok('alice', 'add', { payload: { text: 'Soon gone' } });
  await a.ok('alice', 'remove', { payload: { id: c.id, rev: c.rev } });
  a.storage.settle();
  await report(a.store, () => []);
  assert.deepEqual(a.storage.keys('account').sort(), ['alice', 'root']);
  a.clock.advance(day);
  await report(a.store, () => []);
  // The site's list still names root as the one who changed it.
  assert.deepEqual(a.storage.keys('account'), ['root']);
});

test('a refused report fails the run with counts only, and next week tries again', async () => {
  const a = await setup();
  await a.ok('alice', 'add', { payload: { text: 'x' } });
  a.storage.settle();
  await assert.rejects(
    report(a.store, () => {
      throw Error('PRIVATE upstream detail');
    }),
    (error) =>
      /1 of 1 report requests failed/.test(error.message) && !/PRIVATE/.test(error.message),
  );
  assert.deepEqual(a.storage.keys('account').sort(), ['alice', 'root']);
});

test('a new comment refreshes a registration older than an hour, well before it can be forgotten', async () => {
  const a = await setup();
  await a.ok('alice', 'add', { payload: { text: 'one' } });
  a.clock.advance(2 * 3_600_000);
  await a.ok('alice', 'add', { payload: { text: 'two' } });
  assert.deepEqual(
    a.storage
      .values('account')
      .filter((x) => x.accountId === 'alice')
      .map((x) => x.since),
    [new Date(a.clock.now()).toISOString()],
  );
});

test('a closed account is erased in one run even while the index still lists its old rows', async () => {
  const a = await setup({ lag: 1 });
  await a.ok('alice', 'add', { payload: { text: 'one' } });
  a.storage.settle();
  await report(a.store, () => [{ accountId: 'alice', status: 'closed' }]);
  assert.deepEqual(
    a.storage.values('comment').map((c) => c.author),
    ['former'],
  );
  assert.deepEqual(a.storage.keys('account'), ['root']);
});

test('a full page of stale index rows is not taken as finished: the account stays to be erased', async () => {
  // 150 comments, and an index 100 writes behind: the second read returns the first 100 again.
  const a = await setup({ lag: 100 });
  for (let i = 0; i < 150; i++) {
    a.clock.advance(1000);
    await a.ok('alice', 'add', { payload: { text: `c${i}` } });
  }
  a.storage.settle();
  const closed = () => [{ accountId: 'alice', status: 'closed' }];
  await report(a.store, closed).catch(() => {});
  const named = () => a.storage.values('comment').filter((c) => c.author === 'alice').length;
  // Unfinished, the registration stays, so the next run carries on.
  if (named()) assert.deepEqual(a.storage.keys('account').sort(), ['alice', 'root']);
  a.storage.settle();
  await report(a.store, closed);
  assert.equal(named(), 0);
  assert.deepEqual(a.storage.keys('account'), ['root']);
});

test('a closed account that changed a group list is shown there as a former user', async () => {
  const a = await setup();
  a.site.space('42', { admins: ['alice', 'root'] });
  const space = await a.ok('alice', 'saveGroups', {
    module: 'space',
    payload: { groupIds: [a.storage.values('access')[0].groups[0].id], rev: 0 },
  });
  a.storage.settle();
  await report(a.store, () => [{ accountId: 'alice', status: 'closed' }]);
  a.storage.settle();
  const view = await a.ok('root', 'settings', { module: 'space' });
  assert.equal(view.changed.by, null);
  // The revision stays, so a settings window opened before the erasure still saves.
  assert.equal(view.rev, space.rev);
  assert.ok(!JSON.stringify(a.storage.values('access')).includes('alice'));
  assert.deepEqual(a.storage.keys('account'), ['root']);
});

test('someone who only changed a group list is kept while a list names them, then forgotten', async () => {
  const a = await setup();
  a.storage.settle();
  a.clock.advance(day);
  await report(a.store, () => []);
  assert.deepEqual(a.storage.keys('account'), ['root']);
  // Another administrator changes the list: root is named nowhere any more.
  a.site.siteAdmin('bob');
  await a.ok('bob', 'saveGroups', { payload: { groupIds: [], rev: 1 } });
  a.storage.settle();
  a.clock.advance(day);
  await report(a.store, () => []);
  assert.deepEqual(a.storage.keys('account'), ['bob']);
});

/** Alice, a space administrator in the list in force, saves the space's list; returns its key. */
async function aliceSavesSpace(a) {
  a.site.space('42', { admins: ['alice', 'root'] });
  const group = a.storage.values('access')[0].groups[0].id;
  await a.ok('alice', 'saveGroups', { module: 'space', payload: { groupIds: [group], rev: 0 } });
  a.storage.settle();
  return { key: 'space-42', group };
}

test('a list saved again by someone else during the erasure counts as erased, keeping their name', async () => {
  const a = await setup();
  const { group } = await aliceSavesSpace(a);
  a.storage.beforeExecute(async () => {
    await a.ok('root', 'saveGroups', { module: 'space', payload: { groupIds: [group], rev: 1 } });
  });
  await report(a.store, () => [{ accountId: 'alice', status: 'closed' }]);
  const [space] = a.storage.values('access').filter((l) => l.rev === 2);
  assert.equal(space.changedBy, 'root');
  assert.ok(!a.storage.keys('account').includes('alice'));
});

test('storage failing while a list is erased keeps the account for next week', async () => {
  const a = await setup();
  await aliceSavesSpace(a);
  a.storage.failWhen(({ call, entity }) => entity === 'access' && call === 'transact');
  await assert.rejects(
    report(a.store, () => [{ accountId: 'alice', status: 'closed' }]),
    /1 of 1 closed accounts not yet erased/,
  );
  a.storage.failWhen();
  assert.ok(a.storage.keys('account').includes('alice'));
  assert.ok(a.storage.values('access').some((l) => l.changedBy === 'alice'));
  await report(a.store, () => [{ accountId: 'alice', status: 'closed' }]);
  assert.ok(!a.storage.values('access').some((l) => l.changedBy === 'alice'));
  assert.ok(!a.storage.keys('account').includes('alice'));
});

test('a list erased while the index still names the account is not erased twice, and finishes', async () => {
  const a = await setup({ lag: 1 });
  await aliceSavesSpace(a);
  await report(a.store, () => [{ accountId: 'alice', status: 'closed' }]);
  assert.deepEqual(
    a.storage
      .values('access')
      .map((l) => l.changedBy)
      .sort(),
    ['former', 'root'],
  );
  assert.ok(!a.storage.keys('account').includes('alice'));
});

test('a stale index row never renames the administrator who saved the list since', async () => {
  const a = await setup({ lag: 5 });
  const { group } = await aliceSavesSpace(a);
  // Root saves the space's list; the index still lists it under alice.
  await a.ok('root', 'saveGroups', { module: 'space', payload: { groupIds: [group], rev: 1 } });
  await report(a.store, () => [{ accountId: 'alice', status: 'closed' }]).catch(() => {});
  assert.deepEqual(
    a.storage
      .values('access')
      .map((l) => l.changedBy)
      .sort(),
    ['root', 'root'],
  );
});

test('only an account this request reported is erased, whatever else the answer names', async () => {
  const a = await setup();
  await a.ok('alice', 'add', { payload: { text: 'From alice' } });
  // A comment whose author has no registration, so is never reported.
  const [stored] = a.storage.values('comment');
  const other = '00000000-0000-4000-8000-00000000abcd';
  a.storage.setRaw(other, { ...stored, id: other, author: 'ghost' }, 'comment');
  a.storage.settle();
  const sent = [];
  await report(a.store, (accounts) => {
    sent.push(...accounts.map((x) => x.accountId));
    return [
      { accountId: 'ghost', status: 'closed' },
      { accountId: 'former', status: 'closed' },
    ];
  });
  assert.deepEqual(sent.sort(), ['alice', 'root']);
  assert.deepEqual(
    a.storage
      .values('comment')
      .map((c) => c.author)
      .sort(),
    ['alice', 'ghost'],
  );
  assert.deepEqual(a.storage.keys('account').sort(), ['alice', 'root']);
});

/** `count` more registered accounts, each a day old and named by one comment so it is kept. */
function register(a, count) {
  const since = new Date(a.clock.now() - 2 * day).toISOString();
  const [list] = a.storage.values('access');
  for (let i = 0; i < count; i++) {
    const accountId = `acc-${String(i).padStart(3, '0')}`;
    a.storage.setRaw(accountId, { accountId, since }, 'account');
    // A list each of them saved last keeps the registration from being forgotten.
    a.storage.setRaw(`space-${1000 + i}`, { ...list, changedBy: accountId }, 'access');
  }
  a.storage.settle();
}
/** Atlassian's answer to a report it throttles: the response itself, as @forge/api rejects with. */
const throttled = (retryAfter) => ({
  status: 429,
  headers: { get: (name) => (name.toLowerCase() === 'retry-after' ? retryAfter : null) },
});
/** Runs the report with a clock the waits move; `answers(accounts, n)` answers the n-th request. */
async function throttledRun(a, answers) {
  const sent = [];
  const waits = [];
  const run = createPrivacyReport({
    store: a.store,
    privacy: {
      reportPersonalData: async (accounts) => {
        sent.push(accounts.map((x) => x.accountId));
        return answers(accounts, sent.length);
      },
    },
    now: a.clock.now,
    sleep: async (ms) => {
      waits.push(ms);
      a.clock.advance(ms);
    },
  });
  let error;
  await run().catch((e) => (error = e));
  return { sent, waits, error };
}

test('accounts are reported 90 a request, the most Atlassian takes: never a 90 and a 10', async () => {
  const a = await setup();
  register(a, 199);
  const sizes = [];
  await report(a.store, (accounts) => {
    sizes.push(accounts.length);
    return [];
  });
  // 199 and the administrator who saved the site's list.
  assert.deepEqual(sizes, [90, 90, 20]);
  assert.equal(a.storage.keys('account').length, 200);
});

test('a throttled request waits as long as Atlassian asks, once, and the report then finishes', async () => {
  const a = await setup();
  register(a, 120);
  const { sent, waits, error } = await throttledRun(a, (accounts, n) => {
    if (n === 2) throw throttled('30');
    return n === 1 ? [{ accountId: accounts[0].accountId, status: 'closed' }] : [];
  });
  assert.equal(error, undefined);
  assert.deepEqual(waits, [30_000]);
  // The second request was sent again, the same accounts, after the wait.
  assert.deepEqual(
    sent.map((s) => s.length),
    [90, 31, 31],
  );
  assert.deepEqual(sent[1], sent[2]);
  assert.ok(!a.storage.keys('account').includes(sent[0][0]));
});

test('throttled with no wait named, a wait the run has no time for, or twice: the report stops and the rest waits for next week', async () => {
  for (const [retryAfter, waited] of [
    [null, []],
    ['soon', []],
    ['0', []],
    ['3600', []],
    ['30', [30_000]],
  ]) {
    const a = await setup();
    register(a, 250);
    const { sent, waits, error } = await throttledRun(a, (accounts, n) => {
      if (n >= 2) throw throttled(retryAfter);
      return [{ accountId: accounts[0].accountId, status: 'closed' }];
    });
    assert.deepEqual(waits, waited, String(retryAfter));
    // Nothing after the throttled request: not its accounts again, not the page after it.
    assert.deepEqual(
      sent.map((s) => s.length),
      waited.length ? [90, 90, 90] : [90, 90],
      String(retryAfter),
    );
    // What was reported before is still finished: the closed account is erased.
    assert.ok(!a.storage.keys('account').includes(sent[0][0]));
    assert.equal(a.storage.keys('account').length, 250);
    assert.match(
      error.message,
      /^Personal data report: Atlassian limited the report's rate, so it stopped early\. Next week's run continues\.$/,
    );
  }
});

test('waits never add up to more than the run can spare', async () => {
  const a = await setup();
  register(a, 900);
  // Every request is throttled once, each asking for four minutes.
  const asked = new Set();
  const { waits, error } = await throttledRun(a, (accounts) => {
    const key = accounts[0].accountId;
    if (asked.has(key)) return [];
    asked.add(key);
    throw throttled('240');
  });
  assert.deepEqual(waits, [240_000, 240_000]);
  assert.match(error.message, /stopped early/);
});

test('an account Atlassian answers as updated, not closed, keeps its comments and its name', async () => {
  const a = await setup();
  await a.ok('alice', 'add', { payload: { text: 'From alice' } });
  a.storage.settle();
  await report(a.store, () => [
    { accountId: 'alice', status: 'updated' },
    { accountId: 'root', status: 'updated' },
  ]);
  a.storage.settle();
  assert.deepEqual(
    a.storage.values('comment').map((c) => c.author),
    ['alice'],
  );
  assert.deepEqual(
    a.storage.values('access').map((list) => list.changedBy),
    ['root'],
  );
  assert.deepEqual(a.storage.keys('account').sort(), ['alice', 'root']);
});

test('a slow run stops each part in time, within the fifteen minutes Forge gives it, and the rest waits for next week', async () => {
  const a = await setup();
  register(a, 900);
  const minute = 60_000;
  const erased = [];
  let checked = 0;
  // Each request takes 100 seconds, each erasure a minute and each check half of one.
  const slow = {
    ...a.store,
    erase: async (accountId) => {
      a.clock.advance(minute);
      erased.push(accountId);
      return a.store.erase(accountId);
    },
    forget: async (account) => {
      a.clock.advance(minute / 2);
      checked++;
      return a.store.forget(account);
    },
  };
  const started = a.clock.now();
  const sent = [];
  let error;
  await createPrivacyReport({
    store: slow,
    privacy: {
      reportPersonalData: async (accounts) => {
        sent.push(accounts.length);
        a.clock.advance(100_000);
        return [{ accountId: accounts[0].accountId, status: 'closed' }];
      },
    },
    now: a.clock.now,
    sleep: async () => assert.fail('no wait was asked for'),
  })().catch((e) => (error = e));
  // The report starts no request after its first ten minutes, erasures none after 13 and checks
  // none after 14: the run ends inside its 15.
  assert.equal(sent.length, 6);
  assert.equal(erased.length, 3);
  assert.equal(checked, 2);
  assert.ok(a.clock.now() - started <= 15 * minute);
  assert.equal(
    error.message,
    "Personal data report: the run ran out of time, so the report stopped early; 3 of 6 closed accounts not yet erased; 532 unused accounts not checked. Next week's run continues.",
  );
});
