// Hosted journeys for Internal Comments for Confluence (spec, Acceptance). Three identities:
// the administrator (in confluence-admins and confluence-users), and the member and the restricted
// user (in confluence-users only). Each journey saves the site's list itself, as confluence-admins,
// whatever an earlier run or build left there, and leaves it as confluence-admins when it ends,
// passed or failed; IC-03 gives the fixture space its own list, confluence-users, saved by the
// journey too, and clears it again. A list that can't be put back is logged. The site has more
// than one group starting with each name (another tenant's demo groups), so the groups are the
// administrator's own, found by name prefix in the administrator's memberships.
import { test, expect, dismissTips } from './support/fixture.mjs';
import {
  confluenceTarget,
  installation,
  pagePath,
  spaceSettingsPage,
} from '@srcplugins/atlassian-forge-test-framework/confluence';

const app = 'internal-comments';
const denied = "You can't see internal comments on this page.";
const site = () => confluenceTarget().site;

/** The full name of the administrator's group that starts with `prefix`. */
async function ownGroup(call, accountId, prefix) {
  const { status, body } = await call(
    `/wiki/rest/api/user/memberof?accountId=${encodeURIComponent(accountId)}&limit=200`,
  );
  let names = (body?.results ?? []).map((g) => g.name).filter((n) => n.startsWith(prefix));
  // A new demo site also carries its template's groups (…-se-enterprise-demo): take the one
  // named for this site when there are several.
  const own = `${prefix}-${new URL(site()).hostname.split('.')[0]}`;
  if (names.length > 1 && names.includes(own)) names = [own];
  if (status !== 200 || names.length !== 1)
    throw Error(`Expected one ${prefix} group for the administrator (HTTP ${status}).`);
  return names[0];
}

test.describe.configure({ mode: 'serial' });

async function dismissCookies(page) {
  const cookies = page.getByRole('button', { name: 'Only necessary', exact: true });
  if (await cookies.isVisible().catch(() => false)) await cookies.click();
}

/** The app's invocation in a GraphQL request, or null. */
function invocation(request) {
  try {
    const input = request.postDataJSON()?.variables?.input;
    return typeof input?.payload?.call?.functionKey === 'string' ? input : null;
  } catch {
    return null;
  }
}

/**
 * Runs `exercise` and resolves with the envelope the `action` resolver answered.
 * @returns {Promise<any>}
 */
async function answer(page, action, exercise) {
  let body;
  const response = page.waitForResponse(
    async (candidate) => {
      if (invocation(candidate.request())?.payload.call.functionKey !== action) return false;
      try {
        body = (await candidate.json())?.data?.invokeExtension?.response?.body;
        return typeof body?.ok === 'boolean';
      } catch {
        return false;
      }
    },
    { timeout: 60_000 },
  );
  await Promise.all([response, exercise()]);
  return body;
}

/** Opens the content and its Internal comments popup; resolves with the `list` answer. */
async function openComments(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  const byline = page.getByRole('button', { name: /^Internal comments/ }).first();
  await byline.waitFor({ timeout: 60_000 });
  await dismissCookies(page);
  return answer(page, 'list', () => byline.click());
}

/**
 * Opens the popup with its `list` call replaced by `name` with `payload`: what a person calling
 * the resolver directly sends. Forge keeps the context it signed, so only the call changes.
 */
async function forge(page, url, name, payload) {
  let used = false;
  const handler = async (route) => {
    let data;
    try {
      data = route.request().postDataJSON();
    } catch {
      return route.fallback();
    }
    if (used || data?.variables?.input?.payload?.call?.functionKey !== 'list')
      return route.fallback();
    used = true;
    data.variables.input.payload.call.functionKey = name;
    data.variables.input.payload.call.payload = payload;
    await route.continue({ postData: JSON.stringify(data) });
  };
  await page.route('**/gateway/api/graphql**', handler);
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const byline = page.getByRole('button', { name: /^Internal comments/ }).first();
    await byline.waitFor({ timeout: 60_000 });
    await dismissCookies(page);
    return await answer(page, name, () => byline.click());
  } finally {
    await page.unroute('**/gateway/api/graphql**', handler);
  }
}

/**
 * Types `text` once, in place of what the field holds, a 40 ms key delay with the page's CPU slowed
 * 30 times, and checks that the field kept every letter and the focus. A letter lost here is a
 * product bug: never type it again. `fill()` sets the text in one event and can't show the loss.
 */
