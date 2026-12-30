// The comment resolvers over the site and store doubles (spec, Behavior and limits, Threat model).
// Expected results come from the spec: who may read, what each refusal says, and the bounds.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { app } from './support/app.mjs';
import { memoryEntities } from './support/entities.mjs';

const denied = "You can't see internal comments on this page.";
const notSetUp =
  "Internal comments aren't set up yet. A Confluence administrator chooses the groups in Confluence administration.";

/** A site with one internal group (`internal`: alice and bob) set site-wide, and outsider carol. */
async function setup(options = {}) {
  const a = app(options);
  const internal = a.site.group('internal', ['alice', 'bob', 'root']);
  a.site.group('everyone', ['alice', 'bob', 'carol', 'root']);
  a.site.siteAdmin('root');
  a.site.space('42');
  a.site.content('100', { viewers: ['alice', 'bob', 'carol', 'root'] });
  await a.ok('root', 'saveGroups', { payload: { groupIds: [internal], rev: 0 } });
  return { ...a, internal };
}
const commentReads = (storage) =>
  storage.calls.filter((c) => c === 'query' || c === 'get' || c === 'set' || c === 'transact');

test('a member of an internal group reads an empty thread, adds, and sees what was added', async () => {
  const a = await setup({ now: () => Date.parse('2026-12-12T10:00:00Z') });
  assert.deepEqual(await a.ok('alice', 'list'), { comments: [], cursor: null });
  const added = await a.ok('alice', 'add', { payload: { text: '  Client asked for a refund.  ' } });
  assert.equal(added.text, 'Client asked for a refund.');
  assert.equal(added.author, 'alice');
  assert.equal(added.mine, true);
  assert.equal(added.createdAt, '2026-12-12T10:00:00.000Z');
  assert.equal(added.editedAt, null);
  const seen = await a.ok('bob', 'list');
  assert.deepEqual(
    seen.comments.map((c) => [c.author, c.text, c.mine]),
    [['alice', 'Client asked for a refund.', false]],
  );
});

test('a viewer outside the groups gets the one refusal from every call, and no comment is read', async () => {
  const a = await setup();
  const added = await a.ok('alice', 'add', { payload: { text: 'Internal only' } });
  const before = commentReads(a.storage).length;
  for (const [name, payload] of [
    ['list', {}],
    ['add', { text: 'Let me in' }],
    ['edit', { id: added.id, rev: added.rev, text: 'Changed' }],
    ['remove', { id: added.id, rev: added.rev }],
  ])
    assert.equal(await a.error('carol', name, { payload }), denied, name);
  // Only the group lists were read (the space's, then the site's), never a comment.
  assert.deepEqual(commentReads(a.storage).slice(before), Array(8).fill('get'));
  assert.equal((await a.ok('alice', 'list')).comments[0].text, 'Internal only');
});

test('without a group list nobody is let in, and the message says it is not set up', async () => {
  const a = app();
  a.site.group('internal', ['alice']);
  a.site.content('100', { viewers: ['alice'] });
  assert.equal(await a.error('alice', 'list'), notSetUp);
  assert.equal(await a.error('alice', 'add', { payload: { text: 'x' } }), notSetUp);
});

test('a page the member cannot view is refused before any group or comment read', async () => {
  const a = await setup();
  await a.ok('alice', 'add', { payload: { text: 'On the page' } });
  a.site.restrict('100', 'bob');
  const calls = a.site.calls.length;
  assert.equal(await a.error('bob', 'list'), denied);
  assert.deepEqual(
    a.site.calls.slice(calls).map((c) => c.path),
    ['/wiki/api/v2/pages/100'],
  );
});

