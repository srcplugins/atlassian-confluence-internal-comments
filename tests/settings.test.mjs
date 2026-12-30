// The settings resolvers (spec, Features, Threat model "Someone changes the group list"):
// Confluence administrators set the site's groups, space administrators their space's, each
// checked with Confluence on every call; each group is checked to exist before it is stored.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './support/app.mjs';

const notSiteAdmin = 'Only Confluence administrators can change these settings.';
const notSpaceAdmin = 'Only space administrators can change these settings.';
const notInternal =
  "Only Confluence administrators, or space administrators who can read this space's internal comments, can change its groups.";

const endsAccess =
  "This save would end your own access. After it, no group that applies in this space would let you in, and you aren't a Confluence administrator, so you could no longer read internal comments here or change these settings. A Confluence administrator, or a space administrator who still has access here, could change them back.";

// Every save in these tests happens at this moment.
const now = Date.parse('2026-12-01T09:30:00Z');
const at = () => new Date(now).toISOString();

function setup() {
  const a = app({ now: () => now });
  const staff = a.site.group('staff', ['alice', 'spaceadmin']);
  const legal = a.site.group('legal-team', ['bob']);
  a.site.siteAdmin('root');
  a.site.space('42', { admins: ['spaceadmin'] });
  return { ...a, staff, legal };
}

test('a Confluence administrator finds groups, saves the site list and reads it back', async () => {
  const a = setup();
  assert.deepEqual(await a.ok('root', 'settings'), {
    scope: 'site',
    groups: [],
    rev: 0,
    siteGroups: [],
    changed: null,
  });
  assert.deepEqual(await a.ok('root', 'findGroups', { payload: { query: 'LEG' } }), {
    groups: [{ id: a.legal, name: 'legal-team' }],
  });
  const saved = await a.ok('root', 'saveGroups', {
    payload: { groupIds: [a.staff, a.legal], rev: 0 },
  });
  assert.deepEqual(saved.groups, [
    { id: a.staff, name: 'staff' },
    { id: a.legal, name: 'legal-team' },
  ]);
  assert.equal(saved.rev, 1);
  const again = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 1 } });
  assert.deepEqual(again.groups, [{ id: a.legal, name: 'legal-team' }]);
  assert.equal(again.rev, 2);
});

test('only Confluence administrators reach the site settings, whatever they send', async () => {
  const a = setup();
  for (const [name, payload] of [
    ['settings', {}],
    ['findGroups', { query: 'staff' }],
    ['saveGroups', { groupIds: [a.staff], rev: 0 }],
  ]) {
    assert.equal(await a.error('alice', name, { payload }), notSiteAdmin, name);
    // A space administrator isn't a Confluence administrator.
    assert.equal(await a.error('spaceadmin', name, { payload }), notSiteAdmin, name);
  }
  assert.equal((await a.ok('root', 'settings')).groups.length, 0);
  // Confluence refusing the administrator check is a refusal with the site's own message.
  a.site.fault(({ path }) =>
    path.startsWith('/wiki/rest/api/user/current') ? { status: 403 } : undefined,
  );
  assert.equal(await a.error('root', 'settings'), notSiteAdmin);
});

test("a space administrator sets the space's own list and sees the site's", async () => {
  const a = setup();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  const space = { module: 'space', spaceId: '42' };
  assert.deepEqual(await a.ok('spaceadmin', 'settings', space), {
    scope: 'space',
    groups: [],
    rev: 0,
    siteGroups: [{ id: a.staff, name: 'staff' }],
    changed: null,
  });
  const saved = await a.ok('spaceadmin', 'saveGroups', {
    ...space,
    payload: { groupIds: [a.legal, a.staff], rev: 0 },
  });
  assert.deepEqual(saved.groups, [
    { id: a.legal, name: 'legal-team' },
    { id: a.staff, name: 'staff' },
  ]);
  // The site list is unchanged.
  assert.deepEqual((await a.ok('root', 'settings')).groups, [{ id: a.staff, name: 'staff' }]);
  // An empty list returns the space to the site's groups; its revision keeps counting.
  const cleared = await a.ok('spaceadmin', 'saveGroups', {
    ...space,
    payload: { groupIds: [], rev: saved.rev },
  });
  assert.deepEqual([cleared.groups, cleared.rev], [[], 2]);
});

test("a space with its own list answers no site groups: they don't apply there", async () => {
  const a = setup();
  const execs = a.site.group('execs-only', ['ceo']);
  await a.ok('root', 'saveGroups', { payload: { groupIds: [execs], rev: 0 } });
  a.site.space('42', { admins: ['spaceadmin', 'root'] });
  const space = { module: 'space', spaceId: '42' };
  await a.ok('root', 'saveGroups', { ...space, payload: { groupIds: [a.staff], rev: 0 } });
  // The space administrator reads there through the space's list, and isn't in the site's.
  const seen = await a.ok('spaceadmin', 'settings', space);
  assert.deepEqual(seen.groups, [{ id: a.staff, name: 'staff' }]);
  assert.deepEqual(seen.siteGroups, []);
  // The answer to a save is the same view.
  const saved = await a.ok('spaceadmin', 'saveGroups', {
    ...space,
    payload: { groupIds: [a.staff, a.legal], rev: seen.rev },
  });
  assert.deepEqual(saved.siteGroups, []);
});

