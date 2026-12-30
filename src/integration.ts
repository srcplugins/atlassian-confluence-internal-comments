// Confluence reads as the caller, and the app's storage (spec, Verified APIs and scopes, Data).
import type { FetchAPI } from '@forge/api';
import type { privacy as forgePrivacy } from '@forge/api';
import type {
  kvs as forgeKvs,
  Sort as ForgeSort,
  Filter as ForgeFilter,
  FilterConditions as ForgeFilterConditions,
} from '@forge/kvs';
import { storageUnavailable, tooManyGroups, unreadableList } from './client';
import { RefusedError, UserError, confluenceReader } from './shared/confluence.mjs';
import { isRecord } from './shared/response.mjs';
import {
  former,
  isAccountId,
  isSaveOf,
  isUuid,
  isId,
  limits,
  readAccess,
  readComment,
  type Access,
  type Account,
  type Comment,
  type Group,
} from './model';

export interface ConfluenceDeps {
  api: Pick<FetchAPI, 'asUser'>;
  route: typeof import('@forge/api').route;
}

export interface StoreDeps {
  kvs: Pick<typeof forgeKvs, 'entity' | 'transact'>;
  Sort: typeof ForgeSort;
  Filter: typeof ForgeFilter;
  FilterConditions: Pick<typeof ForgeFilterConditions, 'equalTo'>;
}

export interface PrivacyDeps {
  privacy: Pick<typeof forgePrivacy, 'reportPersonalData'>;
}

export type ContentType = 'page' | 'blogpost';

/** A page or blog post as the caller can read it now. */
export interface Content {
  id: string;
  spaceId: string;
  status: string;
}

const unreadable = () => new UserError('Confluence returned unreadable data.');
// Group memberships are read 200 at a time, and at most 1,000 of them, however many Confluence
// answers a page.
const membershipCeiling = 1000;
const membershipPage = 200;

/** The account is in more groups than the app reads, and none of those read is on the list. */
export class TooManyGroups extends UserError {
  constructor() {
    super(tooManyGroups);
  }
}

/** A group name the app offers and stores: one with something to show. */
const isName = (value: unknown): value is string =>
  typeof value === 'string' && value.slice(0, 255).trim() !== '';

const operationsOf = (value: unknown) => {
  const operations = isRecord(value) ? value.operations : undefined;
  if (!Array.isArray(operations)) throw unreadable();
  return operations.filter(isRecord).map((o) => `${String(o.operation)}:${String(o.targetType)}`);
};

export function createConfluence({ api, route }: ConfluenceDeps) {
  const read = confluenceReader(api);
  return {
    /** The page or blog post, read as the caller: a refusal means they can't view it. */
    async content(type: ContentType, id: string): Promise<Content> {
      const value = await read(
        type === 'page' ? route`/wiki/api/v2/pages/${id}` : route`/wiki/api/v2/blogposts/${id}`,
      );
      if (
        !isRecord(value) ||
        value.id !== id ||
        !isId(value.spaceId) ||
        typeof value.status !== 'string'
      )
        throw unreadable();
      return { id, spaceId: value.spaceId, status: value.status };
    },
    /**
     * Whether the account belongs to one of these groups, as Confluence answers the caller now.
     * The first one found settles it. Throws TooManyGroups when the account's first 1,000
     * memberships hold none and more remain: the app can't say no without reading them.
     */
    async inAnyGroup(accountId: string, groupIds: ReadonlySet<string>) {
      // Each page starts after what the last one returned: Confluence may answer fewer than asked.
      let seen = 0;
      while (seen < membershipCeiling) {
        const start = String(seen);
        const limit = String(Math.min(membershipPage, membershipCeiling - seen));
        const value = await read(
          route`/wiki/rest/api/user/memberof?accountId=${accountId}&start=${start}&limit=${limit}`,
        );
        const results = isRecord(value) ? value.results : undefined;
        if (!Array.isArray(results)) throw unreadable();
        // The whole page is checked before any of it counts.
        const ids = results.map((group) => {
          if (!isRecord(group) || typeof group.id !== 'string') throw unreadable();
          return group.id;
        });
        if (ids.some((id) => groupIds.has(id))) return true;
        const links = isRecord(value) && isRecord(value._links) ? value._links : {};
        if (!links.next) return false;
        if (!ids.length) throw unreadable();
        seen += ids.length;
      }
      throw new TooManyGroups();
    },
    /** Whether the caller administers the space. */
    async administersSpace(spaceId: string) {
      const value = await read(route`/wiki/api/v2/spaces/${spaceId}/operations`);
      return operationsOf(value).includes('administer:space');
    },
    /** Whether the caller is a Confluence administrator. */
    async administersSite() {
      const value = await read(route`/wiki/rest/api/user/current?expand=operations`);
      return operationsOf(value).includes('administer:application');
    },
    /**
     * The group with this ID, as the caller can see it; null when Confluence answers that it
     * doesn't exist (404, measured for a deleted or unknown ID). Any other refusal or failure
     * throws as itself. A name must have something to show.
     */
    async group(id: string): Promise<Group | null> {
      let value: unknown;
      try {
        value = await read(route`/wiki/rest/api/group/by-id?id=${id}`);
      } catch (error) {
        // The shared reader names the status in a refusal's message; only 404 means no group.
        if (error instanceof RefusedError && error.message.includes('(HTTP 404)')) return null;
        throw error;
      }
      if (!isRecord(value) || value.id !== id || !isName(value.name)) throw unreadable();
      return { id, name: value.name.slice(0, 255) };
    },
    /** Groups whose names contain the query, up to the search limit. */
    async findGroups(query: string): Promise<Group[]> {
      const value = await read(
        route`/wiki/rest/api/group/picker?query=${query}&limit=${limits.groupSearch}`,
      );
      const results = isRecord(value) ? value.results : undefined;
      if (!Array.isArray(results)) throw unreadable();
      return results
        .filter(
          (g): g is { id: string; name: string } => isRecord(g) && isUuid(g.id) && isName(g.name),
        )
        .map((g) => ({ id: g.id, name: g.name.slice(0, 255) }));
    },
  };
}