test('access revoked while the popup is open: the next call is refused', async () => {
  const a = await setup();
  await a.ok('bob', 'list');
  a.site.leave(a.internal, 'bob');
  assert.equal(await a.error('bob', 'add', { payload: { text: 'Still here?' } }), denied);
  a.site.join(a.internal, 'bob');
  a.site.restrict('100', 'bob');
  assert.equal(await a.error('bob', 'add', { payload: { text: 'Still here?' } }), denied);
  assert.equal((await a.ok('alice', 'list')).comments.length, 0);
});

test('a deleted internal group lets nobody in', async () => {
  const a = await setup();
  a.site.deleteGroup(a.internal);
  assert.equal(await a.error('alice', 'list'), denied);
});

test('blog posts and live docs have their own threads; other content types are refused', async () => {
  const a = await setup();
  a.site.content('200', { type: 'blogpost', viewers: ['alice'] });
  await a.ok('alice', 'add', {
    contentId: '200',
    type: 'blogpost',
    payload: { text: 'On a blog' },
  });
  assert.equal(
    (await a.ok('alice', 'list', { contentId: '200', type: 'blogpost' })).comments.length,
    1,
  );
  assert.equal((await a.ok('alice', 'list')).comments.length, 0);
  // A live doc is a page (measured: type page, subtype live).
  a.site.content('300', { viewers: ['alice'] });
  await a.ok('alice', 'add', { contentId: '300', payload: { text: 'On a live doc' } });
  for (const type of ['attachment', 'whiteboard', 'database'])
    assert.match(await a.error('alice', 'list', { type }), /from a Confluence page or blog post/);
});

test('archived and draft content is refused saying so; trashed content gets the one refusal', async () => {
  const a = await setup();
  for (const [status, message] of [
    ['archived', "Internal comments aren't available on archived content."],
    ['draft', 'Internal comments are available once this is published.'],
    ['trashed', denied],
    ['historical', denied],
  ]) {
    a.site.content('100', { viewers: ['alice', 'carol'], status });
    assert.equal(await a.error('alice', 'list'), message, status);
    assert.equal(await a.error('alice', 'add', { payload: { text: 'x' } }), message, status);
    // Said before any group is read: someone outside the groups learns only what they can see.
    assert.equal(await a.error('carol', 'list'), message, status);
  }
});

test('the page comes only from the trusted context, never the payload', async () => {
  const a = await setup();
  a.site.content('101', { viewers: ['alice'] });
  await a.ok('alice', 'add', { payload: { text: 'Here', contentId: '101' } });
  assert.equal((await a.ok('alice', 'list')).comments.length, 1);
  assert.equal((await a.ok('alice', 'list', { contentId: '101' })).comments.length, 0);
  // No signed-in account (anonymous) or a malformed content ID.
  assert.equal(await a.error(undefined, 'list'), denied);
  assert.match(await a.error('alice', 'list', { contentId: '../100' }), /page or blog post/);
});

test('a space list replaces the site list in its space only', async () => {
  const a = await setup();
  // The space administrator reads there under the site's list, so may choose the space's own,
  // and is in the group chosen, so the save keeps their access and asks nothing.
  const legal = a.site.group('legal', ['carol', 'spaceadmin']);
  a.site.space('77', { admins: ['spaceadmin'] });
  a.site.join(a.internal, 'spaceadmin');
  a.site.content('700', { spaceId: '77', viewers: ['alice', 'carol'] });
  await a.ok('spaceadmin', 'saveGroups', {
    module: 'space',
    spaceId: '77',
    payload: { groupIds: [legal], rev: 0 },
  });
  assert.equal((await a.ok('carol', 'list', { contentId: '700' })).comments.length, 0);
  assert.equal(await a.error('alice', 'list', { contentId: '700' }), denied);
  // Elsewhere the site list still decides.
  assert.equal(await a.error('carol', 'list'), denied);
  assert.equal((await a.ok('alice', 'list')).comments.length, 0);
  // Saving an empty list returns the space to the site's groups.
  await a.ok('spaceadmin', 'saveGroups', {
    module: 'space',
    spaceId: '77',
    payload: { groupIds: [], rev: 1 },
  });
  assert.equal((await a.ok('alice', 'list', { contentId: '700' })).comments.length, 0);
  assert.equal(await a.error('carol', 'list', { contentId: '700' }), denied);
});