test('a group whose name is blank is not offered and not stored, and a stored one does not break the page', async () => {
  const { readSettings, readGroups } = await import('../src/client.ts');
  const a = setup();
  const blank = a.site.group('  ', ['root']);
  // The search leaves it out, so the page can read the answer.
  a.site.fault(({ path }) =>
    path.includes('group/picker')
      ? a.site.status(200, {
          results: [
            { type: 'group', id: blank, name: '  ' },
            { type: 'group', id: a.staff, name: 'staff' },
          ],
        })
      : undefined,
  );
  const found = await a.call('root', 'findGroups', { payload: { query: 's' } });
  a.site.fault(undefined);
  assert.deepEqual(readGroups(found), { groups: [{ id: a.staff, name: 'staff' }] });
  // Its ID sent directly is refused, and nothing is stored.
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.staff, blank], rev: 0 } }),
    'Confluence returned unreadable data.',
  );
  assert.deepEqual(a.storage.keys('access'), []);
  // A list that already holds one stays readable: nobody gets in through a nameless group's list
  // being unreadable, and the page loads so an administrator can remove it.
  a.storage.setRaw(
    'site',
    {
      groups: [
        { id: a.staff, name: 'staff' },
        { id: blank, name: ' ' },
      ],
      rev: 1,
      changedBy: 'root',
      changedAt: at(),
    },
    'access',
  );
  const view = readSettings(await a.call('root', 'settings'));
  // The page shows the nameless group by its ID.
  assert.deepEqual(view.groups, [
    { id: a.staff, name: 'staff' },
    { id: blank, name: blank },
  ]);
  const saved = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 1 } });
  assert.deepEqual(saved.groups, [{ id: a.staff, name: 'staff' }]);
});

test('a save that gives a space its first groups answers no site groups: they apply there no more', async () => {
  const a = setup();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  const space = { module: 'space', spaceId: '42' };
  // The site's list was read for this call, since the space had none of its own.
  assert.deepEqual((await a.ok('spaceadmin', 'settings', space)).siteGroups, [
    { id: a.staff, name: 'staff' },
  ]);
  const saved = await a.ok('spaceadmin', 'saveGroups', {
    ...space,
    payload: { groupIds: [a.legal, a.staff], rev: 0 },
  });
  assert.deepEqual(saved.siteGroups, []);
});

test("clearing a space's list answers the site's groups only to someone they let in", async () => {
  const a = setup();
  const execs = a.site.group('execs-only', ['ceo']);
  a.site.join(a.staff, 'ceo');
  await a.ok('root', 'saveGroups', { payload: { groupIds: [execs], rev: 0 } });
  a.site.space('42', { admins: ['spaceadmin', 'root', 'ceo'] });
  const space = { module: 'space', spaceId: '42' };
  const set = (who, groupIds, rev, more = {}) =>
    a.ok(who, 'saveGroups', { ...space, payload: { groupIds, rev, ...more } });
  await set('root', [a.staff], 0);
  // In the space's list, not in the site's, no Confluence administrator: the cleared space falls
  // to the site's groups, which this administrator may not see, here or on the next call.
  const cleared = await set('spaceadmin', [], 1, { confirmed: true });
  assert.deepEqual([cleared.groups, cleared.rev, cleared.siteGroups], [[], 2, []]);
  // The answer says that groups it doesn't name now apply: the page must not say nobody reads.
  assert.equal(cleared.siteHidden, true);
  assert.doesNotMatch(JSON.stringify(cleared), /execs/);
  assert.equal(await a.error('spaceadmin', 'settings', space), notInternal);
  // A space administrator the site's list lets in sees its groups, as their next call will.
  await set('root', [a.staff], 2);
  const seen = await set('ceo', [], 3);
  assert.deepEqual(seen.siteGroups, [{ id: execs, name: 'execs-only' }]);
  assert.equal(seen.siteHidden, undefined);
  assert.deepEqual((await a.ok('ceo', 'settings', space)).siteGroups, seen.siteGroups);
  // So does a Confluence administrator, in no group at all.
  await set('root', [a.staff], 4);
  assert.deepEqual((await set('root', [], 5)).siteGroups, [{ id: execs, name: 'execs-only' }]);
});

test("clearing a space's list on a site without groups hides nothing: nobody reads there", async () => {
  const a = setup();
  a.site.space('42', { admins: ['spaceadmin', 'root'] });
  const space = { module: 'space', spaceId: '42' };
  await a.ok('root', 'saveGroups', { ...space, payload: { groupIds: [a.staff], rev: 0 } });
  const cleared = await a.ok('spaceadmin', 'saveGroups', {
    ...space,
    payload: { groupIds: [], rev: 1, confirmed: true },
  });
  assert.deepEqual([cleared.groups, cleared.siteGroups, cleared.siteHidden], [[], [], undefined]);
});

// The owner's rule (spec, Features): a save that ends the saver's own access is asked about, not
// refused and not let through unasked.
function ownSpace() {
  const a = setup();
  const execs = a.site.group('execs-only', ['ceo']);
  a.site.join(a.staff, 'ceo');
  a.site.space('42', { admins: ['spaceadmin', 'root', 'ceo'] });
  const space = { module: 'space', spaceId: '42' };
  const save = (who, groupIds, rev, more = {}) =>
    a.call(who, 'saveGroups', { ...space, payload: { groupIds, rev, ...more } });
  return { ...a, execs, space, save };
}

test("a save that would end the saver's own access changes nothing until it is confirmed", async () => {
  for (const [name, siteGroups, groupIds] of [
    ["an empty list, with the site's groups not theirs", ['execs'], []],
    ['an empty list, with no groups on the site', [], []],
    ['groups they are in none of', ['execs'], ['legal']],
    ['groups they are in none of, with no groups on the site', [], ['legal']],
  ]) {
    const a = ownSpace();
    const id = { execs: a.execs, legal: a.legal };
    if (siteGroups.length)
      await a.ok('root', 'saveGroups', {
        payload: { groupIds: siteGroups.map((g) => id[g]), rev: 0 },
      });
    assert.equal((await a.save('root', [a.staff], 0)).ok, true, name);
    const ids = groupIds.map((g) => id[g]);
    // Asked: the list is as it was, and its administrator still changes it.
    const writes = a.storage.calls.length;
    assert.deepEqual(await a.save('spaceadmin', ids, 1), { ok: false, error: endsAccess }, name);
    assert.deepEqual(
      a.storage.calls.slice(writes).filter((c) => c !== 'get'),
      [],
      name,
    );
    const still = await a.ok('spaceadmin', 'settings', a.space);
    assert.deepEqual([still.groups, still.rev], [[{ id: a.staff, name: 'staff' }], 1], name);
    // Confirmed: the same save lands, and their next call is refused.
    const saved = await a.save('spaceadmin', ids, 1, { confirmed: true });
    assert.equal(saved.ok, true, name);
    assert.deepEqual([saved.value.groups.map((g) => g.id), saved.value.rev], [ids, 2], name);
    assert.equal(await a.error('spaceadmin', 'settings', a.space), notInternal, name);
  }
});

