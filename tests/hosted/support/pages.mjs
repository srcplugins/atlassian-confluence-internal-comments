// A journaled content run for Internal Comments' hosted journeys: marked pages and blog posts in
// the app's fixture space, created by the administrator and purged at cleanup. Each one is
// journaled before the request that creates it; a restriction is sent once and never repeated (an
// uncertain answer is settled by a read), and every one is recorded in the journal's checks.
import { randomUUID } from 'node:crypto';
import { FixtureRun, isRunMarker, markers } from '@srcplugins/atlassian-forge-test-framework/core';
import {
  confluenceTarget,
  findSpace,
  journalFile,
  pageAdapter,
} from '@srcplugins/atlassian-forge-test-framework/confluence';

const app = 'internal-comments';
const ok = (status) => status >= 200 && status < 300;
const refused = (stage, status) =>
  Object.assign(Error(`Confluence ${stage} refused (HTTP ${status}).`), {
    definitiveRejection: [400, 401, 403, 404, 409].includes(status),
    status,
  });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Marked blog posts, as the framework's pageAdapter does pages: owned by marker and title. */
function blogPostAdapter(call, space, runId) {
  const owned = (expected) =>
    isRunMarker(expected?.marker, runId) &&
    typeof expected.title === 'string' &&
    expected.title.startsWith(`${expected.marker} `);
  const read = async (id) => {
    const { status, body } = await call(
      `/wiki/api/v2/blogposts/${id}?status=current&status=trashed&status=draft`,
    );
    if (status === 404) return null;
    if (!ok(status)) throw refused('blog post read', status);
    return body;
  };
  const find = async (expected) => {
    if (!owned(expected)) throw Error('Unmarked blog post fixture.');
    const { status, body } = await call(
      `/wiki/api/v2/spaces/${space.id}/blogposts?title=${encodeURIComponent(expected.title)}&status=current&status=trashed&limit=5`,
    );
    if (!ok(status)) throw refused('blog post search', status);
    return (body?.results ?? []).filter((post) => post.title === expected.title);
  };
  return {
    async create(expected) {
      if (!owned(expected)) throw Error('Unmarked blog post fixture.');
      const { status, body } = await call('/wiki/api/v2/blogposts', 'POST', {
        spaceId: space.id,
        status: 'current',
        title: expected.title,
        body: { representation: 'storage', value: '<p>Synthetic data only.</p>' },
      });
      if (!ok(status)) throw refused('blog post create', status);
      return { id: body?.id };
    },
    find,
    absent: async (expected) => (await find(expected)).length === 0,
    read,
    async verify(entry, current) {
      let post = current ?? (await read(entry.id));
      for (let i = 0; !post && current === undefined && i < 4; i++) {
        await pause(2000);
        post = await read(entry.id);
      }
      if (
        !owned(entry.expected) ||
        post?.title !== entry.expected.title ||
        String(post.spaceId) !== space.id
      )
        throw Error('Blog post ownership mismatch');
    },
    async remove(entry) {
      const post = await read(entry.id);
      if (post?.status !== 'trashed') {
        const trashed = await call(`/wiki/api/v2/blogposts/${entry.id}`, 'DELETE');
        if (!ok(trashed.status)) throw refused('blog post delete', trashed.status);
      }
      const purged = await call(`/wiki/api/v2/blogposts/${entry.id}?purge=true`, 'DELETE');
      if (!ok(purged.status)) throw refused('blog post purge', purged.status);
      for (let i = 0; i < 4 && (await read(entry.id)) !== null; i++) await pause(2000);
    },
  };
}

/** Marked live docs: pages with the `live` subtype, read, verified and removed as pages. */
function liveDocAdapter(call, space, runId) {
  const pages = pageAdapter(call, space, runId);
  return {
    ...pages,
    async create(expected) {
      if (
        !isRunMarker(expected?.marker, runId) ||
        !expected.title?.startsWith(`${expected.marker} `)
      )
        throw Error('Unmarked live doc fixture.');
      const { status, body } = await call('/wiki/api/v2/pages', 'POST', {
        spaceId: space.id,
        status: 'current',
        title: expected.title,
        subtype: 'live',
        body: { representation: 'storage', value: '<p>Synthetic data only.</p>' },
      });
      if (!ok(status)) throw refused('live doc create', status);
      if (body?.subtype !== 'live') throw Error('Confluence made the live doc as another type.');
      return { id: body?.id };
    },
  };
}

async function accountId(call) {
  const { status, body } = await call('/wiki/rest/api/user/current');
  if (status !== 200 || typeof body?.accountId !== 'string' || body.type !== 'known')
    throw Error('Signed-in account unavailable.');
  return body.accountId;
}

/**
 * Opens a content run as the administrator (`admin`), with the member's and the restricted user's
 * REST calls.
 * @param {{ admin: any, member: any, restricted: any }} calls
 */
export async function pageRun({ admin, member, restricted }) {
  const runId = randomUUID();
  const journal = journalFile(runId);
  const space = await findSpace(admin, app);
  if (!space) throw Error('Fixture space missing: run forge-test prepare.');
  const run = FixtureRun.create({
    app,
    site: confluenceTarget().host,
    projectId: space.id,
    save: journal.save,
    adapters: {
      page: pageAdapter(admin, space, runId),
      blogpost: blogPostAdapter(admin, space, runId),
      livedoc: liveDocAdapter(admin, space, runId),
    },
    runId,
  });
  const accounts = {
    admin: await accountId(admin),
    member: await accountId(member),
    restricted: await accountId(restricted),
  };
  if (new Set(Object.values(accounts)).size !== 3)
    throw Error('Three distinct Confluence identities required.');
  let count = 0;
  const created = async (kind, name, body) => {
    const marker = markers.runMarker(runId, ++count);
    const entry = await run.create(kind, { marker, title: `${marker} ${name}`, body });
    return { id: entry.id, title: entry.expected.title };
  };
  /** Sends one read restriction once; an uncertain answer is settled by reading it back. */
  async function restrictRead(pageId, ids) {
    if (!run.state.resources.some((r) => r.kind === 'page' && r.id === pageId))
      throw Error('Only a run page can be changed.');
    const name = `restrict read ${pageId} to ${ids.length}`;
    run.check(name, 'sending');
    let status;
    try {
      ({ status } = await admin(`/wiki/rest/api/content/${pageId}/restriction`, 'PUT', {
        results: [
          {
            operation: 'read',
            restrictions: { user: { results: ids.map((id) => ({ accountId: id })) } },
          },
        ],
      }));
    } catch {
      status = null;
    }
    run.check(name, status);
    if (status === 200) return;
    const current = await admin(
      `/wiki/rest/api/content/${pageId}/restriction/byOperation/read?expand=restrictions.user`,
    );
    const set = new Set((current.body?.restrictions?.user?.results ?? []).map((u) => u.accountId));
    if (!(set.size === ids.length && ids.every((id) => set.has(id))))
      throw Error(`Restriction not applied (HTTP ${status}).`);
  }
  return {
    run,
    space,
    accounts,
    /** A disposable page created by the administrator from storage format. */
    createPage: (name, storage) => created('page', name, storage),
    /** A disposable blog post created by the administrator. */
    createBlogPost: (name) => created('blogpost', name),
    /** A disposable live doc created by the administrator. */
    createLiveDoc: (name) => created('livedoc', name),
    /** Only the administrator and the member may view the page. */
    hideFromRestricted: (pageId) => restrictRead(pageId, [accounts.admin, accounts.member]),
    cleanup: () => run.cleanup(),
  };
}
