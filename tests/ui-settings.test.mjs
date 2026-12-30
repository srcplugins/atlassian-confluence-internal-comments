// The real src/settings.tsx through the real @forge/react reconciler against a fake host bridge:
// what each settings page shows, and that a save sends the chosen IDs with the revision loaded.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deferred, mount, ok, refused, tick } from './support/ui-render.mjs';
import { hostField } from './support/host-field.mjs';

const staff = { id: '00000000-0000-4000-8000-000000000001', name: 'staff' };
const legal = { id: '00000000-0000-4000-8000-000000000002', name: 'legal' };

test('Confluence settings: search, add, save; the saved list replaces the page', async () => {
  const saved = deferred();
  const ui = await mount('settings.tsx', {
    answer: (name) => {
      if (name === 'settings')
        return ok({ scope: 'site', groups: [staff], rev: 3, siteGroups: [], changed: null });
      if (name === 'findGroups') return ok({ groups: [staff, legal] });
      return saved.promise;
    },
  });
  assert.match(ui.text(), /Space administrators can choose other groups for their space\./);
  assert.equal(ui.button('Save').disabled, true);
  await ui.type('group-query', 'a');
  await ui.press('Search');
  assert.deepEqual(ui.invokes.at(-1), { name: 'findGroups', payload: { query: 'a' } });
  // A group already chosen isn't offered again.
  assert.ok(!ui.labels().includes('Add staff'));
  await ui.press('Add legal');
  await ui.pressTwice('Save');
  assert.equal(ui.count('saveGroups'), 1);
  saved.resolve(
    ok({ scope: 'site', groups: [staff, legal], rev: 4, siteGroups: [], changed: null }),
  );
  await tick();
  assert.deepEqual(ui.invokes.at(-1), {
    name: 'saveGroups',
    payload: { groupIds: [staff.id, legal.id], rev: 3 },
  });
  assert.deepEqual(ui.messages(), [{ appearance: 'success', title: null, text: 'Saved.' }]);
  assert.ok(ui.labels().includes('Remove legal'));
});