test('a save that leaves the saver able to change the list is never asked about', async () => {
  const a = ownSpace();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.execs], rev: 0 } });
  const both = a.site.group('both', ['spaceadmin']);
  const saved = async (who, groupIds, rev) => {
    const r = await a.save(who, groupIds, rev);
    assert.deepEqual([r.ok, r.error], [true, undefined], `${who} saving ${groupIds.length}`);
    return r.value.rev;
  };
  let rev = await saved('root', [a.staff], 0);
  // More groups, another order, another group they are in.
  rev = await saved('spaceadmin', [a.staff, a.legal], rev);
  rev = await saved('spaceadmin', [a.legal, a.staff], rev);
  rev = await saved('spaceadmin', [both, a.legal], rev);
  // The site's groups let this space administrator in, so the empty list does too.
  rev = await saved('root', [a.staff], rev);
  rev = await saved('ceo', [], rev);
  // No groups before and none after: the site's were in force, and still are.
  rev = await saved('ceo', [], rev);
  // A Confluence administrator changes the list whoever it names: no group, or none of theirs.
  rev = await saved('root', [a.legal], rev);
  assert.equal(await saved('root', [], rev), rev + 1);
  // The site's own list has no saver to shut out.
  const site = await a.call('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 1 } });
  assert.equal(site.ok, true);
  const emptied = await a.call('root', 'saveGroups', { payload: { groupIds: [], rev: 2 } });
  assert.equal(emptied.ok, true);
});

test('a space administrator the site lets in is asked before choosing groups they are not in', async () => {
  const a = ownSpace();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  // The space has no list of its own: the site's (staff) lets the space administrator in.
  assert.deepEqual(await a.save('spaceadmin', [a.legal], 0), { ok: false, error: endsAccess });
  assert.deepEqual(a.storage.keys('access'), ['site']);
  assert.equal((await a.save('spaceadmin', [a.legal], 0, { confirmed: true })).ok, true);
  assert.equal(await a.error('spaceadmin', 'settings', a.space), notInternal);
});

test('the question comes after every other refusal, and a confirmation is only ever true', async () => {
  const a = ownSpace();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.execs], rev: 0 } });
  assert.equal((await a.save('root', [a.staff], 0)).ok, true);
  // A list changed meanwhile is that problem first: the question would be about a list not shown.
  assert.equal(
    (await a.save('spaceadmin', [], 0)).error,
    'Someone else changed these groups. Reload to see them.',
  );
  // A group that no longer exists is refused whether or not the save was confirmed.
  const deleted = a.site.group('short-lived', []);
  a.site.deleteGroup(deleted);
  for (const more of [{}, { confirmed: true }])
    assert.equal(
      (await a.save('spaceadmin', [deleted], 1, more)).error,
      'One of the groups no longer exists. Reload and choose again.',
    );
  for (const confirmed of [false, 'true', 1, null])
    assert.equal(
      (await a.save('spaceadmin', [], 1, { confirmed })).error,
      'The request was malformed.',
      String(confirmed),
    );
  // Someone outside the space's administrators gets their own refusal, confirmed or not.
  assert.equal((await a.save('alice', [], 1, { confirmed: true })).error, notSpaceAdmin);
  // A confirmation the save didn't need is just a save.
  assert.equal((await a.save('spaceadmin', [a.staff, a.legal], 1, { confirmed: true })).ok, true);
});

test('a confirmed save sent again by the person it shut out is refused like any call of theirs', async () => {
  const a = ownSpace();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.execs], rev: 0 } });
  assert.equal((await a.save('root', [a.staff], 0)).ok, true);
  assert.equal((await a.save('spaceadmin', [a.legal], 1, { confirmed: true })).ok, true);
  // They are outside the list now: the retry is refused as anyone outside it is, with no write.
  const writes = a.storage.calls.length;
  assert.equal((await a.save('spaceadmin', [a.legal], 1, { confirmed: true })).error, notInternal);
  assert.deepEqual(
    a.storage.calls.slice(writes).filter((c) => c !== 'get'),
    [],
  );
});

test("asking costs no membership read while the list only grows, and one when it doesn't", async () => {
  const a = ownSpace();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.execs], rev: 0 } });
  assert.equal((await a.save('root', [a.staff], 0)).ok, true);
  const memberReads = async (run) => {
    const from = a.site.calls.length;
    assert.equal((await run()).ok, true);
    return a.site.calls.slice(from).filter((c) => c.path.includes('/user/memberof')).length;
  };
  // Whoever the list let in stays in while every group stays: only the administrator check reads.
  assert.equal(await memberReads(() => a.save('spaceadmin', [a.staff, a.legal], 1)), 1);
  // A group dropped: the new list is asked about too.
  const both = a.site.group('both', ['spaceadmin']);
  assert.equal(await memberReads(() => a.save('spaceadmin', [both, a.legal], 2)), 2);
  // Confirmed already: nothing more is asked.
  assert.equal(await memberReads(() => a.save('spaceadmin', [both], 3, { confirmed: true })), 1);
});

test("a space administrator outside the groups that read there can't see or change them", async () => {
  const a = setup();
  a.site.space('43', { admins: ['outsider', 'root'] });
  const space = { module: 'space', spaceId: '43' };
  const calls = [
    ['settings', {}],
    ['findGroups', { query: 'staff' }],
    ['saveGroups', { groupIds: [a.legal], rev: 0 }],
  ];
  // Nothing set yet: earlier comments may exist, so only a Confluence administrator starts.
  for (const [name, payload] of calls)
    assert.equal(await a.error('outsider', name, { ...space, payload }), notInternal, name);
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  // The site's groups apply in the space, and the outsider isn't in them: no names, no change.
  for (const [name, payload] of calls)
    assert.equal(await a.error('outsider', name, { ...space, payload }), notInternal, name);
  assert.deepEqual(a.storage.keys('access'), ['site']);
  // A Confluence administrator who administers the space may, in or out of the groups.
  const saved = await a.ok('root', 'saveGroups', {
    ...space,
    payload: { groupIds: [a.legal], rev: 0 },
  });
  assert.equal(saved.rev, 1);
  // Joining the space's own group lets the space administrator in.
  a.site.join(a.legal, 'outsider');
  assert.equal((await a.ok('outsider', 'settings', space)).rev, 1);
});