async function typeFast(page, input, text) {
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  await expect(input).toHaveValue('');
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 30 });
    await input.pressSequentially(text, { delay: 40, timeout: 60_000 });
    // Long enough for a late render to put older text back.
    await page.waitForTimeout(1500);
    await expect(input).toHaveValue(text);
    await expect(input).toBeFocused();
  } finally {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.detach();
  }
}

/** Adds a comment in the open popup; resolves with the stored comment. */
async function addComment(page, text, { fast = false } = {}) {
  const box = page.getByRole('textbox', { name: 'Comment', exact: true });
  await (fast ? typeFast(page, box, text) : box.fill(text));
  const result = await answer(page, 'add', () =>
    page.getByRole('button', { name: 'Add internal comment' }).click(),
  );
  expect(result).toMatchObject({ ok: true, value: { text, mine: true } });
  await expect(page.getByText(text, { exact: true })).toBeVisible();
  await expect(box).toHaveValue('');
  return result.value;
}

/**
 * Adds a comment of five lines in the open popup and types the next one while the answer is held,
 * and after it: the box keeps what is typed, and Add then sends only that, once.
 */
async function typeOnWhileAdding(page, line) {
  const first = [line, 'two', 'three', 'four', 'five'].join('\n');
  const box = page.getByRole('textbox', { name: 'Comment', exact: true });
  const add = page.getByRole('button', { name: 'Add internal comment' });
  const sent = [];
  /** @type {(value?: unknown) => void} */
  let release = () => {};
  const released = new Promise((resolve) => (release = resolve));
  const handler = async (route) => {
    const call = invocation(route.request())?.payload.call;
    if (call?.functionKey !== 'add') return route.fallback();
    sent.push(call.payload.text);
    if (sent.length > 1) return route.continue();
    const response = await route.fetch();
    await released;
    await route.fulfill({ response });
  };
  await page.route('**/gateway/api/graphql**', handler);
  try {
    await box.fill(first);
    await answer(page, 'add', async () => {
      await add.click();
      await expect.poll(() => sent.length).toBe(1);
      await box.click();
      await box.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
      await box.pressSequentially(' and sen', { delay: 40 });
      release();
    });
    await box.pressSequentially('t to legal', { delay: 40 });
    await expect(page.getByText(line, { exact: true })).toBeVisible();
    await expect(box).toHaveValue(`${first} and sent to legal`);
    await expect(box).toBeFocused();
    // Held as a person holds it: the box must not shrink and move the button from under the press.
    const second = await answer(page, 'add', () => add.click({ delay: 100 }));
    expect(second).toMatchObject({ ok: true, value: { mine: true } });
    expect(sent).toEqual([first, ' and sent to legal']);
    await expect(box).toHaveValue('');
  } finally {
    release();
    await page.unroute('**/gateway/api/graphql**', handler);
  }
}

/**
 * Presses Save on a settings page with an unsaved choice. The answer and the page name who
 * changed the list and when: the administrator (`by`), just now.
 */
