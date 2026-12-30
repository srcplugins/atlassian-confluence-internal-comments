// The real src/byline.tsx through the real @forge/react reconciler against a fake host bridge:
// what the popup shows for each answer (spec, States), and that each write runs once per click.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { deferred, mount, ok, refused, tick } from './support/ui-render.mjs';
import { hasId, hostField } from './support/host-field.mjs';

const denied = "You can't see internal comments on this page.";
const comment = (id, text, more = {}) => ({
  id,
  author: 'alice',
  createdAt: '2026-12-12T10:00:00.000Z',
  editedAt: null,
  text,
  rev: 1,
  mine: true,
  ...more,
});
const thread = (comments, cursor = null) => ok({ comments, cursor });

test('loading, then the empty state with the add form', async () => {
  const answer = deferred();
  const ui = await mount('byline.tsx', { answer: () => answer.promise });
  assert.equal(ui.spinner(), 'Loading internal comments');
  answer.resolve(thread([]));
  await tick();
  assert.match(ui.text(), /No internal comments yet\./);
  assert.ok(ui.labels().includes('Add internal comment'));
});

test('a refusal shows only the message: no thread, no form, no retry', async () => {
  const ui = await mount('byline.tsx', { answer: () => refused(denied) });
  assert.deepEqual(ui.messages(), [{ appearance: 'information', title: null, text: denied }]);
  assert.deepEqual(ui.labels(), []);
});

test('a failure is never shown as an empty thread, and Try again reloads', async () => {
  for (const first of [
    () => refused('Confluence is busy (HTTP 429). Try again later.'),
    () => {
      throw Error('socket hang up');
    },
    () => ok({ comments: 'nope', cursor: null }),
  ]) {
    const ui = await mount('byline.tsx', {
      answer: (_n, _p, n) => (n === 1 ? first() : thread([comment('c1', 'Back again')])),
    });
    assert.doesNotMatch(ui.text(), /No internal comments yet|socket/);
    assert.equal(ui.messages()[0].appearance, 'error');
    await ui.press('Try again');
    assert.match(ui.text(), /Back again/);
  }
});

test("each comment shows its author, date and text; only one's own have Edit and Delete", async () => {
  const ui = await mount('byline.tsx', {
    answer: () =>
      thread([
        comment('c1', 'Mine', { editedAt: '2026-12-12T11:00:00.000Z' }),
        comment('c2', 'Theirs', { author: 'bob', mine: false }),
        comment('c3', 'Gone', { author: null, mine: false }),
      ]),
  });
  assert.deepEqual(
    ui.all('User').map((u) => u.props.accountId),
    ['alice', 'bob'],
  );
  assert.match(ui.text(), /12 Dec 2026, 10:00 \(edited\)/);
  assert.match(ui.text(), /Former user/);
  assert.equal(ui.labels().filter((l) => l === 'Edit').length, 1);
  assert.equal(ui.labels().filter((l) => l === 'Delete').length, 1);
});

test('add sends the typed text once however often it is clicked, then clears the form', async () => {
  const added = deferred();
  const ui = await mount('byline.tsx', {
    answer: (name) => (name === 'list' ? thread([]) : added.promise),
  });
  await ui.type('comment', 'Refund approved');
  assert.match(ui.text(), /15 \/ 2000/);
  await ui.pressTwice('Add internal comment');
  const adds = ui.invokes.filter((i) => i.name === 'add');
  assert.equal(adds.length, 1);
  assert.equal(adds[0].payload.text, 'Refund approved');
  assert.match(adds[0].payload.key, uuid);
  added.resolve(ok(comment('c9', 'Refund approved')));
  await tick();
  assert.match(ui.text(), /Refund approved/);
  assert.doesNotMatch(ui.text(), /No internal comments yet/);
  assert.match(ui.text(), /0 \/ 2000/);
});

test('a refused add keeps the text and says why', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name) =>
      name === 'list' ? thread([]) : refused('A comment can have at most 2000 characters.'),
  });
  await ui.type('comment', 'Too long');
  await ui.press('Add internal comment');
  assert.deepEqual(ui.messages(), [
    { appearance: 'error', title: null, text: 'A comment can have at most 2000 characters.' },
  ]);
  assert.match(ui.text(), /8 \/ 2000/);
});