test('whoever the groups then in force let in can change the list back, as the question says', async () => {
  const a = ownSpace();
  a.site.space('42', { admins: ['spaceadmin', 'root', 'ceo', 'bob'] });
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.execs], rev: 0 } });
  assert.equal((await a.save('root', [a.staff], 0)).ok, true);
  // Groups they are in none of: bob, a space administrator in the new group, adds theirs again.
  assert.equal((await a.save('spaceadmin', [a.legal], 1, { confirmed: true })).ok, true);
  assert.equal(await a.error('spaceadmin', 'settings', a.space), notInternal);
  assert.equal((await a.save('bob', [a.staff, a.legal], 2)).ok, true);
  assert.equal((await a.ok('spaceadmin', 'settings', a.space)).rev, 3);
  // An emptied list: ceo, a space administrator in the site's group, chooses groups again.
  assert.equal((await a.save('spaceadmin', [], 3, { confirmed: true })).ok, true);
  assert.equal(await a.error('spaceadmin', 'settings', a.space), notInternal);
  assert.equal((await a.save('ceo', [a.staff], 4)).ok, true);
  assert.equal((await a.ok('spaceadmin', 'settings', a.space)).rev, 5);
});

test('a Confluence administrator is never asked, and the save asks Confluence nothing twice', async () => {
  // root is in no group: every save passes as a Confluence administrator's.
  for (const [name, siteGroups, before, groupIds, expected] of [
    ['other groups', ['execs'], ['staff'], ['legal'], { current: 1, memberof: 1 }],
    ['an emptied list, no groups on the site', [], ['staff'], [], { current: 1, memberof: 1 }],
    [
      "an emptied list, the site's groups not theirs",
      ['execs'],
      ['staff'],
      [],
      { current: 1, memberof: 1 },
    ],
    ["a space's first list, no groups on the site", [], [], ['legal'], { current: 1, memberof: 0 }],
  ]) {
    const a = ownSpace();
    const id = { execs: a.execs, legal: a.legal, staff: a.staff };
    if (siteGroups.length)
      await a.ok('root', 'saveGroups', {
        payload: { groupIds: siteGroups.map((g) => id[g]), rev: 0 },
      });
    if (before.length)
      assert.equal(
        (
          await a.save(
            'root',
            before.map((g) => id[g]),
            0,
          )
        ).ok,
        true,
      );
    const from = a.site.calls.length;
    const saved = await a.save(
      'root',
      groupIds.map((g) => id[g]),
      before.length ? 1 : 0,
    );
    assert.deepEqual([saved.ok, saved.error], [true, undefined], name);
    const asked = (part) => a.site.calls.slice(from).filter((c) => c.path.includes(part)).length;
    assert.deepEqual(
      { current: asked('/user/current'), memberof: asked('/user/memberof') },
      expected,
      name,
    );
  }
  // One the space's list let in as a member is found to be one only when the save needs it:
  // emptying the list where the site has no groups.
  const a = ownSpace();
  a.site.siteAdmin('ceo');
  assert.equal((await a.save('root', [a.staff], 0)).ok, true);
  const from = a.site.calls.length;
  assert.equal((await a.save('ceo', [], 1)).ok, true);
  assert.equal(a.site.calls.slice(from).filter((c) => c.path.includes('/user/current')).length, 1);
});

test('a saver in more groups than the app reads is asked: it could not place them in the new groups', async () => {
  const a = ownSpace();
  a.site.space('42', { admins: ['spaceadmin', 'root', 'busy'] });
  // busy is in staff, read first, and in a group past the 1,000 memberships the app reads.
  a.site.join(a.staff, 'busy');
  for (let i = 0; i < 1001; i++) a.site.group(`g${i}`, ['busy']);
  const late = a.site.group('late', ['busy']);
  assert.equal((await a.save('root', [a.staff], 0)).ok, true);
  assert.deepEqual(await a.save('busy', [late], 1), { ok: false, error: endsAccess });
  assert.equal((await a.save('busy', [late], 1, { confirmed: true })).ok, true);
  assert.equal(
    await a.error('busy', 'settings', a.space),
    'You belong to more groups than this app can check. Ask a Confluence administrator.',
  );
});

test("replacing a space's unreadable list is a Confluence administrator's save, never asked about", async () => {
  const a = ownSpace();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.execs], rev: 0 } });
  a.storage.setRaw('space-42', { groups: 'everyone', rev: 4 }, 'access');
  const saved = await a.save('root', [], 4);
  assert.deepEqual([saved.ok, saved.error, saved.value?.rev], [true, undefined, 5]);
});

test('an administrator in more groups than the app reads: a Confluence administrator still opens space settings', async () => {
  const tooMany =
    'You belong to more groups than this app can check. Ask a Confluence administrator.';
  const a = setup();
  a.site.space('42', { admins: ['spaceadmin', 'root', 'busy'] });
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 0 } });
  // Neither is in the list in force, and both are in 1,001 other groups.
  for (let i = 0; i < 1001; i++) a.site.group(`g${i}`, ['root', 'busy']);
  const space = { module: 'space', spaceId: '42' };
  assert.equal((await a.ok('root', 'settings', space)).scope, 'space');
  const saved = await a.ok('root', 'saveGroups', {
    ...space,
    payload: { groupIds: [a.staff], rev: 0 },
  });
  assert.equal(saved.rev, 1);
  // A space administrator the app can't place is told why, not that they aren't internal.
  await a.ok('root', 'saveGroups', { ...space, payload: { groupIds: [], rev: 1 } });
  assert.equal(await a.error('busy', 'settings', space), tooMany);
});