test('an edit or delete whose answer was lost is settled by reading the comment, never retried', async () => {
  const a = await setup();
  const changedHere = 'This comment changed in another window. Refresh to see it.';
  const unavailable = 'App storage is unavailable. Try again shortly.';
  const c = await a.ok('alice', 'add', { payload: { text: 'First' } });
  const stored = () => a.storage.values('comment').find((x) => x.id === c.id);
  const edit = (text, rev = 1) => ({ payload: { id: c.id, rev, text } });
  // The edit landed and only its answer was lost: saved.
  a.storage.beforeExecute(() =>
    a.storage.setRaw(
      c.id,
      { ...stored(), text: 'Second', rev: 2, editedAt: stored().createdAt },
      'comment',
    ),
  );
  assert.equal((await a.ok('alice', 'edit', edit('Second'))).rev, 2);
  // Another window's different edit landed first: changed, and it stays.
  a.storage.beforeExecute(() =>
    a.storage.setRaw(c.id, { ...stored(), text: 'Other', rev: 3 }, 'comment'),
  );
  assert.equal(await a.error('alice', 'edit', edit('Third', 2)), changedHere);
  assert.equal(stored().text, 'Other');
  // Storage failed and nothing changed: a failure, not "changed".
  a.storage.failNext('transact');
  assert.equal(await a.error('alice', 'edit', edit('Fourth', 3)), unavailable);
  a.storage.failNext('transact');
  assert.equal(await a.error('alice', 'remove', { payload: { id: c.id, rev: 3 } }), unavailable);
  // Another window's edit before the delete: changed, and the comment stays.
  a.storage.beforeExecute(() => a.storage.setRaw(c.id, { ...stored(), rev: 4 }, 'comment'));
  assert.equal(await a.error('alice', 'remove', { payload: { id: c.id, rev: 3 } }), changedHere);
  // The delete landed and only its answer was lost: deleted.
  a.storage.beforeExecute(() => a.storage.setRaw(c.id, undefined, 'comment'));
  assert.deepEqual(await a.ok('alice', 'remove', { payload: { id: c.id, rev: 4 } }), { id: c.id });
});

test('saving the same text changes nothing and is not marked edited', async () => {
  const a = await setup();
  const c = await a.ok('alice', 'add', { payload: { text: 'Same' } });
  const again = await a.ok('alice', 'edit', { payload: { id: c.id, rev: c.rev, text: ' Same ' } });
  assert.deepEqual([again.rev, again.editedAt], [1, null]);
});

test('authors edit and delete only their own comments, at the revision they saw', async () => {
  const a = await setup({ now: () => Date.parse('2026-12-12T11:00:00Z') });
  const c = await a.ok('alice', 'add', { payload: { text: 'First' } });
  assert.equal(
    await a.error('bob', 'edit', { payload: { id: c.id, rev: c.rev, text: 'Hijack' } }),
    'You can only change your own comments.',
  );
  assert.equal(
    await a.error('bob', 'remove', { payload: { id: c.id, rev: c.rev } }),
    'You can only change your own comments.',
  );
  const edited = await a.ok('alice', 'edit', { payload: { id: c.id, rev: c.rev, text: 'Second' } });
  assert.equal(edited.text, 'Second');
  assert.equal(edited.editedAt, '2026-12-12T11:00:00.000Z');
  assert.equal(edited.rev, c.rev + 1);
  // A second window still holding the first revision.
  assert.equal(
    await a.error('alice', 'edit', { payload: { id: c.id, rev: c.rev, text: 'Third' } }),
    'This comment changed in another window. Refresh to see it.',
  );
  assert.equal(
    await a.error('alice', 'remove', { payload: { id: c.id, rev: c.rev } }),
    'This comment changed in another window. Refresh to see it.',
  );
  assert.deepEqual(await a.ok('alice', 'remove', { payload: { id: c.id, rev: edited.rev } }), {
    id: c.id,
  });
  assert.equal(
    await a.error('alice', 'edit', { payload: { id: c.id, rev: edited.rev, text: 'Back' } }),
    'This comment no longer exists.',
  );
  a.storage.settle();
  assert.deepEqual((await a.ok('alice', 'list')).comments, []);
});