test('access lost while open: the next write shows the refusal in place of the thread', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name) => (name === 'list' ? thread([comment('c1', 'Secret')]) : refused(denied)),
  });
  await ui.type('comment', 'More');
  await ui.press('Add internal comment');
  assert.doesNotMatch(ui.text(), /Secret/);
  assert.deepEqual(ui.labels(), []);
});

test('edit sends the revision seen and shows the saved text', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name, payload) =>
      name === 'list'
        ? thread([comment('c1', 'Draft')])
        : ok(comment('c1', payload.text, { rev: 2, editedAt: '2026-12-12T12:00:00.000Z' })),
  });
  await ui.press('Edit');
  await ui.type('edit-c1', 'Final');
  await ui.press('Save');
  assert.deepEqual(ui.invokes.at(-1), {
    name: 'edit',
    payload: { id: 'c1', rev: 1, text: 'Final' },
  });
  assert.match(ui.text(), /Final/);
  assert.match(ui.text(), /\(edited\)/);
  assert.ok(!ui.labels().includes('Save'));
});

test('delete asks first; Cancel keeps the comment, Delete removes it', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name) => (name === 'list' ? thread([comment('c1', 'Oops')]) : ok({ id: 'c1' })),
  });
  await ui.press('Delete');
  assert.match(ui.text(), /Delete this comment\? This can't be undone\./);
  assert.equal(ui.count('remove'), 0);
  await ui.press('Cancel');
  assert.match(ui.text(), /Oops/);
  await ui.press('Delete');
  await ui.pressTwice('Delete');
  assert.equal(ui.count('remove'), 1);
  assert.deepEqual(ui.invokes.at(-1), { name: 'remove', payload: { id: 'c1', rev: 1 } });
  assert.doesNotMatch(ui.text(), /Oops/);
  assert.match(ui.text(), /No internal comments yet\./);
});

test('Show more appends the next page with its cursor', async () => {
  const ui = await mount('byline.tsx', {
    answer: (_name, payload) =>
      payload.cursor === 'next'
        ? thread([comment('c2', 'Second', { mine: false })])
        : thread([comment('c1', 'First')], 'next'),
  });
  await ui.press('Show more');
  assert.deepEqual(ui.invokes.at(-1), { name: 'list', payload: { cursor: 'next' } });
  assert.match(ui.text(), /First.*Second/s);
  assert.ok(!ui.labels().includes('Show more'));
});

const notSetUp =
  "Internal comments aren't set up yet. A Confluence administrator chooses the groups in Confluence administration.";
const unlicensed =
  'Internal Comments for Confluence has no active subscription on this site. A site administrator can subscribe in Atlassian Administration.';

test('not set up or unsubscribed, on load or on a write: the message alone, as information', async () => {
  for (const message of [notSetUp, unlicensed]) {
    const onLoad = await mount('byline.tsx', { answer: () => refused(message) });
    assert.deepEqual(onLoad.messages(), [
      { appearance: 'information', title: null, text: message },
    ]);
    assert.deepEqual(onLoad.labels(), []);
    const onWrite = await mount('byline.tsx', {
      answer: (name) => (name === 'list' ? thread([comment('c1', 'Secret')]) : refused(message)),
    });
    await onWrite.type('comment', 'More');
    await onWrite.press('Add internal comment');
    assert.doesNotMatch(onWrite.text(), /Secret/);
    assert.deepEqual(onWrite.labels(), []);
  }
});

test('a comment added while older pages are unloaded keeps the thread oldest first', async () => {
  const at = (h) => `2026-12-12T${h}:00:00.000Z`;
  const ui = await mount('byline.tsx', {
    answer: (name, payload) => {
      if (name === 'add') return ok(comment('new', 'Newest', { createdAt: at(12) }));
      if (payload.cursor === 'next')
        return thread([
          comment('c2', 'Older', { createdAt: at(11), mine: false }),
          comment('new', 'Newest', { createdAt: at(12) }),
        ]);
      return thread([comment('c1', 'Oldest', { createdAt: at(10), mine: false })], 'next');
    },
  });
  await ui.type('comment', 'Newest');
  await ui.press('Add internal comment');
  assert.doesNotMatch(ui.text(), /Oldest.*Newest/s);
  assert.match(ui.text(), /Show more/);
  await ui.press('Show more');
  assert.match(ui.text(), /Oldest.*Older.*Newest/s);
});