class StorageUnavailable extends UserError {
  constructor() {
    super(storageUnavailable);
  }
}

async function stored<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch {
    throw new StorageUnavailable();
  }
}

// Custom Entity Store returns at most 100 entities per query.
const queryPage = 100;
// Atlassian's personal data reporting API takes at most 90 accounts a request, so the stored
// accounts are read 90 at a time: one store page is one request.
const reportPage = 90;
// An erasure rewrites at most this many store pages before leaving the rest for next week.
const rounds = 20;
// An account stored or refreshed less than this long ago is kept even when no comment names it
// yet: the index can lag behind the write that names it.
const accountGraceMs = 86_400_000;
// A new comment refreshes a registration this old, far inside the grace above, so a weekly run
// that reads a registration just before a comment lands never finds it old enough to remove.
const accountRefreshMs = 3_600_000;

/** Where a group list applies: the whole site, or one space. */
export type Scope = 'site' | `space-${string}`;

const unreadableStored = () => new UserError(unreadableList);
/** The revision an unreadable stored list still names, or 0 when it names none. */
const rawRev = (value: unknown) =>
  isRecord(value) && Number.isInteger(value.rev) && (value.rev as number) >= 0
    ? (value.rev as number)
    : 0;

export function createStore({
  kvs,
  Sort,
  Filter,
  FilterConditions,
  now = Date.now,
}: StoreDeps & {
  /** The clock, in milliseconds; tests inject one. */
  now?: () => number;
}) {
  const comments = () => kvs.entity<Comment>('comment');
  const lists = () => kvs.entity<Access>('access');
  const accounts = () => kvs.entity<Account>('account');
  const atRev = (rev: number) =>
    new Filter<{ rev: number }>().and('rev', FilterConditions.equalTo(rev));
  const get = async (id: string) => readComment(await stored(() => comments().get(id)));

  async function byAuthor(author: string, limit = queryPage) {
    const page = await stored(() =>
      comments()
        .query()
        .index('by-author', { partition: [author] })
        .sort(Sort.ASC)
        .limit(limit)
        .getMany(),
    );
    return page.results
      .map((r) => readComment(r.value))
      .filter((c): c is Comment => c !== undefined);
  }

  /**
   * Registers an account for the weekly personal data report before its ID is stored, and
   * refreshes a registration older than an hour, so `forget`, which waits a day, never removes an
   * account a new write is about to name.
   */
  async function register(accountId: string) {
    const known = await stored(() => accounts().get(accountId));
    if (known && now() - Date.parse(known.since) < accountRefreshMs) return;
    await stored(() =>
      accounts().set(accountId, { accountId, since: new Date(now()).toISOString() }),
    );
  }

  /**
   * Writes `next` only if the stored comment still has `next.rev - 1`. Returns false when someone
   * changed or deleted it first; throws when storage failed and nothing is known to have changed.
   */
  async function swap(next: Comment) {
    try {
      await kvs
        .transact()
        .set(next.id, next, { entityName: 'comment', conditions: atRev(next.rev - 1) })
        .execute();
      return true;
    } catch {
      // A failed condition and an outage look alike here: the record says which.
      const latest = await get(next.id);
      // The write landed and only its answer was lost.
      if (latest?.rev === next.rev && latest.text === next.text && latest.author === next.author)
        return true;
      if (latest?.rev !== next.rev - 1) return false;
      throw new StorageUnavailable();
    }
  }

  /** The lists this account saved last, as one store page of the index. */
  async function changedBy(accountId: string, limit = queryPage) {
    const page = await stored(() =>
      lists()
        .query()
        .index('by-changed-by', { partition: [accountId] })
        .sort(Sort.ASC)
        .limit(limit)
        .getMany(),
    );
    return page.results.map((r) => r.key);
  }

  /**
   * Names `former` instead of a closed account on every list it saved last, keeping each list's
   * revision so a settings window opened before still saves. Says whether it finished.
   */
  async function eraseFromLists(accountId: string) {
    for (let round = 0; round < rounds; round++) {
      const keys = await changedBy(accountId);
      let left = 0;
      let changed = 0;
      for (const key of keys) {
        const current = await storedList(key as Scope);
        if (current?.changedBy !== accountId) continue;
        left++;
        try {
          await kvs
            .transact()
            .set(
              key,
              { ...current, changedBy: former },
              { entityName: 'access', conditions: atRev(current.rev) },
            )
            .execute();
          changed++;
        } catch {
          const latest = await storedList(key as Scope);
          if (latest?.changedBy === accountId) throw new StorageUnavailable();
          // Saved again meanwhile, by someone else: this account is named there no more.
          changed++;
        }
      }
      // As for comments: a short page naming the account no more is done; a full one may hide more.
      if (!left && keys.length < queryPage) return true;
      if (!changed) return false;
    }
    return false;
  }

  /** The scope's list as stored: null when there never was one, undefined when unreadable. */
  async function storedList(scope: Scope) {
    const value = await stored(() => lists().get(scope));
    return value === undefined ? null : readAccess(value);
  }

  return {
    /** One page of the thread, oldest first. */
    async thread(contentId: string, cursor?: string) {
      let builder = comments()
        .query()
        .index('by-content', { partition: [contentId] })
        .sort(Sort.ASC)
        .limit(limits.listPage);
      if (cursor) builder = builder.cursor(cursor);
      const page = await stored(() => builder.getMany());
      return {
        comments: page.results
          .map((r) => readComment(r.value))
          .filter((c): c is Comment => c !== undefined && c.contentId === contentId),
        cursor: page.nextCursor,
      };
    },
    get,
    /**
     * Stores a new comment under its ID only while the ID is free. Returns the comment as stored:
     * this one, or the same add stored before (same author, content and text, never changed);
     * null when the ID holds anything else.
     */
    async add(comment: Comment) {
      await register(comment.author);
      try {
        await comments().set(comment.id, comment, { keyPolicy: 'FAIL_IF_EXISTS' });
        return comment;
      } catch {
        const latest = await get(comment.id);
        if (!latest) throw new StorageUnavailable();
        const same =
          latest.rev === 1 &&
          latest.author === comment.author &&
          latest.contentId === comment.contentId &&
          latest.text === comment.text;
        return same ? latest : null;
      }
    },
    swap,
    /** Deletes the comment only while it is still at its `rev`; false when it changed first. */
    async remove(comment: Comment) {
      try {
        await kvs
          .transact()
          .delete(comment.id, { entityName: 'comment', conditions: atRev(comment.rev) })
          .execute();
        return true;
      } catch {
        const latest = await stored(() => comments().get(comment.id));
        if (latest === undefined) return true;
        if (readComment(latest)?.rev !== comment.rev) return false;
        throw new StorageUnavailable();
      }
    },
    /** The scope's group list; null when none is set. A list that can't be read throws. */
    async access(scope: Scope): Promise<Access | null> {
      const value = await stored(() => lists().get(scope));
      if (value === undefined) return null;
      const read = readAccess(value);
      if (!read) throw unreadableStored();
      return read;
    },
    /**
     * Replaces the scope's group list, which the caller read at `rev` (0: no list yet), only while
     * it is still at that revision, naming `by` as who changed it and when. An empty list is kept,
     * with its revision, so a revision never repeats and a window opened before a clear can't save
     * over what came after. Returns the list as stored, or null when someone changed it first.
     */
    async saveAccess(scope: Scope, groups: Group[], rev: number, by: string) {
      const after: Access = {
        groups,
        rev: rev + 1,
        changedBy: by,
        changedAt: new Date(now()).toISOString(),
      };
      const ids = groups.map((g) => g.id);
      // A list found changed: by this save only if it landed and only its answer was lost.
      const settled = (latest: Access | null | undefined) => {
        if (latest === undefined) throw unreadableStored();
        return isSaveOf(latest, rev, by, ids) ? latest : null;
      };
      if (rev > 0) {
        await register(by);
        try {
          await kvs
            .transact()
            .set(scope, after, { entityName: 'access', conditions: atRev(rev) })
            .execute();
          return after;
        } catch {
          const latest = await storedList(scope);
          if (latest?.rev === rev) throw new StorageUnavailable();
          return settled(latest);
        }
      }
      // No list yet: written only while the key is free, so a second first save, or a failed one
      // that Forge applies late, can never replace one that landed.
      await register(by);
      try {
        await lists().set(scope, after, { keyPolicy: 'FAIL_IF_EXISTS' });
        return after;
      } catch {
        const latest = await storedList(scope);
        if (latest === null) throw new StorageUnavailable();
        return settled(latest);
      }
    },
    /** The revision of the scope's list when it is stored but unreadable; null otherwise. */
    async unreadable(scope: Scope) {
      const value = await stored(() => lists().get(scope));
      return value === undefined || readAccess(value) ? null : rawRev(value);
    },
    /**
     * Replaces the scope's unreadable list, which the caller saw at `rev`, only while it is still
     * that unreadable list; null when it changed first. Conditional on its revision when it names
     * one; one that names none can only be written over.
     */
    async replaceUnreadable(scope: Scope, groups: Group[], rev: number, by: string) {
      const after: Access = {
        groups,
        rev: rev + 1,
        changedBy: by,
        changedAt: new Date(now()).toISOString(),
      };
      await register(by);
      const value = await stored(() => lists().get(scope));
      if (value === undefined || readAccess(value) || rawRev(value) !== rev) return null;
      try {
        if (isRecord(value) && Number.isInteger(value.rev))
          await kvs
            .transact()
            .set(scope, after, { entityName: 'access', conditions: atRev(rev) })
            .execute();
        else await lists().set(scope, after);
        return after;
      } catch {
        const latest = await stored(() => lists().get(scope));
        const list = latest === undefined ? null : readAccess(latest);
        if (list)
          return isSaveOf(
            list,
            rev,
            by,
            groups.map((g) => g.id),
          )
            ? list
            : null;
        if (latest !== undefined && rawRev(latest) === rev) throw new StorageUnavailable();
        return null;
      }
    },
    /** The stored accounts, oldest first, one report request's worth at a time. */
    async accounts(cursor?: string) {
      let builder = accounts().query().index('by-since').sort(Sort.ASC).limit(reportPage);
      if (cursor) builder = builder.cursor(cursor);
      const page = await stored(() => builder.getMany());
      return {
        accounts: page.results.map((r) => r.value).filter((a) => isAccountId(a.accountId)),
        cursor: page.nextCursor,
      };
    },
    /**
     * Replaces a closed account's ID with `former` on every group list it saved last and every
     * comment it wrote, then removes the account, and says whether it finished. The comments and their text stay, as Confluence keeps
     * a closed account's comments.
     */
    async erase(accountId: string) {
      if (!(await eraseFromLists(accountId))) return false;
      for (let round = 0; round < rounds; round++) {
        const named = await byAuthor(accountId);
        if (!named.length) {
          await stored(() => accounts().delete(accountId));
          return true;
        }
        let left = 0;
        let changed = 0;
        for (const found of named) {
          const current = await get(found.id);
          if (current?.author !== accountId) continue;
          left++;
          if (await swap({ ...current, author: former, rev: current.rev + 1 })) changed++;
        }
        // The index can still list rewritten records for a while. When a whole short page of them
        // names the account no more, it is done (a closed account writes nothing new); a full
        // page of stale rows may hide more behind it, so that waits for next week's run.
        if (!left && named.length < queryPage) {
          await stored(() => accounts().delete(accountId));
          return true;
        }
        if (!changed) return false;
      }
      return false;
    },
    /**
     * Removes an account no comment or group list names any more, so its ID is neither kept nor
     * reported: only
     * a registration older than a day, and only while it is the one read.
     */
    async forget(account: Account) {
      if (!(now() - Date.parse(account.since) >= accountGraceMs)) return false;
      if ((await byAuthor(account.accountId, 1)).length) return false;
      if ((await changedBy(account.accountId, 1)).length) return false;
      try {
        await kvs
          .transact()
          .delete(account.accountId, {
            entityName: 'account',
            conditions: new Filter<Account>().and('since', FilterConditions.equalTo(account.since)),
          })
          .execute();
        return true;
      } catch {
        const current = await stored(() => accounts().get(account.accountId));
        if (current === undefined || current.since !== account.since) return false;
        throw new StorageUnavailable();
      }
    },
  };
}

export type Confluence = ReturnType<typeof createConfluence>;
export type Store = ReturnType<typeof createStore>;