test('a save from a window opened before the list was cleared and set again is refused', async () => {
  const a = setup();
  a.site.siteAdmin('ben');
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff, a.legal], rev: 0 } });
  const stale = await a.ok('root', 'settings');
  await a.ok('ben', 'saveGroups', { payload: { groupIds: [], rev: stale.rev } });
  const cleared = await a.ok('ben', 'settings');
  await a.ok('ben', 'saveGroups', { payload: { groupIds: [a.staff], rev: cleared.rev } });
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: stale.rev } }),
    'Someone else changed these groups. Reload to see them.',
  );
  assert.deepEqual((await a.ok('ben', 'settings')).groups, [{ id: a.staff, name: 'staff' }]);
});

test('only administrators of that space reach its settings', async () => {
  const a = setup();
  a.site.space('77', { admins: ['other'] });
  for (const who of ['alice', 'root', 'other'])
    assert.equal(
      await a.error(who, 'saveGroups', {
        module: 'space',
        spaceId: '42',
        payload: { groupIds: [a.staff], rev: 0 },
      }),
      notSpaceAdmin,
      who,
    );
  // A space the caller can't see answers 404: refused the same way.
  assert.equal(
    await a.error('spaceadmin', 'settings', { module: 'space', spaceId: '99' }),
    notSpaceAdmin,
  );
  assert.deepEqual(a.storage.keys('access'), []);
});

test('a group that does not exist is never stored', async () => {
  const a = setup();
  const missing = '00000000-0000-4000-8000-999999999999';
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.staff, missing], rev: 0 } }),
    'One of the groups no longer exists. Reload and choose again.',
  );
  assert.deepEqual(a.storage.keys('access'), []);
});

test("a save over someone else's change is refused", async () => {
  const a = setup();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  for (const rev of [0, 2])
    assert.equal(
      await a.error('root', 'saveGroups', { payload: { groupIds: [a.legal], rev } }),
      'Someone else changed these groups. Reload to see them.',
    );
  assert.deepEqual((await a.ok('root', 'settings')).groups, [{ id: a.staff, name: 'staff' }]);
});

test('a save whose answer was lost but which landed is reported as saved', async () => {
  const a = setup();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  a.storage.beforeExecute(() => {
    // Lands the same write first, then the conditional one fails on the now-changed rev.
    a.storage.setRaw(
      'site',
      { groups: [{ id: a.legal, name: 'legal-team' }], rev: 2, changedBy: 'root', changedAt: at() },
      'access',
    );
  });
  const saved = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 1 } });
  assert.equal(saved.rev, 2);
});

test("a lost answer is not taken for this save when someone else's landed instead", async () => {
  const a = setup();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  a.storage.beforeExecute(() => {
    a.storage.setRaw(
      'site',
      { groups: [{ id: a.staff, name: 'staff' }], rev: 2, changedBy: 'bob', changedAt: at() },
      'access',
    );
  });
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 1 } }),
    'Someone else changed these groups. Reload to see them.',
  );
});

test('group lists are bounded and well-formed', async () => {
  const a = setup();
  const many = Array.from({ length: 21 }, (_, i) => a.site.group(`g${i}`));
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: many, rev: 0 } }),
    'A list can have at most 20 groups.',
  );
  for (const payload of [
    { groupIds: ['staff'], rev: 0 },
    { groupIds: [a.staff, a.staff], rev: 0 },
    { groupIds: a.staff, rev: 0 },
    { groupIds: [a.staff] },
  ])
    assert.equal(await a.error('root', 'saveGroups', { payload }), 'The request was malformed.');
  for (const query of ['', '  ', undefined])
    assert.equal(
      await a.error('root', 'findGroups', { payload: { query } }),
      'Type part of a group name.',
    );
  assert.equal(
    await a.error('root', 'findGroups', { payload: { query: 'x'.repeat(101) } }),
    'Type at most 100 characters.',
  );
});

test('settings resolvers refuse the byline, and comment resolvers refuse settings pages', async () => {
  const a = setup();
  assert.equal(
    await a.error('root', 'settings', { module: 'byline' }),
    'This action isn’t available here.',
  );
  assert.equal(
    await a.error('root', 'list', { module: 'site' }),
    'This action isn’t available here.',
  );
});

test("a first save whose answer was lost is settled by reading the list, not refused as someone else's", async () => {
  const a = setup();
  // The write lands, then its answer is lost.
  a.storage.failWhen(({ call, entity, key }) => {
    if (call !== 'set' || entity !== 'access') return false;
    a.storage.failWhen();
    a.storage.setRaw(
      key,
      { groups: [{ id: a.staff, name: 'staff' }], rev: 1, changedBy: 'root', changedAt: at() },
      'access',
    );
    return true;
  });
  const saved = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  assert.equal(saved.rev, 1);
});

const changedMessage = 'Someone else changed these groups. Reload to see them.';

test('two first saves at once: one list lands whole, the other save is refused', async () => {
  const a = setup();
  let second;
  // The second save runs whole just as the first is about to write the list.
  a.storage.beforeNext('set', 'access', async () => {
    second = await a.call('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 0 } });
  });
  const first = await a.call('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  // The one that wrote first is saved; the other is told the list changed, and its groups are
  // not written over the first's.
  assert.equal(second.ok, true);
  assert.equal(second.value.rev, 1);
  assert.equal(first.ok, false);
  assert.equal(first.error, changedMessage);
  assert.deepEqual((await a.ok('root', 'settings')).groups, [{ id: a.legal, name: 'legal-team' }]);
});

test('a first save sent again from an old window, after later saves of the same groups, is refused', async () => {
  const a = setup();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff, a.legal], rev: 1 } });
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 2 } });
  // The same administrator and groups as the list now stored, but that list is not this save's.
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } }),
    changedMessage,
  );
  assert.equal((await a.ok('root', 'settings')).rev, 3);
});

test("a first save that failed but landed late never replaces another administrator's first save", async () => {
  const a = setup();
  a.site.siteAdmin('ben');
  // Root's write fails as far as root can tell; Forge may still apply it later.
  let late;
  a.storage.failWhen(({ call, entity, key, value, options }) => {
    if (call !== 'set' || entity !== 'access') return false;
    a.storage.failWhen();
    late = () => a.storage.kvs.entity('access').set(key, value, options);
    return true;
  });
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } }),
    'App storage is unavailable. Try again shortly.',
  );
  const bens = await a.ok('ben', 'saveGroups', { payload: { groupIds: [a.legal], rev: 0 } });
  assert.equal(bens.rev, 1);
  // Root's write lands now, after ben was told his list was saved.
  await late().catch(() => undefined);
  const stored = await a.ok('root', 'settings');
  assert.deepEqual(stored.groups, [{ id: a.legal, name: 'legal-team' }]);
  assert.equal(stored.rev, 1);
});