test('a comment ID from another page is treated as gone, not changed there', async () => {
  const a = await setup();
  a.site.content('101', { viewers: ['alice'] });
  const c = await a.ok('alice', 'add', { contentId: '101', payload: { text: 'Elsewhere' } });
  assert.equal(
    await a.error('alice', 'remove', { payload: { id: c.id, rev: c.rev } }),
    'This comment no longer exists.',
  );
  assert.equal((await a.ok('alice', 'list', { contentId: '101' })).comments.length, 1);
});

test('comment text: up to 2,000 characters, not blank, nothing invisible; markup stays text', async () => {
  const a = await setup();
  await a.ok('alice', 'add', { payload: { text: 'x'.repeat(2000) } });
  assert.equal(
    await a.error('alice', 'add', { payload: { text: 'x'.repeat(2001) } }),
    'A comment can have at most 2000 characters.',
  );
  for (const text of ['', '   ', undefined, 42])
    assert.equal(await a.error('alice', 'add', { payload: { text } }), 'Write a comment first.');
  for (const ch of [
    '‮',
    '​',
    '\u0000',
    '\u200e',
    '\u200f',
    '\u061c',
    '\u2062',
    '\u00ad',
    '\u3164',
    '\u{E0041}',
  ])
    assert.equal(
      await a.error('alice', 'add', { payload: { text: `a${ch}b` } }),
      "A comment can't contain invisible or direction-changing characters.",
    );
  // Joiners that emoji and scripts need stay.
  assert.equal((await a.ok('alice', 'add', { payload: { text: 'a👩‍💻b क्‍ष' } })).text, 'a👩‍💻b क्‍ष');
  const script = '<script>alert(1)</script>\nline two';
  assert.equal((await a.ok('alice', 'add', { payload: { text: script } })).text, script);
});

test('comment text: blanks, hidden payloads and broken text are refused, by add and by edit', async () => {
  const a = await setup();
  const hidden = "A comment can't contain invisible or direction-changing characters.";
  for (const [name, text] of Object.entries({
    'braille blank': 'a⠀b',
    'object replacement': 'a￼b',
    'Khmer inherent vowels': 'a឴឵b',
    'Mongolian vowel separator': 'a᠎b',
    'private use': 'ab',
    'private use, a vendor logo': 'a\uf8ffb',
    'private use, plane 15': 'a\u{f0000}b',
    noncharacter: 'a\ufffeb',
    'noncharacter U+FFFF': 'a\uffffb',
    'noncharacter U+FDD0': 'a\ufdd0b',
    'noncharacter U+FDEF': 'a\ufdefb',
    'noncharacter, plane 1': 'a\u{1fffe}b',
    'noncharacter, the last code point': 'a\u{10ffff}b',
    'lone high surrogate': 'a\ud800b',
    'lone low surrogate': 'a\udc00b',
    // Tag characters spell text nobody sees; only the three flags Unicode recommends may use them.
    'tags without a black flag': 'a\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}b',
    'a flag for a subdivision with no recommended flag':
      '\u{1f3f4}\u{e0075}\u{e0073}\u{e0063}\u{e0061}\u{e007f}',
    'a flag spelling hidden text':
      '\u{1f3f4}\u{e0068}\u{e0069}\u{e0064}\u{e0064}\u{e0065}\u{e006e}\u{e007f}',
    'a flag without its end tag': '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}',
    'a flag with an extra tag':
      '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e0067}\u{e007f}',
    'a lone end tag': 'a\u{e007f}b',
    'a tag after a flag':
      '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}\u{e0041}',
  }))
    assert.equal(await a.error('alice', 'add', { payload: { text } }), hidden, name);
  // Nothing a reader sees: joiners, combining marks and variation selectors alone are no comment.
  for (const [name, text] of Object.entries({
    joiner: '‍',
    'non-joiner and joiner': '‌‍‌',
    'combining mark': '́',
    'variation selector': '️',
    'joiners between spaces': ' ‍ ‍\n',
  }))
    assert.equal(
      await a.error('alice', 'add', { payload: { text } }),
      'Write a comment first.',
      name,
    );
  const c = await a.ok('alice', 'add', { payload: { text: 'Fine' } });
  assert.equal(
    await a.error('alice', 'edit', { payload: { id: c.id, rev: c.rev, text: 'a⠀b' } }),
    hidden,
  );
  assert.equal(
    await a.error('alice', 'edit', { payload: { id: c.id, rev: c.rev, text: '‍' } }),
    'Write a comment first.',
  );
  assert.deepEqual(
    (await a.ok('alice', 'list')).comments.map((x) => x.text),
    ['Fine'],
  );
});