test("space settings show the site's groups while the space has none of its own", async () => {
  const ui = await mount('settings.tsx', {
    answer: () =>
      ok({ scope: 'space', groups: [], rev: 0, siteGroups: [staff, legal], changed: null }),
  });
  assert.match(ui.text(), /This space uses the site's groups: staff, legal\./);
  assert.match(ui.text(), /This space's groups/);
});

test("a cleared space says the site's groups apply even when it may not name them", async () => {
  const hidden =
    "This space now uses the site's groups. Only their members and Confluence administrators see which they are. If you are neither, you can no longer read internal comments here or change these settings; a Confluence administrator can.";
  const ui = await mount('settings.tsx', {
    answer: (name) =>
      name === 'settings'
        ? ok({ scope: 'space', groups: [staff], rev: 1, siteGroups: [], changed: null })
        : ok({
            scope: 'space',
            groups: [],
            rev: 2,
            siteGroups: [],
            siteHidden: true,
            changed: null,
          }),
  });
  assert.deepEqual(ui.messages(), []);
  await ui.press('Remove staff');
  await ui.press('Save');
  assert.deepEqual(region(ui, 'status'), [hidden, 'Saved.']);
  // After it: the site's groups read here. Saying nobody does would be false.
  assert.deepEqual(ui.messages(), [
    { appearance: 'information', title: null, text: hidden },
    { appearance: 'success', title: null, text: 'Saved.' },
  ]);
  assert.doesNotMatch(ui.text(), /nobody sees internal comments/);
});

test('a space with no groups, on a site with none, says nobody sees internal comments there yet', async () => {
  const ui = await mount('settings.tsx', {
    answer: () => ok({ scope: 'space', groups: [], rev: 0, siteGroups: [], changed: null }),
  });
  assert.deepEqual(ui.messages(), [
    {
      appearance: 'information',
      title: null,
      text: 'No groups are set for the site, so nobody sees internal comments in this space yet. Until groups are chosen, only a Confluence administrator can change these settings.',
    },
  ]);
});

test('a settings answer whose hidden mark is not exactly true is refused, not read as no groups', async () => {
  const ui = await mount('settings.tsx', {
    answer: () =>
      ok({ scope: 'space', groups: [], rev: 0, siteGroups: [], siteHidden: 'yes', changed: null }),
  });
  assert.doesNotMatch(ui.text(), /nobody sees internal comments/);
  assert.deepEqual(
    ui.messages().map((m) => m.appearance),
    ['error'],
  );
});

test('emptying a list says nothing before the save: the save asks, when it must', async () => {
  for (const scope of ['site', 'space']) {
    const ui = await mount('settings.tsx', {
      answer: () => ok({ scope, groups: [staff], rev: 1, siteGroups: [], changed: null }),
    });
    await ui.press('Remove staff');
    assert.deepEqual(ui.messages(), [], scope);
    assert.deepEqual(region(ui, 'status'), ['Unsaved changes.'], scope);
  }
});

const endsAccess =
  "This save would end your own access. After it, no group that applies in this space would let you in, and you aren't a Confluence administrator, so you could no longer read internal comments here or change these settings. A Confluence administrator, or a space administrator who still has access here, could change them back.";
const confirm = 'Save and end my access';

/** The buttons that take the focus when they appear. */
const focused = (ui) =>
  ui
    .buttons()
    .filter((b) => b.node.props.autoFocus)
    .map((b) => b.label);

/** A space page whose saves are asked about until one is confirmed. */
const asking = (saved) =>
  mount('settings.tsx', {
    answer: (name, payload) => {
      if (name === 'settings')
        return ok({ scope: 'space', groups: [staff], rev: 1, siteGroups: [], changed: null });
      if (name === 'findGroups') return ok({ groups: [staff, legal] });
      return payload.confirmed === true ? saved : refused(endsAccess);
    },
  });

test("a save that would end the saver's own access asks first, and lands only once confirmed", async () => {
  const saved = deferred();
  const ui = await asking(saved.promise);
  await ui.press('Remove staff');
  assert.ok(!ui.labels().includes(confirm));
  await ui.press('Save');
  // The question, announced at once, as a warning: nothing failed, and nothing is saved.
  assert.deepEqual(ui.invokes.at(-1), { name: 'saveGroups', payload: { groupIds: [], rev: 1 } });
  assert.deepEqual(ui.messages(), [{ appearance: 'warning', title: null, text: endsAccess }]);
  assert.deepEqual(region(ui, 'alert'), [endsAccess]);
  assert.deepEqual(region(ui, 'status'), ['Unsaved changes.']);
  assert.ok(!ui.labels().includes('Reload'));
  assert.match(ui.text(), /No groups chosen\./);
  // Confirmed: the same list and revision, marked so, sent once however often it is pressed.
  await ui.pressTwice(confirm);
  assert.equal(ui.count('saveGroups'), 2);
  assert.deepEqual(ui.invokes.at(-1), {
    name: 'saveGroups',
    payload: { groupIds: [], rev: 1, confirmed: true },
  });
  // While it runs the question stays, its button busy and never disabled, so it keeps the focus;
  // the other buttons wait.
  assert.deepEqual(ui.messages(), [{ appearance: 'warning', title: null, text: endsAccess }]);
  assert.deepEqual([ui.button(confirm).loading, ui.button(confirm).disabled], [true, false]);
  assert.deepEqual([ui.button('Save').loading, ui.button('Save').disabled], [false, true]);
  assert.deepEqual(
    ['Search', 'Undo changes'].map((label) => ui.button(label).disabled),
    [true, true],
  );
  assert.deepEqual(focused(ui), []);
  const search = ui.button('Search').node;
  saved.resolve(
    ok({ scope: 'space', groups: [], rev: 2, siteGroups: [], siteHidden: true, changed: null }),
  );
  await tick();
  assert.deepEqual(
    ui.messages().map((m) => m.appearance),
    ['information', 'success'],
  );
  // The pressed button is gone: the focus goes to Search, put on the page anew to take it.
  assert.ok(!ui.labels().includes(confirm));
  assert.deepEqual(focused(ui), ['Search']);
  assert.notEqual(ui.button('Search').node, search);
});

test('the question goes with the choice it was about, and Save asks again', async () => {
  const ui = await asking(
    ok({ scope: 'space', groups: [], rev: 2, siteGroups: [], changed: null }),
  );
  await ui.press('Remove staff');
  await ui.press('Save');
  assert.ok(ui.labels().includes(confirm));
  // Another choice was never asked about: its confirmation can't be this one's.
  await ui.press('Undo changes');
  assert.deepEqual(ui.messages(), []);
  assert.ok(!ui.labels().includes(confirm));
  await ui.press('Remove staff');
  await ui.type('group-query', 'l');
  await ui.press('Search');
  await ui.press('Add legal');
  await ui.press('Save');
  assert.ok(ui.labels().includes(confirm));
  await ui.press('Remove legal');
  assert.ok(!ui.labels().includes(confirm));
  // Save, not the confirmation, never sends one, and stays where the focus is.
  await ui.press('Save');
  await ui.press('Save');
  assert.deepEqual(focused(ui), []);
  assert.deepEqual(
    ui.invokes.filter((i) => i.name === 'saveGroups').map((i) => i.payload.confirmed),
    [undefined, undefined, undefined, undefined],
  );
  assert.deepEqual(ui.messages(), [{ appearance: 'warning', title: null, text: endsAccess }]);
});

test('the confirmation is offered only for the list and revision the question was about', async () => {
  const first = deferred();
  let saves = 0;
  const ui = await mount('settings.tsx', {
    answer: (name) => {
      if (name === 'settings')
        return ok({
          scope: 'space',
          groups: [staff, legal],
          rev: 1,
          siteGroups: [],
          changed: null,
        });
      saves++;
      return saves === 1 ? first.promise : refused(endsAccess);
    },
  });
  await ui.press('Remove staff');
  // A press that beats the render that disables the list: the choice changes under the save.
  const removeLegal = ui.button('Remove legal').node;
  ui.button('Save').node.props.onClick();
  removeLegal.props.onClick();
  await tick();
  assert.deepEqual(ui.invokes.at(-1).payload, { groupIds: [legal.id], rev: 1 });
  first.resolve(refused(endsAccess));
  await tick();
  // The question was about [legal]; the page now shows no groups, so it isn't put to them.
  assert.match(ui.text(), /No groups chosen\./);
  assert.ok(!ui.labels().includes(confirm));
  assert.deepEqual(ui.messages(), []);
  assert.deepEqual(region(ui, 'alert'), []);
  // Save asks about what is shown, and that question is theirs to confirm.
  await ui.press('Save');
  assert.deepEqual(ui.invokes.at(-1).payload, { groupIds: [], rev: 1 });
  assert.ok(ui.labels().includes(confirm));
});

test('no render shows the confirmation beside another choice, and its button sends what was asked', async () => {
  const ui = await asking(
    ok({ scope: 'space', groups: [], rev: 2, siteGroups: [], siteHidden: true, changed: null }),
  );
  await ui.press('Remove staff');
  await ui.type('group-query', 'l');
  await ui.press('Search');
  await ui.press('Save');
  assert.ok(ui.labels().includes(confirm));
  // Every tree sent to the host while the choice changes under the question.
  const frames = [];
  const bridge = ui.bridge;
  ui.bridge = async (cmd, data) => {
    if (cmd === 'reconcile') {
      const labels = ui.labels(data.forgeDoc);
      frames.push([labels.includes(confirm), labels.filter((l) => l.startsWith('Remove'))]);
    }
    return bridge(cmd, data);
  };
  const held = ui.button(confirm).node;
  await ui.press('Add legal');
  assert.ok(frames.length > 0);
  assert.deepEqual(
    frames.filter(([question, chosen]) => question && chosen.length),
    [],
  );
  // The button of the asking render, pressed late: the list asked about, never the one shown.
  held.props.onClick();
  await tick();
  assert.deepEqual(ui.invokes.at(-1).payload, { groupIds: [], rev: 1, confirmed: true });
});

test('Search takes the focus in the render that puts it back, enabled, however the confirmation ends', async () => {
  for (const [name, answer] of [
    [
      'saved',
      ok({ scope: 'space', groups: [], rev: 2, siteGroups: [], siteHidden: true, changed: null }),
    ],
    ['failed', refused('Connection failed. Try again.')],
  ]) {
    const saved = deferred();
    const ui = await asking(saved.promise);
    await ui.press('Remove staff');
    await ui.press('Save');
    await ui.press(confirm);
    const before = ui.button('Search').node.key;
    // Every tree sent to the host as the confirmation ends: a host that shows each one must find
    // the new Search able to take the focus, since a disabled button can't.
    const frames = [];
    const bridge = ui.bridge;
    ui.bridge = async (cmd, data) => {
      if (cmd === 'reconcile') {
        const search = ui.button('Search', data.forgeDoc);
        frames.push([search.node.key !== before, search.node.props.autoFocus, search.disabled]);
      }
      return bridge(cmd, data);
    };
    saved.resolve(answer);
    await tick();
    assert.deepEqual(
      frames.find(([anew]) => anew),
      [true, true, false],
      name,
    );
  }
});

test('a confirmed save that fails says so and asks nothing more', async () => {
  const ui = await asking(refused('Someone else changed these groups. Reload to see them.'));
  await ui.press('Remove staff');
  await ui.press('Save');
  await ui.press(confirm);
  assert.deepEqual(ui.messages(), [
    {
      appearance: 'error',
      title: null,
      text: 'Someone else changed these groups. Reload to see them.',
    },
  ]);
  assert.ok(!ui.labels().includes(confirm));
  assert.ok(ui.labels().includes('Reload'));
  assert.deepEqual(focused(ui), ['Search']);
  // Only that once: the page loaded again puts Search back without the focus.
  await ui.press('Reload');
  assert.ok(ui.labels().includes('Remove staff'));
  assert.deepEqual(focused(ui), []);
});

test('a refusal on load is information with nothing to retry; a failure offers Try again', async () => {
  const refusal = await mount('settings.tsx', {
    answer: () => refused('Only space administrators can change these settings.'),
  });
  assert.equal(refusal.messages()[0].appearance, 'information');
  assert.deepEqual(refusal.labels(), []);
  const failure = await mount('settings.tsx', {
    answer: () => {
      throw Error('PRIVATE');
    },
  });
  assert.equal(failure.messages()[0].appearance, 'error');
  assert.doesNotMatch(failure.text(), /PRIVATE/);
  assert.deepEqual(failure.labels(), ['Try again']);
});

test('a save refused for a concurrent change says so and keeps the choice', async () => {
  const ui = await mount('settings.tsx', {
    answer: (name) =>
      name === 'settings'
        ? ok({ scope: 'site', groups: [staff], rev: 1, siteGroups: [], changed: null })
        : refused('Someone else changed these groups. Reload to see them.'),
  });
  await ui.press('Remove staff');
  await ui.press('Save');
  assert.deepEqual(ui.messages(), [
    {
      appearance: 'error',
      title: null,
      text: 'Someone else changed these groups. Reload to see them.',
    },
  ]);
  assert.match(ui.text(), /No groups chosen\./);
  await ui.press('Undo changes');
  assert.ok(ui.labels().includes('Remove staff'));
});

test('"Saved." goes once the list changes again, and nothing changes while a save runs', async () => {
  const saved = deferred();
  const ui = await mount('settings.tsx', {
    answer: (name) => {
      if (name === 'settings')
        return ok({ scope: 'site', groups: [staff], rev: 1, siteGroups: [], changed: null });
      if (name === 'findGroups') return ok({ groups: [staff, legal] });
      return saved.promise;
    },
  });
  await ui.type('group-query', 'a');
  await ui.press('Search');
  await ui.press('Add legal');
  await ui.press('Save');
  assert.equal(ui.button('Remove staff').disabled, true);
  saved.resolve(
    ok({ scope: 'site', groups: [staff, legal], rev: 2, siteGroups: [], changed: null }),
  );
  await tick();
  assert.equal(ui.messages()[0].text, 'Saved.');
  await ui.press('Remove legal');
  assert.deepEqual(ui.messages(), []);
});

test('search says when every match is chosen, and when it shows only the first 20', async () => {
  const twenty = Array.from({ length: 20 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(100 + i).padStart(12, '0')}`,
    name: `team${i}`,
  }));
  const ui = await mount('settings.tsx', {
    answer: (name, payload) => {
      if (name === 'settings')
        return ok({ scope: 'site', groups: [staff], rev: 1, siteGroups: [], changed: null });
      return ok({ groups: payload.query === 'staff' ? [staff] : twenty });
    },
  });
  await ui.type('group-query', 'staff');
  await ui.press('Search');
  assert.match(ui.text(), /Every matching group is already chosen\./);
  await ui.type('group-query', 'team');
  await ui.press('Search');
  assert.match(ui.text(), /Showing the first 20 matches\. Type more of the name to narrow them\./);
});

test('a save refused for a change elsewhere offers Reload, which loads the list again', async () => {
  let loads = 0;
  const ui = await mount('settings.tsx', {
    answer: (name) => {
      if (name === 'settings') {
        loads++;
        return ok({
          scope: 'site',
          groups: loads > 1 ? [legal] : [staff],
          rev: loads,
          siteGroups: [],
          changed: null,
        });
      }
      return refused('Someone else changed these groups. Reload to see them.');
    },
  });
  await ui.press('Remove staff');
  await ui.press('Save');
  await ui.press('Reload');
  assert.ok(ui.labels().includes('Remove legal'));
});

test('the page says who last changed the list and when, or that a former user did', async () => {
  const at = '2026-12-01T09:30:00.000Z';
  const ui = await mount('settings.tsx', {
    answer: () =>
      ok({ scope: 'site', groups: [staff], rev: 2, siteGroups: [], changed: { by: 'acc-1', at } }),
  });
  assert.match(ui.text(), /Last changed by/);
  assert.deepEqual(
    ui.all('User').map((u) => u.props.accountId),
    ['acc-1'],
  );
  assert.match(ui.text(), /2026/);
  const former = await mount('settings.tsx', {
    answer: () =>
      ok({ scope: 'site', groups: [staff], rev: 2, siteGroups: [], changed: { by: null, at } }),
  });
  assert.match(former.text(), /Last changed by a former user on/);
  assert.deepEqual(former.all('User'), []);
  const never = await mount('settings.tsx', {
    answer: () => ok({ scope: 'site', groups: [], rev: 0, siteGroups: [], changed: null }),
  });
  assert.doesNotMatch(never.text(), /Last changed/);
});

const changedElsewhere = 'Someone else changed these groups. Reload to see them.';
const groupGone = 'One of the groups no longer exists. Reload and choose again.';
const view = (groups, rev, more = {}) =>
  ok({ scope: 'site', groups, rev, siteGroups: [], changed: null, ...more });
const region = (ui, role) =>
  ui
    .all('Box')
    .filter((b) => b.props.role === role)
    .map((b) => ui.textOf(b))
    .filter(Boolean);

test('an unreadable list says so, and Save replaces it, also with no groups', async () => {
  const ui = await mount('settings.tsx', {
    answer: (name) =>
      name === 'settings'
        ? view([], 7, { unreadable: true })
        : view([], 8, { changed: { by: 'acc-1', at: '2026-12-01T09:30:00Z' } }),
  });
  assert.deepEqual(ui.messages(), [
    {
      appearance: 'warning',
      title: null,
      text: "The stored group list couldn't be read, so nobody sees internal comments here. Choose the groups and save to replace it.",
    },
  ]);
  assert.match(ui.text(), /Unsaved changes\./);
  assert.equal(ui.button('Save').disabled, false);
  await ui.press('Save');
  assert.deepEqual(ui.invokes.at(-1), { name: 'saveGroups', payload: { groupIds: [], rev: 7 } });
  assert.deepEqual(ui.messages(), [{ appearance: 'success', title: null, text: 'Saved.' }]);
  assert.doesNotMatch(ui.text(), /Unsaved changes/);
});

test('a group deleted on the site is marked, and can be removed', async () => {
  const ui = await mount('settings.tsx', {
    answer: () => view([staff, { ...legal, gone: true }], 2),
  });
  assert.match(ui.text(), /legal \(no longer exists\)/);
  assert.doesNotMatch(ui.text(), /staff \(no longer exists\)/);
  await ui.press('Remove legal');
  await ui.press('Save');
  assert.deepEqual(ui.invokes.at(-1), {
    name: 'saveGroups',
    payload: { groupIds: [staff.id], rev: 2 },
  });
});

test('Reload shows the stored list with the old problem and its Reload gone', async () => {
  let loads = 0;
  const ui = await mount('settings.tsx', {
    answer: (name) =>
      name === 'settings'
        ? view(++loads > 1 ? [legal] : [staff], loads)
        : refused(changedElsewhere),
  });
  await ui.press('Remove staff');
  await ui.press('Save');
  assert.deepEqual(region(ui, 'alert'), [changedElsewhere]);
  await ui.press('Reload');
  assert.ok(ui.labels().includes('Remove legal'));
  assert.deepEqual(ui.messages(), []);
  assert.ok(!ui.labels().includes('Reload'));
});

test('Reload is offered only where the stored list may differ from the one shown', async () => {
  for (const [message, reload] of [
    [changedElsewhere, true],
    [groupGone, true],
    ['App storage is unavailable. Try again shortly.', false],
    ['A list can have at most 20 groups.', false],
    ['Confluence is busy (HTTP 429). Try again later.', false],
  ]) {
    const ui = await mount('settings.tsx', {
      answer: (name) => (name === 'settings' ? view([staff], 1) : refused(message)),
    });
    await ui.press('Remove staff');
    await ui.press('Save');
    assert.deepEqual(region(ui, 'alert'), [message]);
    assert.equal(ui.labels().includes('Reload'), reload, message);
    // The choice is still there to save again.
    assert.match(ui.text(), /No groups chosen\./);
    assert.equal(ui.button('Save').disabled, false);
  }
});

test('a search that fails says so by the search, keeps the choice and offers no Reload', async () => {
  const ui = await mount('settings.tsx', {
    answer: (name, payload) => {
      if (name === 'settings') return view([staff], 1);
      return payload.query ? ok({ groups: [legal] }) : refused('Type part of a group name.');
    },
  });
  await ui.type('group-query', 'l');
  await ui.press('Search');
  await ui.press('Add legal');
  await ui.type('group-query', '');
  await ui.press('Search');
  assert.deepEqual(region(ui, 'alert'), ['Type part of a group name.']);
  assert.ok(!ui.labels().includes('Reload'));
  assert.ok(ui.labels().includes('Remove legal'));
  // The next search that works clears it.
  await ui.type('group-query', 'l');
  await ui.press('Search');
  assert.deepEqual(region(ui, 'alert'), []);
});

test('a choice not yet saved says so, until it is saved or undone', async () => {
  const unsavedLine = /Unsaved changes\./;
  const ui = await mount('settings.tsx', {
    answer: (name) => {
      if (name === 'settings') return view([staff], 1);
      if (name === 'findGroups') return ok({ groups: [legal] });
      return view([staff, legal], 2);
    },
  });
  assert.doesNotMatch(ui.text(), unsavedLine);
  await ui.press('Remove staff');
  assert.match(ui.text(), unsavedLine);
  assert.deepEqual(region(ui, 'status'), ['Unsaved changes.']);
  await ui.press('Undo changes');
  assert.doesNotMatch(ui.text(), unsavedLine);
  await ui.type('group-query', 'l');
  await ui.press('Search');
  await ui.press('Add legal');
  assert.match(ui.text(), unsavedLine);
  await ui.press('Save');
  assert.doesNotMatch(ui.text(), unsavedLine);
  assert.deepEqual(region(ui, 'status'), ['Saved.']);
});

test('a save whose answer was lost offers no Reload; Save again sends the same list and revision', async () => {
  let saves = 0;
  const ui = await mount('settings.tsx', {
    answer: (name) => {
      if (name === 'settings') return view([staff], 1);
      if (++saves === 1) throw Error('socket hang up');
      return view([], 2);
    },
  });
  await ui.press('Remove staff');
  await ui.press('Save');
  assert.deepEqual(region(ui, 'alert'), ['Connection failed. Try again.']);
  assert.ok(!ui.labels().includes('Reload'));
  await ui.press('Save');
  assert.deepEqual(
    ui.invokes.filter((i) => i.name === 'saveGroups').map((i) => i.payload),
    [
      { groupIds: [], rev: 1 },
      { groupIds: [], rev: 1 },
    ],
  );
  assert.deepEqual(ui.messages(), [{ appearance: 'success', title: null, text: 'Saved.' }]);
});

test('Save waits for a search and Search for a save: each is disabled while the other runs', async () => {
  const searching = deferred();
  const saving = deferred();
  let searches = 0;
  const ui = await mount('settings.tsx', {
    answer: (name) => {
      if (name === 'settings') return view([staff], 1);
      if (name === 'findGroups')
        return ++searches === 1 ? ok({ groups: [legal] }) : searching.promise;
      return saving.promise;
    },
  });
  await ui.type('group-query', 'l');
  await ui.press('Search');
  await ui.press('Add legal');
  assert.equal(ui.button('Save').disabled, false);
  await ui.press('Search');
  assert.equal(ui.button('Save').disabled, true);
  await ui.press('Save');
  assert.equal(ui.count('saveGroups'), 0);
  searching.resolve(ok({ groups: [legal] }));
  await tick();
  assert.equal(ui.button('Save').disabled, false);
  assert.equal(ui.button('Search').disabled, false);
  await ui.press('Save');
  assert.equal(ui.count('saveGroups'), 1);
  assert.equal(ui.button('Search').disabled, true);
  await ui.press('Search');
  assert.equal(ui.count('findGroups'), 2);
  saving.resolve(view([staff, legal], 2));
  await tick();
  assert.equal(ui.button('Search').disabled, false);
});

test('a failed load that no retry can change offers no Try again', async () => {
  for (const message of [
    'Open these settings from a Confluence space.',
    'The stored group list is unreadable. A Confluence administrator can replace it in its settings.',
    'You belong to more groups than this app can check. Ask a Confluence administrator.',
  ]) {
    const ui = await mount('settings.tsx', { answer: () => refused(message) });
    assert.deepEqual(ui.messages(), [{ appearance: 'error', title: null, text: message }]);
    assert.deepEqual(ui.labels(), [], message);
  }
});

test("Undo changes after someone else's change keeps the message and its Reload: the list shown is still not the stored one", async () => {
  const ui = await mount('settings.tsx', {
    answer: (name) => (name === 'settings' ? view([staff], 1) : refused(changedElsewhere)),
  });
  await ui.press('Remove staff');
  await ui.press('Save');
  await ui.press('Undo changes');
  assert.ok(ui.labels().includes('Remove staff'));
  assert.deepEqual(region(ui, 'alert'), [changedElsewhere]);
  assert.ok(ui.labels().includes('Reload'));
  // Another choice keeps it too; only Reload shows the stored list.
  await ui.press('Remove staff');
  assert.deepEqual(region(ui, 'alert'), [changedElsewhere]);
  assert.ok(ui.labels().includes('Reload'));
});

test('a search problem goes when a group is chosen or the page reloads, and takes the earlier results with it', async () => {
  const ui = await mount('settings.tsx', {
    answer: (name, payload) => {
      if (name === 'settings') return view([staff], 1);
      if (name === 'saveGroups') return refused(changedElsewhere);
      return payload.query ? ok({ groups: [legal] }) : refused('Type part of a group name.');
    },
  });
  const failedSearch = async () => {
    await ui.type('group-query', '');
    await ui.press('Search');
    assert.equal(region(ui, 'alert')[0], 'Type part of a group name.');
  };
  await ui.type('group-query', 'l');
  await ui.press('Search');
  assert.ok(ui.labels().includes('Add legal'));
  // The failed search answered nothing: what the search before it found is not offered as its result.
  await failedSearch();
  assert.ok(!ui.labels().includes('Add legal'));
  // Choosing a group answers the page, so the old problem goes.
  await ui.press('Remove staff');
  assert.deepEqual(region(ui, 'alert'), []);
  // Reload starts the page again: neither the save's problem nor the search's stays.
  await ui.press('Save');
  await failedSearch();
  assert.deepEqual(region(ui, 'alert'), ['Type part of a group name.', changedElsewhere]);
  await ui.press('Reload');
  assert.deepEqual(region(ui, 'alert'), []);
  assert.ok(ui.labels().includes('Remove staff'));
});

test('a group name typed faster than the page renders is searched whole, and stays through a reload', async () => {
  const ui = await mount('settings.tsx', {
    answer: (name) => {
      if (name === 'settings')
        return ok({ scope: 'site', groups: [staff], rev: 3, siteGroups: [], changed: null });
      if (name === 'findGroups') return ok({ groups: [legal] });
      return refused('Someone else changed these groups. Reload to see them.');
    },
  });
  const field = hostField(ui, 'group-query');
  await field.type('legal');
  field.settle();
  assert.equal(field.shown(), 'legal');
  // Search as the page still holds it, rendered before the last key.
  const { onClick } = ui.button('Search').node.props;
  await field.press('s');
  onClick();
  await tick();
  assert.deepEqual(ui.invokes.at(-1), { name: 'findGroups', payload: { query: 'legals' } });
  await ui.press('Add legal');
  await ui.press('Save');
  await ui.press('Reload');
  field.settle();
  assert.equal(field.shown(), 'legals');
});