async function saveGroups(page, by) {
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const unsaved = page.getByText('Unsaved changes.', { exact: true });
  // UI Kit renders through a bridge: wait for the re-rendered Save rather than reading it at once.
  await expect(unsaved).toBeVisible();
  await expect(save).toBeEnabled();
  const sent = Date.now();
  const result = await answer(page, 'saveGroups', () => save.click());
  expect(result).toMatchObject({ ok: true, value: { changed: { by } } });
  // Forge's clock, not this machine's: the same few minutes.
  expect(Math.abs(Date.parse(result.value.changed.at) - sent)).toBeLessThan(5 * 60_000);
  await expect(page.getByText('Saved.', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Last changed by', { exact: true })).toBeVisible();
  await expect(unsaved).toHaveCount(0);
  await expect(save).toBeDisabled();
}

/**
 * On an open settings page, makes the stored groups exactly `names`, saving as the administrator
 * (`by`). With `fresh`, a list that already is `names` is saved again by this run (first with one
 * group fewer), so nothing rests on an earlier save.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} names
 * @param {string} by
 * @param {{ fresh?: boolean }} [options]
 */
async function chooseGroups(page, names, by, { fresh = false } = {}) {
  await expect(page.getByRole('heading', { name: 'Internal comments' })).toBeVisible({
    timeout: 60_000,
  });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeVisible({ timeout: 30_000 });
  const removeButton = (name) => page.getByRole('button', { name: `Remove ${name}`, exact: true });
  const chosen = async () =>
    (await page.getByRole('button', { name: /^Remove / }).allInnerTexts()).map((label) =>
      label.slice('Remove '.length),
    );
  const setTo = async (wanted) => {
    let changed = false;
    for (const name of await chosen())
      if (!wanted.includes(name)) {
        await removeButton(name).click();
        await expect(removeButton(name)).toHaveCount(0);
        changed = true;
      }
    for (const name of wanted) {
      if (await removeButton(name).count()) continue;
      await page.getByRole('textbox', { name: 'Find a group' }).fill(name);
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      await page
        .getByRole('button', { name: `Add ${name}`, exact: true })
        .click({ timeout: 30_000 });
      await expect(removeButton(name)).toBeVisible();
      changed = true;
    }
    if (changed) await saveGroups(page, by);
    await expect(save).toBeDisabled();
    for (const name of wanted) await expect(removeButton(name)).toBeVisible();
  };
  const found = await chosen();
  const same = found.length === names.length && names.every((name) => found.includes(name));
  if (fresh && same && names.length) await setTo(names.slice(0, -1));
  await setTo(names);
}

async function siteGroups(page, names, by, options) {
  const { appId, environmentId } = installation(app);
  await page.goto(
    `${site()}/wiki/admin/forge/apps/${appId}/${environmentId}/internal-comments-settings`,
    { waitUntil: 'domcontentloaded' },
  );
  return chooseGroups(page, names, by, options);
}

async function spaceGroups(page, spaceKey, names, by, options) {
  await spaceSettingsPage(page, app, spaceKey, 'internal-comments');
  return chooseGroups(page, names, by, options);
}

/** Says that a list couldn't be put back, without replacing the journey's own error. */
const warn = (what, error) =>
  console.warn(`Internal Comments journeys: ${what}: ${error?.message ?? error}`);

/**
 * Runs `journey` with the site's list saved by this run as `names`, and leaves the list as
 * `names` afterwards, whatever it found and however the journey ends: the fresh save goes through
 * an empty list, so a run that stops there must not leave the site with nobody let in, nor the
 * next run something empty to keep. A failed journey's own error is the one reported.
 */
async function withSiteGroups(page, names, by, journey) {
  try {
    await siteGroups(page, names, by, { fresh: true });
    await journey();
  } finally {
    await siteGroups(page, names, by).catch((error) =>
      warn(`the site's group list was not put back to ${names.join(', ')}`, error),
    );
  }
}

/**
 * Presses Refresh in the open popup until its `list` answer is a refusal: a restriction just set
 * can take a moment to reach the read the app makes as the viewer. Resolves with the last answer.
 */
async function refreshUntilRefused(page) {
  let result;
  for (let attempt = 0; attempt < 10; attempt++) {
    const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
    result = await answer(page, 'list', () => refresh.click());
    if (!result.ok) break;
    await page.waitForTimeout(3000);
  }
  return result;
}

test('IC-01: only members of the site groups see and change internal comments, on pages, blog posts and live docs', async ({
  page,
  pages,
  calls,
  pagesRun,
}) => {
  test.setTimeout(10 * 60_000);
  const { space, accounts } = pagesRun;
  const admins = await ownGroup(calls.admin, accounts.admin, 'confluence-admins');
  await withSiteGroups(page, [admins], accounts.admin, async () => {
    await spaceGroups(page, space.key, [], accounts.admin);
    await expect(
      page.getByText(`This space uses the site's groups: ${admins}.`, { exact: true }),
    ).toBeVisible();
    // A group name typed fast is searched whole.
    await typeFast(page, page.getByRole('textbox', { name: 'Find a group' }), admins);
    const found = await answer(page, 'findGroups', () =>
      page.getByRole('button', { name: 'Search', exact: true }).click(),
    );
    expect(found.value.groups.map((g) => g.name)).toContain(admins);

    const made = await pagesRun.createPage('internal comments', '<p>Customer escalation.</p>');
    const url = `${site()}${pagePath(space.key, made.id)}`;
    expect(await openComments(page, url)).toEqual({
      ok: true,
      value: { comments: [], cursor: null },
    });
    await expect(page.getByText('No internal comments yet.', { exact: true })).toBeVisible();
    const text = `Refund approved ${made.id}`;
    const added = await addComment(page, text, { fast: true });

    // Edit: the form starts from the stored text, again after Cancel; the saved text replaces the
    // old one and is marked edited.
    const editButton = page.getByRole('button', { name: 'Edit', exact: true });
    const form = page.getByRole('textbox', { name: 'Edit comment' });
    await editButton.click();
    await expect(form).toHaveValue(text);
    await form.fill('Dropped');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(form).toHaveCount(0);
    await editButton.click();
    await expect(form).toHaveValue(text);
    await typeFast(page, form, `${text}, sent`);
    const edited = await answer(page, 'edit', () =>
      page.getByRole('button', { name: 'Save', exact: true }).click(),
    );
    expect(edited).toMatchObject({
      ok: true,
      value: { id: added.id, rev: 2, text: `${text}, sent` },
    });
    await expect(page.getByText(`${text}, sent`, { exact: true })).toBeVisible();
    await expect(page.getByText(/\(edited\)/)).toBeVisible();
    // Read again, the stored comment is the text as typed.
    const stored = await openComments(page, url);
    expect(stored.value.comments.map((c) => c.text)).toEqual([`${text}, sent`]);

    // The member can view the page but is in no chosen group: the refusal and nothing else.
    expect(await openComments(pages.member, url)).toEqual({ ok: false, error: denied });
    await expect(pages.member.getByText(denied, { exact: true })).toBeVisible();
    await expect(pages.member.getByText(text)).toHaveCount(0);
    await expect(pages.member.getByRole('button', { name: 'Add internal comment' })).toHaveCount(0);

    // Delete asks first, then removes it.
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText("Delete this comment? This can't be undone.")).toBeVisible();
    const removed = await answer(page, 'remove', () =>
      page.getByRole('button', { name: 'Delete', exact: true }).click(),
    );
    expect(removed).toEqual({ ok: true, value: { id: added.id } });
    await expect(page.getByText('No internal comments yet.', { exact: true })).toBeVisible();

    // A blog post has its own thread.
    const post = await pagesRun.createBlogPost('internal comments');
    const postUrl = `${site()}/wiki/spaces/${space.key}/blog/${post.id}`;
    expect(await openComments(page, postUrl)).toEqual({
      ok: true,
      value: { comments: [], cursor: null },
    });
    await typeOnWhileAdding(page, `On the blog post ${post.id}`);
    expect(await openComments(pages.member, postUrl)).toEqual({ ok: false, error: denied });

    // So does a live doc, which Confluence serves as a page with the live subtype.
    const live = await pagesRun.createLiveDoc('internal comments');
    const liveUrl = `${site()}${pagePath(space.key, live.id)}`;
    expect(await openComments(page, liveUrl)).toEqual({
      ok: true,
      value: { comments: [], cursor: null },
    });
    await addComment(page, `On the live doc ${live.id}`);
    expect(await openComments(pages.member, liveUrl)).toEqual({ ok: false, error: denied });
  });
});

test('IC-02: calls an outsider sends directly are refused before any comment is read', async ({
  page,
  pages,
  calls,
  pagesRun,
}) => {
  test.setTimeout(8 * 60_000);
  const { space, accounts } = pagesRun;
  const admins = await ownGroup(calls.admin, accounts.admin, 'confluence-admins');
  await withSiteGroups(page, [admins], accounts.admin, async () => {
    await spaceGroups(page, space.key, [], accounts.admin);
    const made = await pagesRun.createPage('forged calls', '<p>Pricing exception.</p>');
    const url = `${site()}${pagePath(space.key, made.id)}`;
    await openComments(page, url);
    const comment = await addComment(page, `Kept internal ${made.id}`);

    for (const [name, payload] of [
      ['add', { text: 'Forged by the member' }],
      ['edit', { id: comment.id, rev: comment.rev, text: 'Changed by the member' }],
      ['remove', { id: comment.id, rev: comment.rev }],
      ['saveGroups', { groupIds: [], rev: 0 }],
    ])
      expect(await forge(pages.member, url, name, payload), name).toEqual({
        ok: false,
        error: name === 'saveGroups' ? 'This action isn’t available here.' : denied,
      });

    // Nothing changed.
    const after = await openComments(page, url);
    expect(after.value.comments.map((c) => [c.text, c.rev])).toEqual([[comment.text, 1]]);
  });
});

test("IC-03: a space's own groups replace the site's, and clearing them restores the site's", async ({
  page,
  pages,
  calls,
  pagesRun,
}) => {
  test.setTimeout(12 * 60_000);
  const { space, accounts } = pagesRun;
  const admins = await ownGroup(calls.admin, accounts.admin, 'confluence-admins');
  const users = await ownGroup(calls.admin, accounts.admin, 'confluence-users');
  await withSiteGroups(page, [admins], accounts.admin, async () => {
    const made = await pagesRun.createPage('space groups', '<p>Contract review.</p>');
    const hidden = await pagesRun.createPage('hidden from restricted', '<p>Board only.</p>');
    const url = `${site()}${pagePath(space.key, made.id)}`;
    const hiddenUrl = `${site()}${pagePath(space.key, hidden.id)}`;
    try {
      // Saved by this run also when an earlier one left this very list behind.
      await spaceGroups(page, space.key, [users], accounts.admin, { fresh: true });

      // A second settings page, opened before a save on the first, can't save over it.
      const other = await page.context().newPage();
      await dismissTips(other);
      try {
        await spaceSettingsPage(other, app, space.key, 'internal-comments');
        await expect(
          other.getByRole('button', { name: `Remove ${users}`, exact: true }),
        ).toBeVisible({ timeout: 60_000 });
        await chooseGroups(page, [users, admins], accounts.admin);
        await other.getByRole('button', { name: `Remove ${users}`, exact: true }).click();
        await expect(other.getByText('Unsaved changes.', { exact: true })).toBeVisible();
        const stale = await answer(other, 'saveGroups', () =>
          other.getByRole('button', { name: 'Save', exact: true }).click(),
        );
        expect(stale).toEqual({
          ok: false,
          error: 'Someone else changed these groups. Reload to see them.',
        });
        await expect(
          other.getByText('Someone else changed these groups. Reload to see them.', {
            exact: true,
          }),
        ).toBeVisible();
        await other.getByRole('button', { name: 'Reload', exact: true }).click();
        await expect(
          other.getByRole('button', { name: `Remove ${admins}`, exact: true }),
        ).toBeVisible({ timeout: 60_000 });
      } finally {
        await other.close();
      }
      await chooseGroups(page, [users], accounts.admin);

      await openComments(page, url);
      const mine = await addComment(page, `From the administrator ${made.id}`);

      // The member is in the space's group now: reads, adds, and can't change others' comments.
      const read = await openComments(pages.member, url);
      expect(read.value.comments.map((c) => [c.text, c.mine])).toEqual([[mine.text, false]]);
      await expect(pages.member.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
      await addComment(pages.member, `From the member ${made.id}`);
      expect(
        await forge(pages.member, url, 'edit', { id: mine.id, rev: mine.rev, text: 'Changed' }),
      ).toEqual({ ok: false, error: 'You can only change your own comments.' });
      expect(await forge(pages.member, url, 'remove', { id: mine.id, rev: mine.rev })).toEqual({
        ok: false,
        error: 'You can only change your own comments.',
      });

      // The restricted user, in the space's group too, reads a second page's thread while they can
      // view that page...
      await openComments(page, hiddenUrl);
      const board = await addComment(page, `Board only ${hidden.id}`);
      const viewable = await openComments(pages.restricted, hiddenUrl);
      expect(viewable.value.comments.map((c) => c.text)).toEqual([board.text]);
      // ...and loses it when the page is restricted to the others while their popup is still open:
      // the app reads the page as the viewer on every call, so Refresh answers only the refusal.
      await pagesRun.hideFromRestricted(hidden.id);
      expect(await refreshUntilRefused(pages.restricted)).toEqual({ ok: false, error: denied });
      await expect(pages.restricted.getByText(denied, { exact: true })).toBeVisible();
      await expect(pages.restricted.getByText(board.text)).toHaveCount(0);
      await expect(
        pages.restricted.getByRole('button', { name: 'Add internal comment' }),
      ).toHaveCount(0);
      // Confluence itself refuses them the page too.
      expect(
        (await pages.restricted.request.get(`${site()}/wiki/api/v2/pages/${hidden.id}`)).status(),
      ).toBe(404);
      // On the page they can still view they read both of its comments and nothing else.
      const restricted = await openComments(pages.restricted, url);
      expect(restricted.value.comments.map((c) => c.text)).toEqual([
        mine.text,
        `From the member ${made.id}`,
      ]);

      // Back to the site's groups. The administrator keeps their access (a Confluence
      // administrator, and in the site's group), so the save lands at once and asks nothing; the
      // page names the site's groups to them, and the member is refused again.
      await spaceGroups(page, space.key, [], accounts.admin);
      await expect(
        page.getByRole('button', { name: 'Save and end my access', exact: true }),
      ).toHaveCount(0);
      await expect(page.getByText('This save would end your own access.')).toHaveCount(0);
      await expect(
        page.getByText(`This space uses the site's groups: ${admins}.`, { exact: true }),
      ).toBeVisible();
      expect(await openComments(pages.member, url)).toEqual({ ok: false, error: denied });
    } finally {
      await spaceGroups(page, space.key, [], accounts.admin).catch((error) =>
        warn(`the group list of space ${space.key} was not cleared`, error),
      );
    }
  });
});