test('comment text: variation sequences, and characters newer than this runtime knows, stay', async () => {
  const a = await setup();
  // Unassigned in this runtime's Unicode data: what next year's emoji is to this year's Node.
  assert.ok(/^\p{Cn}+$/u.test('\u{1faeb}\u{3fffd}\ufff0'));
  for (const [name, text] of Object.entries({
    'a name variant of a kanji (ideographic variation sequence)': '葛\u{e0100}城',
    'the last ideographic variation selector': '葛\u{e01ef}',
    'Mongolian with free variation selectors': 'ᠠ\u180bᠨ ᠠ\u180c ᠠ\u180d ᠠ\u180f',
    'a code point this runtime has no name for': 'a\u{1faeb}b',
    'only such a code point': '\u{1faeb}',
    'unassigned, far from any block': 'a\u{3fffd}b',
    'unassigned, among the specials': 'a\ufff0b',
  }))
    assert.equal((await a.ok('alice', 'add', { payload: { text } })).text, text, name);
});

test('comment text: emoji and every script the filter could touch stay', async () => {
  const a = await setup();
  for (const text of [
    '\u{1f469}‍\u{1f4bb} \u{1f468}‍\u{1f469}‍\u{1f467}', // joined emoji
    '❤️ ☺️ 1️⃣', // emoji presentation and a keycap
    '\u{1f44d}\u{1f3fd} \u{1f1ef}\u{1f1f5}', // skin tone, flag
    'مرحبا شكرًا', // Arabic with a mark
    'می‌خواهم', // Persian with a non-joiner
    'שָׁלוֹם', // Hebrew with points
    'क्‍ष हिन्दी', // Devanagari with a joiner
    'สวัสดี', // Thai
    'ក្មែរ', // Khmer
    'ᠠᠡᠢ', // Mongolian
    'Tiếng Việt', // Vietnamese, decomposed
    '日本語 한국어 中文', // Japanese, Korean, Chinese
    '\u{20000}\u{1f600}', // beyond the basic plane
    'tab\there\nnew line',
    // Subdivision flags: England, Scotland, Wales (a black flag and tag characters).
    '\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}',
    'Go \u{1f3f4}\u{e0067}\u{e0062}\u{e0073}\u{e0063}\u{e0074}\u{e007f}!',
    '\u{1f3f4}\u{e0067}\u{e0062}\u{e0077}\u{e006c}\u{e0073}\u{e007f}\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}',
  ])
    assert.equal((await a.ok('alice', 'add', { payload: { text } })).text, text, text);
});