test('every save records who changed the list and when, and the settings page shows it', async () => {
  let t = Date.parse('2026-12-01T09:30:00Z');
  const a = app({ now: () => t });
  const staff = a.site.group('staff', ['spaceadmin']);
  a.site.siteAdmin('root');
  a.site.space('42', { admins: ['spaceadmin'] });
  assert.equal((await a.ok('root', 'settings')).changed, null);
  await a.ok('root', 'saveGroups', { payload: { groupIds: [staff], rev: 0 } });
  t += 1000;
  const space = await a.ok('spaceadmin', 'saveGroups', {
    module: 'space',
    payload: { groupIds: [staff], rev: 0 },
  });
  assert.deepEqual(space.changed, { by: 'spaceadmin', at: '2026-12-01T09:30:01.000Z' });
  assert.deepEqual((await a.ok('root', 'settings')).changed, {
    by: 'root',
    at: '2026-12-01T09:30:00.000Z',
  });
  // Clearing a list is a change too.
  t += 1000;
  const cleared = await a.ok('root', 'saveGroups', { payload: { groupIds: [], rev: 1 } });
  assert.deepEqual(cleared.changed, { by: 'root', at: '2026-12-01T09:30:02.000Z' });
  // Each person who changed a list is kept for the weekly personal data report.
  assert.deepEqual(a.storage.keys('account').sort(), ['root', 'spaceadmin']);
});

test('a lost answer is not taken for this save when someone else saved the same groups', async () => {
  const a = setup();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  a.storage.beforeExecute(() => {
    a.storage.setRaw(
      'site',
      { groups: [{ id: a.legal, name: 'legal-team' }], rev: 2, changedBy: 'bob', changedAt: at() },
      'access',
    );
  });
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 1 } }),
    changedMessage,
  );
});

const unreadableList =
  'The stored group list is unreadable. A Confluence administrator can replace it in its settings.';
const noLonger = 'One of the groups no longer exists. Reload and choose again.';

test('a group deleted on the site stays in a list until removed, flagged as gone, and is never added again', async () => {
  const a = setup();
  const old = a.site.group('old-team', ['root']);
  const first = await a.ok('root', 'saveGroups', {
    payload: { groupIds: [a.staff, a.legal, old], rev: 0 },
  });
  a.site.deleteGroup(old);
  // The settings page flags it, with the name it had.
  assert.deepEqual((await a.ok('root', 'settings')).groups, [
    { id: a.staff, name: 'staff' },
    { id: a.legal, name: 'legal-team' },
    { id: old, name: 'old-team', gone: true },
  ]);
  // Removing another group while the deleted one stays: the save keeps it, still flagged.
  const kept = await a.ok('root', 'saveGroups', {
    payload: { groupIds: [a.staff, old], rev: first.rev },
  });
  assert.deepEqual(kept.groups, [
    { id: a.staff, name: 'staff' },
    { id: old, name: 'old-team', gone: true },
  ]);
  assert.deepEqual(a.storage.values('access')[0].groups, [
    { id: a.staff, name: 'staff' },
    { id: old, name: 'old-team' },
  ]);
  // The order sent is the order kept.
  const extra = a.site.group('extra');
  const added = await a.ok('root', 'saveGroups', {
    payload: { groupIds: [extra, old, a.staff], rev: kept.rev },
  });
  assert.deepEqual(
    added.groups.map((g) => g.name),
    ['extra', 'old-team', 'staff'],
  );
  // A group the list doesn't hold, deleted meanwhile, is still refused, and nothing changes.
  a.site.deleteGroup(a.legal);
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.staff, a.legal], rev: 3 } }),
    noLonger,
  );
  // Once removed, the deleted group can't come back.
  const removed = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 3 } });
  assert.equal(
    await a.error('root', 'saveGroups', {
      payload: { groupIds: [a.staff, old], rev: removed.rev },
    }),
    noLonger,
  );
});

test('a group renamed on the site shows its new name, and the next save stores it', async () => {
  const a = setup();
  const first = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  a.site.renameGroup(a.staff, 'support-staff');
  assert.deepEqual((await a.ok('root', 'settings')).groups, [
    { id: a.staff, name: 'support-staff' },
  ]);
  // A space without its own list shows the site's groups by their names now, too.
  assert.deepEqual(
    (await a.ok('spaceadmin', 'settings', { module: 'space', spaceId: '42' })).siteGroups,
    [{ id: a.staff, name: 'support-staff' }],
  );
  const saved = await a.ok('root', 'saveGroups', {
    payload: { groupIds: [a.staff, a.legal], rev: first.rev },
  });
  assert.deepEqual(a.storage.values('access')[0].groups, [
    { id: a.staff, name: 'support-staff' },
    { id: a.legal, name: 'legal-team' },
  ]);
  assert.deepEqual(saved.groups, a.storage.values('access')[0].groups);
});

test('a group lookup Confluence refuses, or fails, is reported as that, never as a deleted group', async () => {
  const a = setup();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  const refused = (status) =>
    a.site.fault(({ path }) =>
      path.includes('group/by-id') ? a.site.status(status, {}) : undefined,
    );
  refused(403);
  // Adding a group: the refusal as it is.
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.staff, a.legal], rev: 1 } }),
    'Confluence refused the request (HTTP 403). Check your Confluence access.',
  );
  // Showing and keeping stored groups: their stored names, not flagged.
  assert.deepEqual((await a.ok('root', 'settings')).groups, [{ id: a.staff, name: 'staff' }]);
  const kept = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 1 } });
  assert.deepEqual(kept.groups, [{ id: a.staff, name: 'staff' }]);
  refused(503);
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.staff, a.legal], rev: 2 } }),
    'Confluence is unavailable (HTTP 503). Try again later.',
  );
  assert.deepEqual((await a.ok('root', 'settings')).groups, [{ id: a.staff, name: 'staff' }]);
  // Confluence answers 404 for a group that doesn't exist (measured): that one is gone.
  refused(404);
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.staff, a.legal], rev: 2 } }),
    noLonger,
  );
});