test('a comment deleted in another window leaves the thread when deleted here', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name) =>
      name === 'list'
        ? thread([comment('c1', 'Ghost')])
        : refused('This comment no longer exists.'),
  });
  await ui.press('Delete');
  await ui.press('Delete');
  assert.doesNotMatch(ui.text(), /Ghost/);
});

test('while one write runs, the other write buttons are disabled', async () => {
  const more = deferred();
  const ui = await mount('byline.tsx', {
    answer: (name, payload) =>
      payload.cursor ? more.promise : thread([comment('c1', 'First')], 'next'),
  });
  await ui.press('Show more');
  assert.equal(ui.button('Add internal comment').disabled, true);
  more.resolve(thread([]));
  await tick();
  assert.equal(ui.button('Add internal comment').disabled, false);
});

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('an add sent again after a lost answer carries the same key, so it is stored once; new text gets a new key', async () => {
  for (const fail of [
    () => {
      throw Error('socket hang up');
    },
    () => refused('App storage is unavailable. Try again shortly.'),
  ]) {
    let adds = 0;
    const ui = await mount('byline.tsx', {
      answer: (name, payload) =>
        name === 'list'
          ? thread([])
          : ++adds === 1
            ? fail()
            : ok(comment(payload.key, payload.text)),
    });
    await ui.type('comment', 'Refund approved');
    await ui.press('Add internal comment');
    assert.equal(
      ui.messages()[0].text,
      "The answer didn't arrive, so your comment may or may not be saved. Select Add internal comment again: it won't be added twice.",
    );
    await ui.press('Add internal comment');
    const [first, again] = ui.invokes.filter((i) => i.name === 'add');
    assert.match(first.payload.key, uuid);
    assert.deepEqual(again.payload, first.payload);
    assert.match(ui.text(), /Refund approved/);
    // The next comment is a new one.
    await ui.type('comment', 'Second');
    await ui.press('Add internal comment');
    const third = ui.invokes.filter((i) => i.name === 'add')[2];
    assert.notEqual(third.payload.key, first.payload.key);
  }
});

test('changing the text after a lost answer makes it a new comment, with a new key', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name) => {
      if (name === 'list') return thread([]);
      throw Error('socket hang up');
    },
  });
  await ui.type('comment', 'Refund approved');
  await ui.press('Add internal comment');
  await ui.type('comment', 'Refund approved, sent');
  await ui.press('Add internal comment');
  const [first, second] = ui.invokes.filter((i) => i.name === 'add');
  assert.notEqual(second.payload.key, first.payload.key);
});

const gone = 'This comment no longer exists.';
const region = (ui, role) =>
  ui
    .all('Box')
    .filter((b) => b.props.role === role)
    .map((b) => ui.textOf(b))
    .filter(Boolean);
/** The box of the comment whose text is `text`. */
const boxOf = (ui, text) =>
  ui.all('Box').find((b) => b.props.padding && ui.textOf(b).includes(text));
const pressIn = async (ui, text, label) => {
  ui.button(label, boxOf(ui, text)).node.props.onClick();
  await tick();
};

test('an edit of a comment deleted elsewhere removes it and says so; the others keep Edit and Delete', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name) =>
      name === 'list' ? thread([comment('c1', 'First'), comment('c2', 'Second')]) : refused(gone),
  });
  await pressIn(ui, 'First', 'Edit');
  await ui.type('edit-c1', 'First, fixed');
  await ui.press('Save');
  assert.doesNotMatch(ui.text(), /First/);
  assert.deepEqual(ui.messages(), [{ appearance: 'error', title: null, text: gone }]);
  assert.deepEqual(ui.labels(boxOf(ui, 'Second')), ['Edit', 'Delete']);
});