test('the thread pages 50 at a time, oldest first', async () => {
  let t = Date.parse('2026-12-01T00:00:00Z');
  const a = await setup({ now: () => (t += 1000) });
  for (let i = 0; i < 120; i++) await a.ok('alice', 'add', { payload: { text: `c${i}` } });
  const texts = [];
  let cursor;
  let pages = 0;
  do {
    const page = await a.ok('bob', 'list', { payload: cursor ? { cursor } : {} });
    texts.push(...page.comments.map((c) => c.text));
    cursor = page.cursor;
    pages++;
  } while (cursor);
  assert.equal(pages, 3);
  assert.deepEqual(
    texts,
    Array.from({ length: 120 }, (_, i) => `c${i}`),
  );
});

test('an add sent again with its key is stored once and answered with the same comment', async () => {
  const a = await setup({ now: () => Date.parse('2026-12-12T10:00:00Z') });
  const key = '7d0c2b1e-5a4f-4c3d-9e8f-1a2b3c4d5e6f';
  const first = await a.ok('alice', 'add', { payload: { text: 'Once only', key } });
  assert.equal(first.id, key);
  // The answer was lost and the popup sends the same add again.
  const again = await a.ok('alice', 'add', { payload: { text: 'Once only', key } });
  assert.deepEqual(again, first);
  assert.deepEqual(
    (await a.ok('bob', 'list')).comments.map((c) => [c.id, c.text]),
    [[key, 'Once only']],
  );
  // A key already used for something else is no retry of it: refused, and nothing changes.
  const reused = 'The comment could not be added. Refresh and add it again.';
  assert.equal(await a.error('alice', 'add', { payload: { text: 'Other', key } }), reused);
  assert.equal(await a.error('bob', 'add', { payload: { text: 'Once only', key } }), reused);
  a.site.content('101', { viewers: ['alice'] });
  assert.equal(
    await a.error('alice', 'add', { contentId: '101', payload: { text: 'Once only', key } }),
    reused,
  );
  assert.equal((await a.ok('alice', 'list')).comments.length, 1);
  // An edited comment's key is no retry either.
  const edited = await a.ok('alice', 'edit', { payload: { id: key, rev: 1, text: 'Changed' } });
  assert.equal(edited.rev, 2);
  assert.equal(await a.error('alice', 'add', { payload: { text: 'Changed', key } }), reused);
  for (const bad of ['not-a-uuid', 42, ''])
    assert.equal(
      await a.error('alice', 'add', { payload: { text: 'x', key: bad } }),
      'The request was malformed.',
    );
});

test('an add whose write failed is stored once when sent again with its key', async () => {
  const a = await setup();
  const key = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  a.storage.failNext('set', 'comment');
  assert.equal(
    await a.error('alice', 'add', { payload: { text: 'Lost answer', key } }),
    'App storage is unavailable. Try again shortly.',
  );
  // Sending it again adds it once.
  const added = await a.ok('alice', 'add', { payload: { text: 'Lost answer', key } });
  assert.equal(added.id, key);
  assert.deepEqual(
    (await a.ok('alice', 'list')).comments.map((c) => c.text),
    ['Lost answer'],
  );
});

test('two adds at once both land', async () => {
  const a = await setup();
  await Promise.all([
    a.ok('alice', 'add', { payload: { text: 'one' } }),
    a.ok('bob', 'add', { payload: { text: 'two' } }),
  ]);
  assert.deepEqual((await a.ok('alice', 'list')).comments.map((c) => c.text).sort(), [
    'one',
    'two',
  ]);
});

