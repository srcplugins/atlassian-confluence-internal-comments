// A small Confluence site for handler tests: groups and who belongs to them, spaces and their
// administrators, Confluence administrators, and pages and blog posts with who may view each. It
// answers the six reads the app makes the way Confluence answers them (spec, Verified APIs and
// scopes): a page or blog post the caller can't view is 404, as is an unknown group. Every request
// is made as the account `as(accountId, fn)` runs `fn` for, so concurrent callers stay apart.
// `fault(fn)` lets a test change an answer: return a response, throw, or undefined for the normal
// one; `fn` may also change the site first (access revoked mid-call).
import { AsyncLocalStorage } from 'node:async_hooks';

const caller = new AsyncLocalStorage();

export function site() {
  const groups = new Map(); // id -> { id, name, members: Set }
  const spaces = new Map(); // id -> { admins: Set }
  const content = new Map(); // `${type}/${id}` -> { id, spaceId, status, viewers: Set }
  const siteAdmins = new Set();
  let membershipCap = Infinity;
  const calls = [];
  let fault;
  const json = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => structuredClone(body),
  });
  function answer(path, method) {
    const who = caller.getStore();
    if (method !== 'GET') return json(405, {});
    const url = new URL(path, 'https://site.test');
    const item = /^\/wiki\/api\/v2\/(pages|blogposts)\/(\d+)$/.exec(url.pathname);
    if (item) {
      const found = content.get(`${item[1] === 'pages' ? 'page' : 'blogpost'}/${item[2]}`);
      if (!found || !found.viewers.has(who)) return json(404, { message: 'private' });
      return json(200, { id: found.id, spaceId: found.spaceId, status: found.status, title: 'T' });
    }
    const operations = /^\/wiki\/api\/v2\/spaces\/(\d+)\/operations$/.exec(url.pathname);
    if (operations) {
      const space = spaces.get(operations[1]);
      if (!space) return json(404, {});
      return json(200, {
        operations: [
          { operation: 'read', targetType: 'space' },
          ...(space.admins.has(who) ? [{ operation: 'administer', targetType: 'space' }] : []),
        ],
      });
    }
    if (url.pathname === '/wiki/rest/api/user/current') {
      if (url.searchParams.get('expand') !== 'operations') return json(400, {});
      return json(200, {
        type: 'known',
        accountId: who,
        operations: [
          { operation: 'use', targetType: 'application' },
          ...(siteAdmins.has(who) ? [{ operation: 'administer', targetType: 'application' }] : []),
        ],
      });
    }
    if (url.pathname === '/wiki/rest/api/user/memberof') {
      // Measured: any signed-in user can read any user's groups.
      const account = url.searchParams.get('accountId');
      const start = Number(url.searchParams.get('start') ?? 0);
      // Confluence may answer fewer than asked ("fixed system limits"); `capMemberships` sets one.
      const limit = Math.min(Number(url.searchParams.get('limit') ?? 200), membershipCap);
      const all = [...groups.values()].filter((g) => g.members.has(account));
      const page = all.slice(start, start + limit);
      return json(200, {
        results: page.map((g) => ({ type: 'group', id: g.id, name: g.name })),
        start,
        limit,
        size: page.length,
        _links:
          start + limit < all.length
            ? { next: `/rest/api/user/memberof?start=${start + limit}` }
            : {},
      });
    }
    if (url.pathname === '/wiki/rest/api/group/by-id') {
      const group = groups.get(url.searchParams.get('id'));
      return group ? json(200, { type: 'group', id: group.id, name: group.name }) : json(404, {});
    }
    if (url.pathname === '/wiki/rest/api/group/picker') {
      const query = (url.searchParams.get('query') ?? '').toLowerCase();
      const found = [...groups.values()].filter((g) => g.name.toLowerCase().includes(query));
      return json(200, { results: found.map((g) => ({ type: 'group', id: g.id, name: g.name })) });
    }
    return json(400, {});
  }
  const requestConfluence = async (path, options) => {
    const method = options?.method ?? 'GET';
    calls.push({ as: caller.getStore(), path, method });
    // Lets other calls run between requests, as the network does.
    await new Promise((r) => setImmediate(r));
    const faulted = fault ? await fault({ path, method }) : undefined;
    if (faulted instanceof Error) throw faulted;
    if (faulted) return faulted;
    return answer(path, method);
  };
  let nextGroup = 1;
  return {
    calls,
    api: { asUser: () => ({ requestConfluence }), asApp: () => Error('Unexpected asApp') },
    route: (strings, ...values) =>
      strings.reduce(
        (out, part, i) =>
          out + part + (i < values.length ? encodeURIComponent(String(values[i])) : ''),
        '',
      ),
    /** Adds a group with these members and returns its ID. */
    group(name, members = []) {
      const id = `00000000-0000-4000-8000-${String(nextGroup++).padStart(12, '0')}`;
      groups.set(id, { id, name, members: new Set(members) });
      return id;
    },
    join: (groupId, accountId) => groups.get(groupId).members.add(accountId),
    leave: (groupId, accountId) => groups.get(groupId).members.delete(accountId),
    deleteGroup: (groupId) => groups.delete(groupId),
    renameGroup: (groupId, name) => (groups.get(groupId).name = name),
    /** Answers at most `n` memberships a page, whatever the request's limit; undefined: no cap. */
    capMemberships: (n) => (membershipCap = n ?? Infinity),
    space(id, { admins = [] } = {}) {
      spaces.set(id, { admins: new Set(admins) });
    },
    siteAdmin: (accountId) => siteAdmins.add(accountId),
    /** Adds a page (or with `type: 'blogpost'`, a blog post) that `viewers` can view. */
    content(id, { type = 'page', spaceId = '42', viewers = [], status = 'current' } = {}) {
      const item = { id, spaceId, status, viewers: new Set(viewers) };
      content.set(`${type}/${id}`, item);
      return item;
    },
    restrict: (id, accountId, type = 'page') =>
      content.get(`${type}/${id}`).viewers.delete(accountId),
    fault: (fn) => {
      fault = fn;
    },
    as: (accountId, fn) => caller.run(accountId, fn),
    status: json,
  };
}