test('Refresh with an edit or a delete confirmation open: one for a comment no longer there is closed', async () => {
  for (const open of ['Edit', 'Delete']) {
    let lists = 0;
    const ui = await mount('byline.tsx', {
      answer: () =>
        ++lists === 1
          ? thread([comment('c1', 'First'), comment('c2', 'Second')])
          : thread([comment('c2', 'Second')]),
    });
    await pressIn(ui, 'First', open);
    await ui.press('Refresh');
    assert.deepEqual(ui.labels(boxOf(ui, 'Second')), ['Edit', 'Delete'], open);
    // The whole thread was read: the comment is nowhere further on.
    assert.deepEqual(region(ui, 'status'), [], open);
  }
});

test('Refresh keeps an open edit of a comment still there, and Save sends the revision just read', async () => {
  let lists = 0;
  const ui = await mount('byline.tsx', {
    answer: (name, payload) => {
      if (name === 'list') return thread([comment('c1', 'Draft', { rev: ++lists })]);
      return ok(comment('c1', payload.text, { rev: payload.rev + 1 }));
    },
  });
  await ui.press('Edit');
  await ui.type('edit-c1', 'Final');
  await ui.press('Refresh');
  await ui.press('Save');
  assert.deepEqual(ui.invokes.at(-1), {
    name: 'edit',
    payload: { id: 'c1', rev: 2, text: 'Final' },
  });
});

test('a problem with one comment is announced beside it; one with the form, by the form', async () => {
  const changed = 'This comment changed in another window. Refresh to see it.';
  const ui = await mount('byline.tsx', {
    answer: (name) => {
      if (name === 'list') return thread([comment('c1', 'First'), comment('c2', 'Second')]);
      return refused(name === 'edit' ? changed : 'Write a comment first.');
    },
  });
  assert.deepEqual(region(ui, 'alert'), []);
  await pressIn(ui, 'Second', 'Edit');
  await ui.press('Save');
  assert.deepEqual(region(ui, 'alert'), [changed]);
  const alertIn = (text) =>
    ui.all('Box', boxOf(ui, text)).filter((b) => b.props.role === 'alert' && ui.textOf(b));
  assert.equal(alertIn('Second').length, 1);
  assert.equal(alertIn('First').length, 0);
  // The typed text stays, to save again after Refresh.
  assert.ok(ui.labels().includes('Save'));
  await ui.press('Add internal comment');
  assert.deepEqual(region(ui, 'alert'), ['Write a comment first.']);
  assert.equal(alertIn('Second').length, 0);
});

test('a delete that fails says so beside its comment', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name) =>
      name === 'list'
        ? thread([comment('c1', 'First'), comment('c2', 'Second')])
        : refused('App storage is unavailable. Try again shortly.'),
  });
  await pressIn(ui, 'First', 'Delete');
  await ui.press('Delete');
  const inFirst = ui.all('Box', boxOf(ui, 'First')).filter((b) => b.props.role === 'alert');
  assert.deepEqual(
    inFirst.map((b) => ui.textOf(b)),
    ['App storage is unavailable. Try again shortly.'],
  );
});

test('a notice that is no problem is a status, not an alert', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name) =>
      name === 'list'
        ? thread([comment('c1', 'Oldest', { mine: false })], 'next')
        : ok(comment('new', 'Newest')),
  });
  await ui.type('comment', 'Newest');
  await ui.press('Add internal comment');
  assert.deepEqual(region(ui, 'status'), [
    'Your comment was added at the end of the thread. Show more to reach it.',
  ]);
  assert.deepEqual(region(ui, 'alert'), []);
});

test('focus follows the controls that replace the pressed one', async () => {
  const focused = (ui) =>
    ui
      .buttons()
      .filter((b) => b.node.props.autoFocus)
      .map((b) => b.label);
  const ui = await mount('byline.tsx', {
    answer: (name, payload) =>
      name === 'list'
        ? thread([comment('c1', 'First'), comment('c2', 'Second')])
        : ok(comment('c2', payload.text, { rev: 2 })),
  });
  assert.deepEqual(focused(ui), []);
  // Delete opens the confirmation: focus goes to its Cancel, never to Delete.
  await pressIn(ui, 'Second', 'Delete');
  assert.deepEqual(focused(ui), ['Cancel']);
  // Cancel brings the comment's own Edit back with the focus.
  await ui.press('Cancel');
  assert.deepEqual(focused(ui), ['Edit']);
  assert.equal(ui.button('Edit', boxOf(ui, 'Second')).node.props.autoFocus, true);
  assert.ok(!ui.button('Edit', boxOf(ui, 'First')).node.props.autoFocus);
  // The same after an edit is cancelled, and after one is saved.
  await pressIn(ui, 'First', 'Edit');
  assert.deepEqual(focused(ui), []);
  await ui.press('Cancel');
  assert.equal(ui.button('Edit', boxOf(ui, 'First')).node.props.autoFocus, true);
  await pressIn(ui, 'Second', 'Edit');
  await ui.type('edit-c2', 'Second, fixed');
  await ui.press('Save');
  assert.equal(ui.button('Edit', boxOf(ui, 'Second, fixed')).node.props.autoFocus, true);
  assert.ok(!ui.button('Edit', boxOf(ui, 'First')).node.props.autoFocus);
});