test('failures are reported as failures, never as a refusal or an empty thread', async () => {
  const a = await setup();
  a.site.fault(({ path }) =>
    path.startsWith('/wiki/api/v2/pages') ? a.site.status(503, {}) : undefined,
  );
  assert.equal(
    await a.error('alice', 'list'),
    'Confluence is unavailable (HTTP 503). Try again later.',
  );
  a.site.fault(({ path }) => (path.includes('memberof') ? a.site.status(429, {}) : undefined));
  assert.equal(await a.error('alice', 'list'), 'Confluence is busy (HTTP 429). Try again later.');
  a.site.fault(({ path }) =>
    path.includes('memberof') ? a.site.status(200, { nope: 1 }) : undefined,
  );
  assert.equal(await a.error('alice', 'list'), 'Confluence returned unreadable data.');
  a.site.fault(undefined);
  a.storage.failNext('query', 'comment');
  assert.equal(await a.error('alice', 'list'), 'App storage is unavailable. Try again shortly.');
  a.storage.failNext('get', 'access');
  assert.equal(await a.error('alice', 'list'), 'App storage is unavailable. Try again shortly.');
});

test('a stored group list that cannot be read lets nobody in', async () => {
  const a = await setup();
  a.storage.setRaw('site', { groups: 'everyone', rev: 1 }, 'access');
  const error = await a.error('alice', 'list');
  assert.equal(
    error,
    'The stored group list is unreadable. A Confluence administrator can replace it in its settings.',
  );
});

const tooMany =
  'You belong to more groups than this app can check. Ask a Confluence administrator.';
const membershipReads = (s, from = 0) =>
  s.calls
    .slice(from)
    .filter((c) => c.path.includes('memberof'))
    .map((c) => c.path.replace(/^.*&start=/, 'start='));

/** A site whose internal group is the `position`th (from 1) of alice's `total` groups. */
async function manyGroups(total, position) {
  const s = (await import('./support/site.mjs')).site();
  const a = app({ site: s, storage: memoryEntities() });
  s.siteAdmin('root');
  s.content('100', { viewers: ['alice'] });
  let internal;
  for (let i = 1; i <= total; i++) {
    const id = s.group(i === position ? 'internal' : `g${i}`, ['alice']);
    if (i === position) internal = id;
  }
  internal ??= s.group('internal', []);
  await a.ok('root', 'saveGroups', { payload: { groupIds: [internal], rev: 0 } });
  return { a, s };
}

test('group memberships are read page by page, up to 1,000, until an internal group is found', async () => {
  // 450 groups before the internal one: the third page has it, and the read stops there.
  const { a, s } = await manyGroups(1051, 451);
  const from = s.calls.length;
  assert.equal((await a.ok('alice', 'list')).comments.length, 0);
  assert.deepEqual(membershipReads(s, from), [
    'start=0&limit=200',
    'start=200&limit=200',
    'start=400&limit=200',
  ]);
});

test('a membership found is final, however many more groups the person is in', async () => {
  const { a, s } = await manyGroups(1500, 1);
  const from = s.calls.length;
  assert.equal((await a.ok('alice', 'list')).comments.length, 0);
  assert.deepEqual(membershipReads(s, from), ['start=0&limit=200']);
});

test('the ceiling counts memberships, not pages: Confluence answering 50 a page still reads 300 groups', async () => {
  const { a, s } = await manyGroups(300, 300);
  s.capMemberships(50);
  const from = s.calls.length;
  assert.equal((await a.ok('alice', 'list')).comments.length, 0);
  assert.equal(membershipReads(s, from).length, 6);
});