test('each settings call reads a stored list once', async () => {
  const a = setup();
  const space = { module: 'space', spaceId: '42' };
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  const storageCalls = async (run) => {
    const from = a.storage.calls.length;
    await run();
    return a.storage.calls.slice(from);
  };
  assert.deepEqual(await storageCalls(() => a.ok('root', 'settings')), ['get']);
  // A space without its own list: its list, then the site's, which applies there.
  assert.deepEqual(await storageCalls(() => a.ok('spaceadmin', 'settings', space)), ['get', 'get']);
  assert.deepEqual(
    await storageCalls(() =>
      a.ok('spaceadmin', 'findGroups', { ...space, payload: { query: 's' } }),
    ),
    ['get', 'get'],
  );
  // The space's first save: both lists, the saver's registration (read, then written), and the
  // list, written only if it is still absent.
  assert.deepEqual(
    await storageCalls(() =>
      a.ok('spaceadmin', 'saveGroups', { ...space, payload: { groupIds: [a.staff], rev: 0 } }),
    ),
    ['get', 'get', 'get', 'set', 'set'],
  );
  // With its own list, only that is read.
  assert.deepEqual(await storageCalls(() => a.ok('spaceadmin', 'settings', space)), ['get']);
  // A later save: the list, the saver's registration, and the conditional write. The answer is
  // what was written, not another read.
  assert.deepEqual(
    await storageCalls(() =>
      a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff, a.legal], rev: 1 } }),
    ),
    ['get', 'get', 'transact'],
  );
  // Clearing a space's list answers with the site's groups, read before the write.
  assert.deepEqual(
    await storageCalls(() =>
      a.ok('spaceadmin', 'saveGroups', { ...space, payload: { groupIds: [], rev: 1 } }),
    ),
    ['get', 'get', 'get', 'transact'],
  );
});

test('a stored list without who changed it and when is unreadable, and lets nobody in', async () => {
  const a = setup();
  a.site.content('100', { viewers: ['alice'] });
  for (const raw of [
    { groups: [{ id: a.staff, name: 'staff' }], rev: 1 },
    { groups: [{ id: a.staff, name: 'staff' }], rev: 1, changedBy: 'root' },
    { groups: [{ id: a.staff, name: 'staff' }], rev: 1, changedAt: at() },
  ]) {
    a.storage.setRaw('site', raw, 'access');
    assert.equal(await a.error('alice', 'list'), unreadableList);
    // Only a Confluence administrator gets the page that replaces it.
    assert.equal((await a.ok('root', 'settings')).unreadable, true);
    assert.equal(
      await a.error('spaceadmin', 'settings', { module: 'space', spaceId: '42' }),
      unreadableList,
    );
  }
});

test('a Confluence administrator replaces an unreadable list, and only over what they saw', async () => {
  const a = setup();
  a.site.siteAdmin('ben');
  a.site.content('100', { viewers: ['alice'] });
  a.storage.setRaw('site', { groups: 'everyone', rev: 4 }, 'access');
  // Nothing of the unreadable list is shown; its revision is what a replacement is saved over.
  assert.deepEqual(await a.ok('root', 'settings'), {
    scope: 'site',
    groups: [],
    rev: 4,
    siteGroups: [],
    changed: null,
    unreadable: true,
  });
  // Someone else replaced it first: the save over revision 4 is refused as changed.
  a.storage.beforeExecute(() =>
    a.storage.setRaw('site', { groups: 'still broken', rev: 5 }, 'access'),
  );
  assert.equal(
    await a.error('ben', 'saveGroups', { payload: { groupIds: [a.legal], rev: 4 } }),
    changedMessage,
  );
  assert.equal((await a.ok('root', 'settings')).rev, 5);
  const saved = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 5 } });
  assert.deepEqual(
    [saved.rev, saved.groups, saved.changed, saved.unreadable],
    [6, [{ id: a.staff, name: 'staff' }], { by: 'root', at: at() }, undefined],
  );
  assert.equal(
    (await a.ok('alice', 'list')).comments.length,
    0,
    'alice, in staff, reads the thread again',
  );
  // A list with no readable revision at all is replaced as revision 0.
  a.storage.setRaw('site', 'garbage', 'access');
  assert.equal((await a.ok('root', 'settings')).rev, 0);
  assert.equal(
    (await a.ok('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 0 } })).rev,
    1,
  );
  // Nobody else may replace one.
  a.storage.setRaw('site', { groups: 'everyone', rev: 1 }, 'access');
  assert.equal(
    await a.error('alice', 'saveGroups', { payload: { groupIds: [a.staff], rev: 1 } }),
    notSiteAdmin,
  );
});

test("a space's unreadable list is replaced by a Confluence administrator who administers the space", async () => {
  const a = setup();
  a.site.space('42', { admins: ['spaceadmin', 'root'] });
  const space = { module: 'space', spaceId: '42' };
  a.storage.setRaw('space-42', { groups: 'everyone', rev: 2 }, 'access');
  assert.equal(await a.error('spaceadmin', 'settings', space), unreadableList);
  assert.equal(
    await a.error('spaceadmin', 'saveGroups', { ...space, payload: { groupIds: [], rev: 2 } }),
    unreadableList,
  );
  assert.equal((await a.ok('root', 'settings', space)).unreadable, true);
  const saved = await a.ok('root', 'saveGroups', {
    ...space,
    payload: { groupIds: [a.staff], rev: 2 },
  });
  assert.equal(saved.rev, 3);
  assert.deepEqual(await a.ok('spaceadmin', 'settings', space), {
    scope: 'space',
    groups: [{ id: a.staff, name: 'staff' }],
    rev: 3,
    siteGroups: [],
    changed: { by: 'root', at: at() },
  });
});