test('while a write runs, Cancel and Refresh are disabled and do nothing', async () => {
  for (const [open, confirm, call] of [
    ['Edit', 'Save', 'edit'],
    ['Delete', 'Delete', 'remove'],
  ]) {
    const answer = deferred();
    const ui = await mount('byline.tsx', {
      answer: (name) => (name === 'list' ? thread([comment('c1', 'Draft')]) : answer.promise),
    });
    assert.equal(ui.button('Refresh').disabled, false);
    await ui.press(open);
    assert.equal(ui.button('Cancel').disabled, false);
    await ui.press(confirm);
    assert.equal(ui.button('Cancel').disabled, true, `Cancel while ${call} runs`);
    assert.equal(ui.button('Refresh').disabled, true, `Refresh while ${call} runs`);
    await ui.press('Cancel');
    await ui.press('Refresh');
    // Still the form or the confirmation, still waiting, and the thread was not read again.
    assert.equal(ui.button(confirm).loading, true);
    assert.equal(ui.count('list'), 1);
    answer.resolve(refused('App storage is unavailable. Try again shortly.'));
    await tick();
    assert.equal(ui.button('Cancel').disabled, false);
    assert.equal(ui.button('Refresh').disabled, false);
  }
});

test('Refresh waits for an add: an older read of the thread never replaces the added comment', async () => {
  const added = deferred();
  const ui = await mount('byline.tsx', {
    answer: (name) => (name === 'add' ? added.promise : thread([])),
  });
  await ui.type('comment', 'Refund approved');
  await ui.press('Add internal comment');
  assert.equal(ui.button('Refresh').disabled, true);
  await ui.press('Refresh');
  added.resolve(ok(comment('c9', 'Refund approved')));
  await tick();
  assert.equal(ui.count('list'), 1);
  assert.match(ui.text(), /Refund approved/);
});

test("an answer no retry can change closes what asked: someone else's comment keeps no Save or Delete", async () => {
  const notYours = 'You can only change your own comments.';
  for (const [open, confirm] of [
    ['Edit', 'Save'],
    ['Delete', 'Delete'],
  ]) {
    const ui = await mount('byline.tsx', {
      answer: (name) => (name === 'list' ? thread([comment('c1', 'Draft')]) : refused(notYours)),
    });
    await ui.press(open);
    await ui.press(confirm);
    assert.deepEqual(region(ui, 'alert'), [notYours]);
    assert.deepEqual(ui.labels(boxOf(ui, 'Draft')), ['Edit', 'Delete']);
  }
});

test('a failed load that no retry can change offers no Try again', async () => {
  for (const message of [
    'Open internal comments from a Confluence page or blog post.',
    'The stored group list is unreadable. A Confluence administrator can replace it in its settings.',
    'You belong to more groups than this app can check. Ask a Confluence administrator.',
  ]) {
    const ui = await mount('byline.tsx', { answer: () => refused(message) });
    assert.deepEqual(ui.messages(), [{ appearance: 'error', title: null, text: message }]);
    assert.deepEqual(ui.labels(), [], message);
  }
});