test('exactly 1,000 memberships are read; someone in more, with no internal group among them, is refused', async () => {
  // The thousandth is the internal group: read, and allowed.
  const last = await manyGroups(1000, 1000);
  assert.equal((await last.a.ok('alice', 'list')).comments.length, 0);
  // In 1,000 groups, none internal: an ordinary refusal.
  const outside = await manyGroups(1000, 0);
  assert.equal(await outside.a.error('alice', 'list'), denied);
  // The internal group is the 1,001st: never read, so the app can't say, and refuses.
  const { a, s } = await manyGroups(1001, 1001);
  const from = s.calls.length;
  assert.equal(await a.error('alice', 'list'), tooMany);
  assert.deepEqual(membershipReads(s, from), [
    'start=0&limit=200',
    'start=200&limit=200',
    'start=400&limit=200',
    'start=600&limit=200',
    'start=800&limit=200',
  ]);
  // Never more than 1,000 read, whatever the page size Confluence answers with.
  s.capMemberships(150);
  const capped = s.calls.length;
  assert.equal(await a.error('alice', 'list'), tooMany);
  assert.deepEqual(membershipReads(s, capped).at(-1), 'start=900&limit=100');
});

test('a membership page shorter than asked for: the next starts after what came back', async () => {
  const s = (await import('./support/site.mjs')).site();
  const a = app({ site: s, storage: memoryEntities() });
  s.siteAdmin('root');
  s.content('100', { viewers: ['alice'] });
  for (let i = 0; i < 150; i++) s.group(`g${i}`, ['alice']);
  const internal = s.group('internal', ['alice']);
  await a.ok('root', 'saveGroups', { payload: { groupIds: [internal], rev: 0 } });
  s.capMemberships(100);
  assert.equal((await a.ok('alice', 'list')).comments.length, 0);
});

test('malformed payloads are refused', async () => {
  const a = await setup();
  const c = await a.ok('alice', 'add', { payload: { text: 'x' } });
  for (const payload of [
    'text',
    { id: 'nope', rev: 1, text: 'y' },
    { id: c.id, rev: -1, text: 'y' },
    { id: c.id, rev: 1.5, text: 'y' },
  ])
    assert.equal(await a.error('alice', 'edit', { payload }), 'The request was malformed.');
  assert.equal(
    await a.error('alice', 'list', { payload: { cursor: 5 } }),
    'The request was malformed.',
  );
});

test('a call without an account, or with a placeholder for one, is refused before anything is read', async () => {
  const a = await setup();
  await a.ok('alice', 'add', { payload: { text: 'Internal only' } });
  // Even if Confluence would show the page and count the placeholder in the group, as it does
  // for nobody: the app never asks on behalf of no one.
  for (const nobody of [undefined, 'unknown', 'former', '', 'a b', 'x'.repeat(129)]) {
    a.site.content('100', { viewers: ['alice', String(nobody)] });
    a.site.join(a.internal, String(nobody));
    const [site, storage] = [a.site.calls.length, a.storage.calls.length];
    for (const [name, payload] of [
      ['list', {}],
      ['add', { text: 'Let me in' }],
    ])
      assert.equal(await a.error(nobody, name, { payload }), denied, `${name} as ${nobody}`);
    assert.deepEqual([a.site.calls.length, a.storage.calls.length], [site, storage]);
  }
  // The same check on the raw context Forge sends, whatever else it holds.
  const context = {
    extension: { type: 'confluence:contentBylineItem', content: { id: '100', type: 'page' } },
  };
  for (const accountId of [undefined, null, 42, 'unknown'])
    assert.deepEqual(await a.resolvers.list({ context: { ...context, accountId }, payload: {} }), {
      ok: false,
      error: denied,
    });
});

test('a membership read Confluence refuses answers the one refusal, whatever its status', async () => {
  const a = await setup();
  const from = a.storage.calls.length;
  for (const status of [401, 403, 404]) {
    a.site.fault(({ path }) => (path.includes('memberof') ? a.site.status(status, {}) : undefined));
    for (const [name, payload] of [
      ['list', {}],
      ['add', { text: 'Not stored' }],
    ])
      assert.equal(await a.error('alice', name, { payload }), denied, `${name}, HTTP ${status}`);
  }
  // Only the group list was read: no comment was looked for, and none stored.
  assert.deepEqual([...new Set(a.storage.calls.slice(from))], ['get']);
  assert.deepEqual(a.storage.values('comment'), []);
});
