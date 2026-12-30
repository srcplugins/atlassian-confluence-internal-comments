// What each resolver does (spec, Behavior and limits, Writes). Every comment call first reads the
// page or blog post as the caller, then the group list for its space, then the caller's groups,
// and touches comments only after all three allow it. Nothing is cached between calls.
import { randomUUID } from 'node:crypto';
import { RefusedError, UserError } from './shared/confluence.mjs';
import { isRecord } from './shared/response.mjs';
import {
  archived,
  commentChanged,
  denied,
  draft,
  endsAccess,
  fromPage,
  fromSpace,
  gone,
  groupGone,
  groupsChanged,
  keyReused,
  notAdmin,
  notInternal,
  notSetUp,
  notSiteAdmin,
  notYours,
  unreadableList,
} from './client';
import {
  TooManyGroups,
  type Confluence,
  type ContentType,
  type Scope,
  type Store,
} from './integration';
import {
  former,
  hasHidden,
  hasVisible,
  isAccountId,
  isSaveOf,
  isUuid,
  isId,
  limits,
  type Access,
  type Comment,
  type Group,
} from './model';
export { UserError };

/** Who is asking about which page or blog post, from the resolver's trusted context only. */
export interface Reader {
  accountId: string;
  contentId: string;
  type: ContentType;
}

/** A space's stored lists as one call read them. */
interface SpaceLists {
  own: Access | null;
  /** Undefined when not read: the space has groups of its own. */
  site: Access | null | undefined;
  inForce: Access | null;
  /** Set by the admin check when it found the caller to be a Confluence administrator. */
  administers?: boolean;
}

/** A group as a settings page shows it: flagged when Confluence says it no longer exists. */
type Shown = Group & { gone?: true };

/** Who is changing which group list, from the resolver's trusted context only. */
export interface Admin {
  accountId: string;
  /** The space for a space settings page; null for Confluence settings. */
  spaceId: string | null;
}

const extensionOf = (context: unknown) =>
  isRecord(context) && isRecord(context.extension) ? context.extension : {};

/** The trusted reader: account and content, from the byline item's context. */
export function reader(context: unknown): Reader {
  const content = extensionOf(context).content;
  if (!isRecord(context) || !isAccountId(context.accountId)) throw new UserError(denied);
  if (
    !isRecord(content) ||
    !isId(content.id) ||
    !['page', 'blogpost'].includes(String(content.type))
  )
    throw new UserError(fromPage);
  return {
    accountId: context.accountId,
    contentId: content.id,
    type: content.type as ContentType,
  };
}

/** The trusted administrator: account and, on a space settings page, the space. */
export function admin(context: unknown, inSpace: boolean): Admin {
  if (!isRecord(context) || !isAccountId(context.accountId)) throw new UserError(notAdmin);
  if (!inSpace) return { accountId: context.accountId, spaceId: null };
  const space = extensionOf(context).space;
  if (!isRecord(space) || !isId(space.id)) throw new UserError(fromSpace);
  return { accountId: context.accountId, spaceId: space.id };
}

const payloadOf = (payload: unknown) => {
  if (payload === undefined || payload === null) return {};
  if (!isRecord(payload)) throw new UserError('The request was malformed.');
  return payload;
};

/** Typed comment text: trimmed, with something to read, bounded, with nothing a reader can't see. */
function commentText(value: unknown) {
  if (typeof value !== 'string' || !hasVisible(value))
    throw new UserError('Write a comment first.');
  const text = value.trim();
  if (text.length > limits.text)
    throw new UserError(`A comment can have at most ${limits.text} characters.`);
  if (hasHidden(text))
    throw new UserError("A comment can't contain invisible or direction-changing characters.");
  return text;
}

const revOf = (value: unknown) => {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 2 ** 31 - 1)
    throw new UserError('The request was malformed.');
  return value as number;
};

/** What the byline shows of a comment. */
const view = (c: Comment, accountId: string) => ({
  id: c.id,
  author: isAccountId(c.author) ? c.author : null,
  createdAt: c.createdAt,
  editedAt: c.editedAt ?? null,
  text: c.text,
  rev: c.rev,
  mine: c.author === accountId,
});

/** A refusal from Confluence means no access; anything else is a failure the caller sees. */
async function orDenied<T>(read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (error instanceof RefusedError) throw new UserError(denied);
    throw error;
  }
}