// A thread of 60, oldest first, read 50 at a time; `without` are deleted before the second read on.
const furtherOn = 'The comment you had open is further on in the thread. Show more to reach it.';
const long = (without = []) => {
  let reads = 0;
  const all = Array.from({ length: 60 }, (_, i) =>
    comment(`c${i}`, `Text ${i}.`, {
      createdAt: new Date(Date.UTC(2026, 11, 12, 10, i)).toISOString(),
    }),
  );
  return (name, payload) => {
    if (name !== 'list') return ok(comment(payload.id, payload.text, { rev: payload.rev + 1 }));
    if (!payload.cursor) reads++;
    const left = reads === 1 ? all : all.filter((c) => !without.includes(c.id));
    const from = payload.cursor ? 50 : 0;
    const page = left.slice(from, from + 50);
    return thread(page, from + 50 < left.length ? 'next' : null);
  };
};
const editValue = (ui, id) =>
  ui.all('TextArea').find((t) => String(t.props.id).endsWith(`edit-${id}`))?.props.defaultValue;

test('Refresh keeps an edit open on a comment beyond the comments it read: Show more brings it back with the typed text', async () => {
  const ui = await mount('byline.tsx', { answer: long() });
  await ui.press('Show more');
  await pressIn(ui, 'Text 55.', 'Edit');
  await ui.type('edit-c55', 'Typed');
  await ui.press('Refresh');
  assert.equal(boxOf(ui, 'Text 55.'), undefined);
  assert.deepEqual(region(ui, 'status'), [furtherOn]);
  // Nothing shown is being changed, so the comments shown keep their Edit and Delete.
  assert.deepEqual(ui.labels(boxOf(ui, 'Text 3.')), ['Edit', 'Delete']);
  // A second Refresh, with the comment unloaded, keeps it too.
  await ui.press('Refresh');
  assert.deepEqual(region(ui, 'status'), [furtherOn]);
  await ui.press('Show more');
  assert.equal(editValue(ui, 'c55'), 'Typed');
  assert.deepEqual(region(ui, 'status'), []);
  assert.deepEqual(ui.labels(boxOf(ui, 'Text 3.')), []);
  await ui.press('Save');
  assert.deepEqual(ui.invokes.at(-1), {
    name: 'edit',
    payload: { id: 'c55', rev: 1, text: 'Typed' },
  });
});

test('Refresh keeps a delete confirmation open on a comment beyond the comments it read', async () => {
  const ui = await mount('byline.tsx', { answer: long() });
  await ui.press('Show more');
  await pressIn(ui, 'Text 55.', 'Delete');
  await ui.press('Refresh');
  assert.deepEqual(region(ui, 'status'), [furtherOn]);
  await ui.press('Show more');
  assert.match(ui.textOf(boxOf(ui, 'Text 55.')), /Delete this comment\?/);
});

test('Refresh closes an edit on a comment missing from the comments it read, in a long thread too', async () => {
  const ui = await mount('byline.tsx', { answer: long(['c10']) });
  await ui.press('Show more');
  await pressIn(ui, 'Text 10.', 'Edit');
  await ui.type('edit-c10', 'Typed');
  await ui.press('Refresh');
  assert.deepEqual(region(ui, 'status'), []);
  assert.deepEqual(ui.labels(boxOf(ui, 'Text 3.')), ['Edit', 'Delete']);
  await ui.press('Show more');
  assert.equal(ui.all('TextArea').length, 1);
});

test('an edit kept through Refresh closes, saying why, when Show more reads past where its comment was', async () => {
  // Past it: a later comment was read, or the end of the thread.
  for (const [deleted, other] of [
    [55, 56],
    [59, 58],
  ]) {
    const ui = await mount('byline.tsx', { answer: long([`c${deleted}`]) });
    await ui.press('Show more');
    await pressIn(ui, `Text ${deleted}.`, 'Edit');
    await ui.type(`edit-c${deleted}`, 'Typed');
    await ui.press('Refresh');
    assert.deepEqual(region(ui, 'status'), [furtherOn]);
    await ui.press('Show more');
    assert.deepEqual(region(ui, 'status'), [], `c${deleted}`);
    assert.deepEqual(region(ui, 'alert'), [gone]);
    assert.equal(ui.all('TextArea').length, 1);
    assert.deepEqual(ui.labels(boxOf(ui, `Text ${other}.`)), ['Edit', 'Delete']);
  }
});