test('a save that landed is answered as saved without reading the list again, and so is its retry', async () => {
  const a = setup();
  a.site.siteAdmin('ben');
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  // Storage fails every read of the list once the conditional write has gone through.
  let written = false;
  a.storage.failWhen(({ call, entity }) => {
    if (entity !== 'access') return false;
    if (call === 'transact') written = true;
    return call === 'get' && written;
  });
  const saved = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 1 } });
  a.storage.failWhen();
  assert.deepEqual(
    [saved.rev, saved.groups, saved.changed],
    [2, [{ id: a.legal, name: 'legal-team' }], { by: 'root', at: at() }],
  );
  // The page sends the same save again (its answer never arrived): the stored list is that save.
  const again = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 1 } });
  assert.equal(again.rev, 2);
  assert.equal(a.storage.values('access')[0].rev, 2);
  // Anything else at the old revision is still a conflict: other groups, or another administrator.
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 1 } }),
    changedMessage,
  );
  assert.equal(
    await a.error('ben', 'saveGroups', { payload: { groupIds: [a.legal], rev: 1 } }),
    changedMessage,
  );
  assert.equal(a.storage.values('access')[0].rev, 2);
});

test('a first save that landed, sent again, is answered as saved', async () => {
  const a = setup();
  const first = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  const again = await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  assert.deepEqual(again, first);
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 0 } }),
    changedMessage,
  );
});

test('a list that turns unreadable during a save is reported as unreadable, not as changed by someone else', async () => {
  const a = setup();
  await a.ok('root', 'saveGroups', { payload: { groupIds: [a.staff], rev: 0 } });
  const good = a.storage.values('access')[0];
  // Unreadable from the moment of the write on.
  a.storage.setRaw('site', good, 'access');
  a.storage.beforeExecute(() => a.storage.setRaw('site', { groups: 'staff', rev: 2 }, 'access'));
  assert.equal(
    await a.error('root', 'saveGroups', { payload: { groupIds: [a.legal], rev: 1 } }),
    unreadableList,
  );
});

test('settings calls without an account, or with a placeholder for one, are refused before anything is read', async () => {
  const a = setup();
  for (const nobody of [undefined, 'unknown', 'former']) {
    // Even if Confluence would call the placeholder an administrator.
    a.site.siteAdmin(String(nobody));
    a.site.space('42', { admins: [String(nobody)] });
    const [site, storage] = [a.site.calls.length, a.storage.calls.length];
    for (const module of ['site', 'space'])
      for (const [name, payload] of [
        ['settings', {}],
        ['findGroups', { query: 'staff' }],
        ['saveGroups', { groupIds: [a.staff], rev: 0 }],
      ])
        assert.equal(
          await a.error(nobody, name, { module, payload }),
          notSpaceAdmin,
          `${name} in ${module} as ${nobody}`,
        );
    assert.deepEqual([a.site.calls.length, a.storage.calls.length], [site, storage]);
  }
  assert.deepEqual(a.storage.keys('access'), []);
});

test("a space settings call without a space never falls back to the site's list", async () => {
  const a = setup();
  const fromSpace = 'Open these settings from a Confluence space.';
  // A Confluence administrator, who could change the site's list from Confluence settings.
  const type = 'confluence:spaceSettings';
  for (const extension of [
    { type },
    { type, space: {} },
    { type, space: { id: 'abc' } },
    { type, space: { id: '0' } },
    { type, space: { id: 42 } },
    { type, space: '42' },
  ]) {
    const [site, storage] = [a.site.calls.length, a.storage.calls.length];
    for (const [name, payload] of [
      ['settings', {}],
      ['findGroups', { query: 'staff' }],
      ['saveGroups', { groupIds: [a.staff], rev: 0 }],
    ])
      assert.deepEqual(
        await a.site.as('root', () =>
          a.resolvers[name]({ context: { accountId: 'root', extension }, payload }),
        ),
        { ok: false, error: fromSpace },
        `${name} with ${JSON.stringify(extension)}`,
      );
    assert.deepEqual([a.site.calls.length, a.storage.calls.length], [site, storage]);
  }
  assert.deepEqual(a.storage.keys('access'), []);
});

test("a storage outage during a save, with the list unchanged, is a storage failure, not someone else's change", async () => {
  const a = setup();
  const unavailable = 'App storage is unavailable. Try again shortly.';
  const save = (groupIds, rev) => ({ payload: { groupIds, rev } });
  // A first save whose write fails and stores nothing.
  a.storage.failNext('set', 'access');
  assert.equal(await a.error('root', 'saveGroups', save([a.staff], 0)), unavailable);
  assert.deepEqual(a.storage.keys('access'), []);
  // Nothing was stored: the same save, sent again, lands.
  assert.equal((await a.ok('root', 'saveGroups', save([a.staff], 0))).rev, 1);
  // A later save whose conditional write fails and leaves the list at its revision.
  a.storage.failNext('transact');
  assert.equal(await a.error('root', 'saveGroups', save([a.staff, a.legal], 1)), unavailable);
  assert.deepEqual(
    [a.storage.values('access')[0].rev, a.storage.values('access')[0].groups.length],
    [1, 1],
  );
  assert.equal((await a.ok('root', 'saveGroups', save([a.staff, a.legal], 1))).rev, 2);
});

test('a save sent again counts as saved only for the list it wrote: the next revision, the same groups in the same order', async () => {
  const a = setup();
  const save = (groupIds, rev) => ({ payload: { groupIds, rev } });
  await a.ok('root', 'saveGroups', save([a.staff, a.legal], 0));
  // The same groups in another order are another save: this one never landed.
  assert.equal(await a.error('root', 'saveGroups', save([a.legal, a.staff], 0)), changedMessage);
  // Two saves later the list holds the same groups again, by the same administrator, further on.
  await a.ok('root', 'saveGroups', save([a.staff], 1));
  await a.ok('root', 'saveGroups', save([a.staff, a.legal], 2));
  for (const rev of [0, 1])
    assert.equal(
      await a.error('root', 'saveGroups', save([a.staff, a.legal], rev)),
      changedMessage,
      `over revision ${rev}`,
    );
  // Only the save over revision 2 wrote this list.
  const again = await a.ok('root', 'saveGroups', save([a.staff, a.legal], 2));
  assert.deepEqual([again.rev, a.storage.values('access')[0].rev], [3, 3]);
});