export function createService({
  confluence,
  store,
  now = Date.now,
}: {
  confluence: Confluence;
  store: Store;
  now?: () => number;
}) {
  /**
   * A space's lists, each read once: its own and, only while that has no groups, the site's
   * (`site` is undefined when it wasn't read). `inForce` is the one that applies there: its own
   * when it has groups, else the site's; or none.
   */
  async function listsOf(spaceId: string): Promise<SpaceLists> {
    const space = await store.access(`space-${spaceId}`);
    if (space?.groups.length) return { own: space, site: undefined, inForce: space };
    const site = await store.access('site');
    return { own: space, site, inForce: site?.groups.length ? site : null };
  }
  /**
   * The groups to store for a save, in the order sent, each looked up now as the administrator. A
   * group added must exist: Confluence's 404 refuses the save as a deleted group, and any other
   * refusal or failure as itself. A group the list already holds keeps its place even once
   * deleted on the site, so it never blocks a save that keeps it, and takes its current name.
   */
  async function lookUp(ids: string[], stored: Map<string, Group>) {
    const shown = await Promise.all(
      ids.map(async (id): Promise<Shown> => {
        const kept = stored.get(id);
        if (!kept) {
          const found = await confluence.group(id);
          if (!found) throw new UserError(groupGone);
          return found;
        }
        try {
          return (await confluence.group(id)) ?? { ...kept, gone: true };
        } catch {
          return kept;
        }
      }),
    );
    return { shown, groups: shown.map((g): Group => ({ id: g.id, name: g.name })) };
  }

  const isMember = (accountId: string, list: Pick<Access, 'groups'>) =>
    confluence.inAnyGroup(accountId, new Set(list.groups.map((g) => g.id)));

  /** The checks every comment call makes, in the spec's order. */
  async function allow(who: Reader) {
    const content = await orDenied(() => confluence.content(who.type, who.contentId));
    // Archived content and drafts say so: the viewer can see the content and its status already.
    if (content.status === 'archived') throw new UserError(archived);
    if (content.status === 'draft') throw new UserError(draft);
    if (content.status !== 'current') throw new UserError(denied);
    const list = (await listsOf(content.spaceId)).inForce;
    if (!list) throw new UserError(notSetUp);
    if (!(await orDenied(() => isMember(who.accountId, list)))) throw new UserError(denied);
  }

  /** The caller's own comment on this content, at the revision the UI saw. */
  async function own(who: Reader, payload: unknown) {
    const { id, rev } = payloadOf(payload);
    if (!isUuid(id)) throw new UserError('The request was malformed.');
    const seen = revOf(rev);
    const comment = await store.get(id);
    if (!comment || comment.contentId !== who.contentId) throw new UserError(gone);
    if (comment.author !== who.accountId) throw new UserError(notYours);
    if (comment.rev !== seen) throw new UserError(commentChanged);
    return comment;
  }

  /** Asks Confluence, as the caller; a refusal from Confluence counts as no. */
  async function may(check: () => Promise<boolean>) {
    try {
      return await check();
    } catch (error) {
      if (error instanceof RefusedError) return false;
      throw error;
    }
  }

  /**
   * How the account gets in: as a member of the list, or else as a Confluence administrator (asked
   * only of someone the list doesn't let in). Otherwise why the app can't say (someone in more
   * groups than it reads), or nothing.
   */
  async function readsOrAdministers(
    accountId: string,
    list: Pick<Access, 'groups'> | null,
  ): Promise<'member' | 'administrator' | TooManyGroups | undefined> {
    // Someone in more groups than the app reads may still be a Confluence administrator.
    let uncounted: TooManyGroups | undefined;
    const reads = async () => {
      try {
        return !!list?.groups.length && (await isMember(accountId, list));
      } catch (error) {
        if (!(error instanceof TooManyGroups)) throw error;
        uncounted = error;
        return false;
      }
    };
    if (await may(reads)) return 'member';
    if (await may(() => confluence.administersSite())) return 'administrator';
    return uncounted;
  }

  /**
   * Confluence administrators change the site's list. A space's list is changed by its
   * administrators, and only by those who can already read the space's internal comments, or
   * who are Confluence administrators: otherwise choosing their own group would show them every
   * earlier comment there (spec, Threat model). Returns the space's lists as read for that
   * check, and whether it found the caller to be a Confluence administrator, so the call reads
   * and asks none of it twice; nothing for Confluence settings.
   */
  async function requireAdmin(who: Admin) {
    if (!who.spaceId) {
      if (!(await may(() => confluence.administersSite()))) throw new UserError(notSiteAdmin);
      return undefined;
    }
    const spaceId = who.spaceId;
    if (!(await may(() => confluence.administersSpace(spaceId)))) throw new UserError(notAdmin);
    const lists = await listsOf(spaceId);
    const by = await readsOrAdministers(who.accountId, lists.inForce);
    if (typeof by !== 'string') throw by ?? new UserError(notInternal);
    return { ...lists, administers: by === 'administrator' };
  }
  const scopeOf = (who: Admin): Scope => (who.spaceId ? `space-${who.spaceId}` : 'site');

  /**
   * A space left without groups shows the site's, as its settings page will: only to someone they
   * let in, or a Confluence administrator. Anyone else is told only that the site's groups apply
   * (`hidden`), never which: without that the page would say nobody reads there. `read` is the
   * site's list when the admin check read it (the caller is one of those already), undefined when
   * it wasn't read; `administers` when the call already found a Confluence administrator.
   */
  async function siteShown(
    who: Admin,
    groups: Group[],
    read: Access | null | undefined,
    administers: boolean,
  ): Promise<{ list: Access | null; hidden?: true }> {
    if (read !== undefined) return { list: read };
    if (!who.spaceId || groups.length) return { list: null };
    const list = await store.access('site');
    if (!list?.groups.length) return { list: null };
    return administers || typeof (await readsOrAdministers(who.accountId, list)) === 'string'
      ? { list }
      : { list: null, hidden: true };
  }

  /**
   * Whether the caller could still change this list once `groups` are saved: false for a space
   * administrator the list then in force (these groups, else the site's) doesn't let in, who isn't
   * a Confluence administrator. `read` is the space's lists as the admin check read them, with
   * whether it found a Confluence administrator, and `site` what `siteShown` answered for this
   * save, so nothing is asked of Confluence twice. Someone in more groups than the app reads
   * counts as shut out, as their next call will find them.
   */
  async function keepsAccess(
    who: Admin,
    groups: Group[],
    read: Omit<SpaceLists, 'inForce'>,
    site: { list: Access | null; hidden?: true },
  ) {
    if (!who.spaceId || read.administers) return true;
    if (groups.length) {
      // Whoever the space's list let in, it still does while every group of it stays.
      const before = read.own?.groups ?? [];
      if (before.length && before.every((g) => groups.some((kept) => kept.id === g.id)))
        return true;
      return typeof (await readsOrAdministers(who.accountId, { groups })) === 'string';
    }
    // No groups before either: the site's list, or none, was in force and let the caller in.
    if (read.site !== undefined) return true;
    if (site.hidden) return false;
    // The site's list lets them in; with no groups there, only a Confluence administrator stays.
    return !!site.list || may(() => confluence.administersSite());
  }

  /**
   * For a call that met an unreadable list: the revision it names, when it is this scope's own
   * list and the caller is a Confluence administrator, who may replace it. Otherwise the error
   * stands. (The scope's own admin check passed before any list was read.)
   */
  async function replaceable(who: Admin, error: unknown) {
    if (!(error instanceof UserError) || error.message !== unreadableList) throw error;
    const rev = await store.unreadable(scopeOf(who));
    if (rev === null || !(await may(() => confluence.administersSite()))) throw error;
    return rev;
  }
  /** The lists a settings call works on: the space's as already read, or the site's, read now. */
  const listsFor = async (read: SpaceLists | undefined): Promise<Omit<SpaceLists, 'inForce'>> =>
    read ?? { own: await store.access('site'), site: null };

  /**
   * Stored groups as Confluence names them now: a renamed group by its new name, a deleted one by
   * its stored name and flagged gone. A lookup refused or failed leaves the group as stored: the
   * page still shows, and only a 404 says a group is gone.
   */
  const current = (groups: Group[]): Promise<Shown[]> =>
    Promise.all(
      groups.map(async (g) => {
        try {
          return (await confluence.group(g.id)) ?? { ...g, gone: true as const };
        } catch {
          return g;
        }
      }),
    );

  /**
   * What a settings page shows of its list; `site` is the site's list, for a space without its own,
   * with `hidden` when the site's groups apply there but the caller may not see them. `shown` is
   * the list's groups when they were already looked up.
   */
  const settingsView = async (
    who: Admin,
    list: Access | null,
    site: { list: Access | null; hidden?: true },
    shown?: Shown[],
  ) => ({
    scope: who.spaceId ? 'space' : 'site',
    groups: shown ?? (await current(list?.groups ?? [])),
    rev: list?.rev ?? 0,
    // The site's groups only while they apply in the space: once it has its own, they don't.
    siteGroups: who.spaceId && !list?.groups.length ? await current(site.list?.groups ?? []) : [],
    ...(site.hidden ? { siteHidden: true as const } : {}),
    // Who saved the list last, and when; a closed account's name isn't kept.
    changed: list
      ? { by: list.changedBy === former ? null : list.changedBy, at: list.changedAt }
      : null,
  });

  return {
    async list(who: Reader, payload: unknown) {
      const { cursor } = payloadOf(payload);
      if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length > 2000))
        throw new UserError('The request was malformed.');
      await allow(who);
      const page = await store.thread(who.contentId, cursor);
      return {
        comments: page.comments.map((c) => view(c, who.accountId)),
        cursor: page.cursor ?? null,
      };
    },
    async add(who: Reader, payload: unknown) {
      const { text: typed, key } = payloadOf(payload);
      const text = commentText(typed);
      // The popup's key for this draft, the same each time it sends it again: the comment's ID, so
      // an add whose answer was lost and is sent again is stored once.
      if (key !== undefined && !isUuid(key)) throw new UserError('The request was malformed.');
      await allow(who);
      const comment: Comment = {
        id: key ?? randomUUID(),
        contentId: who.contentId,
        author: who.accountId,
        createdAt: new Date(now()).toISOString(),
        text,
        rev: 1,
      };
      const added = await store.add(comment);
      if (!added) throw new UserError(keyReused);
      return view(added, who.accountId);
    },
    async edit(who: Reader, payload: unknown) {
      const text = commentText(payloadOf(payload).text);
      await allow(who);
      const comment = await own(who, payload);
      // Saving the same text changes nothing, and isn't marked edited.
      if (text === comment.text) return view(comment, who.accountId);
      const next = {
        ...comment,
        text,
        editedAt: new Date(now()).toISOString(),
        rev: comment.rev + 1,
      };
      if (!(await store.swap(next))) throw new UserError(commentChanged);
      return view(next, who.accountId);
    },
    async remove(who: Reader, payload: unknown) {
      await allow(who);
      const comment = await own(who, payload);
      if (!(await store.remove(comment))) throw new UserError(commentChanged);
      return { id: comment.id };
    },
    async settings(who: Admin) {
      let lists;
      try {
        lists = await listsFor(await requireAdmin(who));
      } catch (error) {
        const rev = await replaceable(who, error);
        return { ...(await settingsView(who, null, { list: null })), rev, unreadable: true };
      }
      return settingsView(who, lists.own, { list: lists.site ?? null });
    },
    async findGroups(who: Admin, payload: unknown) {
      const { query } = payloadOf(payload);
      if (typeof query !== 'string' || !query.trim())
        throw new UserError('Type part of a group name.');
      if (query.length > limits.groupQuery)
        throw new UserError(`Type at most ${limits.groupQuery} characters.`);
      await requireAdmin(who);
      return { groups: await confluence.findGroups(query.trim()) };
    },
    async saveGroups(who: Admin, payload: unknown) {
      const { groupIds, rev, confirmed } = payloadOf(payload);
      const seen = revOf(rev);
      if (
        !Array.isArray(groupIds) ||
        !groupIds.every(isUuid) ||
        new Set(groupIds).size !== groupIds.length ||
        !(confirmed === undefined || confirmed === true)
      )
        throw new UserError('The request was malformed.');
      if (groupIds.length > limits.groups)
        throw new UserError(`A list can have at most ${limits.groups} groups.`);
      const ids = groupIds as string[];
      let read;
      try {
        read = await listsFor(await requireAdmin(who));
      } catch (error) {
        // The scope's list is unreadable: a Confluence administrator replaces it.
        if ((await replaceable(who, error)) !== seen) throw new UserError(groupsChanged);
        const { shown, groups } = await lookUp(ids, new Map());
        // Only a Confluence administrator replaces one.
        const site = await siteShown(who, groups, undefined, true);
        const saved = await store.replaceUnreadable(scopeOf(who), groups, seen, who.accountId);
        if (!saved) throw new UserError(groupsChanged);
        return settingsView(who, saved, site, shown);
      }
      const before = read.own;
      if ((before?.rev ?? 0) !== seen) {
        // The same save sent again because its answer was lost: the stored list is that save.
        if (isSaveOf(before, seen, who.accountId, ids))
          return settingsView(who, before, { list: read.site ?? null });
        throw new UserError(groupsChanged);
      }
      const { shown, groups } = await lookUp(ids, new Map(before?.groups.map((g) => [g.id, g])));
      // Everything the answer needs is read before the write, so a save that lands is never
      // answered as a failure.
      const site = await siteShown(who, groups, read.site, !!read.administers);
      // A save that would shut its own saver out is asked about first (spec, Features): the page
      // sends it again as confirmed.
      if (!confirmed && !(await keepsAccess(who, groups, read, site)))
        throw new UserError(endsAccess);
      const saved = await store.saveAccess(scopeOf(who), groups, seen, who.accountId);
      if (!saved) throw new UserError(groupsChanged);
      return settingsView(who, saved, site, shown);
    },
  };
}

export type Service = ReturnType<typeof createService>;