test('an edit kept through Refresh gives way to an edit started on a comment shown', async () => {
  const ui = await mount('byline.tsx', { answer: long() });
  await ui.press('Show more');
  await pressIn(ui, 'Text 55.', 'Edit');
  await ui.type('edit-c55', 'Typed');
  await ui.press('Refresh');
  await pressIn(ui, 'Text 3.', 'Edit');
  assert.deepEqual(region(ui, 'status'), []);
  await ui.press('Show more');
  assert.equal(editValue(ui, 'c55'), undefined);
  assert.equal(editValue(ui, 'c3'), 'Text 3.');
});

test("a comment's line breaks show: each line is its own paragraph, a blank line keeps its height", async () => {
  const ui = await mount('byline.tsx', {
    answer: () => thread([comment('c1', 'Approved.\nSent to legal.\n  \nCall Friday.')]),
  });
  assert.deepEqual(
    ui
      .all('Text', boxOf(ui, 'Approved.'))
      .map((t) => ui.textOf(t))
      .slice(-4),
    ['Approved.', 'Sent to legal.', '\u00a0', 'Call Friday.'],
  );
});

const sent = (ui, name) => ui.invokes.filter((i) => i.name === name).map((i) => i.payload.text);

test('a comment typed faster than the popup renders is shown and added whole, and the box clears', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name, payload) =>
      name === 'list' ? thread([]) : ok(comment(payload.key, payload.text)),
  });
  const box = hostField(ui, 'comment');
  for (const text of ['Refund approved', 'Refund sent']) {
    await box.type(text);
    box.settle();
    assert.equal(box.shown(), text);
    await ui.press('Add internal comment');
    box.settle();
    assert.equal(box.shown(), '');
    assert.match(ui.text(), /0 \/ 2000/);
  }
  assert.deepEqual(sent(ui, 'add'), ['Refund approved', 'Refund sent']);
});

test('the comment box keeps its text when an add is refused or its answer is lost, and through Refresh', async () => {
  for (const fail of [
    () => refused('A comment can have at most 2000 characters.'),
    () => {
      throw Error('socket hang up');
    },
  ]) {
    const ui = await mount('byline.tsx', {
      answer: (name) => (name === 'list' ? thread([]) : fail()),
    });
    const box = hostField(ui, 'comment');
    await box.type('Refund');
    await ui.press('Add internal comment');
    box.settle();
    assert.equal(box.shown(), 'Refund');
    await box.type(' approved');
    await ui.press('Refresh');
    box.settle();
    assert.equal(box.shown(), 'Refund approved');
    await ui.press('Add internal comment');
    assert.deepEqual(sent(ui, 'add'), ['Refund', 'Refund approved']);
  }
});

test('an edit starts from the stored comment, keeps every letter typed fast, and starts from it again after Cancel', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name, payload) =>
      name === 'list'
        ? thread([comment('c1', 'Draft')])
        : ok(comment('c1', payload.text, { rev: 2 })),
  });
  const form = hostField(ui, 'edit-c1');
  assert.equal(form.shown(), null);
  await ui.press('Edit');
  form.settle();
  assert.equal(form.shown(), 'Draft');
  await form.type(', dropped');
  form.settle();
  assert.equal(form.shown(), 'Draft, dropped');
  const late = ui.all('TextArea').find((t) => hasId(t, 'edit-c1')).props.onChange;
  await ui.press('Cancel');
  // A key the page sent before it closed the form neither opens it again...
  late({ target: { value: 'Draft, dropped!' } });
  await tick();
  form.settle();
  assert.equal(form.shown(), null);
  await ui.press('Edit');
  // ...nor reaches the next one.
  late({ target: { value: 'Draft, dropped!!' } });
  await tick();
  form.settle();
  assert.equal(form.shown(), 'Draft');
  await ui.press('Save');
  assert.deepEqual(sent(ui, 'edit'), ['Draft']);
  await ui.press('Edit');
  form.settle();
  await form.type(', approved');
  form.settle();
  assert.equal(form.shown(), 'Draft, approved');
  await ui.press('Save');
  assert.deepEqual(sent(ui, 'edit'), ['Draft', 'Draft, approved']);
  // The next edit starts from what was saved.
  await ui.press('Edit');
  form.settle();
  assert.equal(form.shown(), 'Draft, approved');
});

test('Add and Save pressed before the last key is rendered send what the box shows', async () => {
  const ui = await mount('byline.tsx', {
    answer: (name, payload) =>
      name === 'list' ? thread([comment('c1', 'Draft')]) : ok(comment('c9', payload.text)),
  });
  const typeThenPress = async (id, value, label) => {
    // The button the page still holds: the one rendered before the last key.
    const { onClick } = ui.button(label).node.props;
    ui.all('TextArea')
      .find((t) => hasId(t, id))
      .props.onChange({ target: { value } });
    onClick();
    await tick();
  };
  await typeThenPress('comment', 'Refund approved', 'Add internal comment');
  assert.deepEqual(sent(ui, 'add'), ['Refund approved']);
  await pressIn(ui, 'Draft', 'Edit');
  await typeThenPress('edit-c1', 'Draft, sent', 'Save');
  assert.deepEqual(sent(ui, 'edit'), ['Draft, sent']);
});

test('text typed while an add runs stays in the box, and is sent once, without the text just added', async () => {
  for (const leaves of ['by itself', 'with the press']) {
    const first = deferred();
    const ui = await mount('byline.tsx', {
      answer: (name, payload) => {
        if (name === 'list') return thread([]);
        return payload.text === 'Refund' ? first.promise : ok(comment('c2', payload.text));
      },
    });
    const box = hostField(ui, 'comment');
    await box.type('Refund');
    await ui.press('Add internal comment');
    box.focus();
    await box.type(' sen');
    first.resolve(ok(comment('c1', 'Refund')));
    await tick();
    // Typing on: the box isn't replaced under the caret.
    await box.type('t to legal');
    box.settle();
    assert.equal(box.shown(), 'Refund sent to legal', leaves);
    // Left, the box holds what was not added yet.
    if (leaves === 'by itself') {
      box.blur();
      await tick();
      box.settle();
      // Not under the press that left it: a shorter box would move the button away from it.
      assert.equal(box.shown(), 'Refund sent to legal');
      await new Promise((resolve) => setTimeout(resolve, 350));
      await tick();
      box.settle();
      assert.equal(box.shown(), ' sent to legal');
      assert.equal(box.autoFocus(), false);
    }
    await ui.press('Add internal comment');
    box.blur();
    await tick();
    box.settle();
    assert.deepEqual(sent(ui, 'add'), ['Refund', ' sent to legal'], leaves);
    assert.equal(box.shown(), '');
    const [one, two] = ui.invokes.filter((i) => i.name === 'add');
    assert.notEqual(one.payload.key, two.payload.key);
  }
});

test('whoever is back in the comment box, nothing typed, has the focus in the emptied one; nobody else', async () => {
  const first = deferred();
  const ui = await mount('byline.tsx', {
    answer: (name) => (name === 'list' ? thread([]) : first.promise),
  });
  const box = hostField(ui, 'comment');
  box.focus();
  await box.type('Refund');
  box.blur();
  await ui.press('Add internal comment');
  box.focus();
  // The popup can bring the focus here by itself: a second press of Space on the button is no text.
  await box.press(' ');
  const { onChange } = ui.all('TextArea')[0].props;
  first.resolve(ok(comment('c1', 'Refund')));
  await tick();
  // A key from the box being replaced doesn't bring the added text back.
  onChange({ target: { value: 'Refund!' } });
  await tick();
  box.settle();
  assert.equal(box.shown(), '');
  assert.equal(box.autoFocus(), true);
  // Refresh shows the box again, without taking the focus back.
  box.blur();
  await ui.press('Refresh');
  box.settle();
  assert.equal(box.shown(), '');
  assert.equal(box.autoFocus(), false);
  await box.type('Sent');
  await ui.press('Add internal comment');
  box.settle();
  assert.equal(box.autoFocus(), false);
});

test('a comment typed anew while an add runs stays whole, though it starts like the one added', async () => {
  const first = deferred();
  const ui = await mount('byline.tsx', {
    answer: (name) => (name === 'list' ? thread([]) : first.promise),
  });
  const box = hostField(ui, 'comment');
  await box.type('OK');
  await ui.press('Add internal comment');
  for (let i = 0; i < 2; i++) await box.press('Backspace');
  await box.type('OK, sent');
  first.resolve(ok(comment('c1', 'OK')));
  await tick();
  box.settle();
  assert.equal(box.shown(), 'OK, sent');
});
