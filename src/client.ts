// Readers for resolver responses: the UI renders only values of the expected shape. A malformed
// envelope or value throws.
import { isRecord, isText, unwrapResponse } from './shared/response.mjs';
import { limits } from './model';

export interface CommentView {
  id: string;
  /** Null once the author's account was closed. */
  author: string | null;
  createdAt: string;
  editedAt: string | null;
  text: string;
  rev: number;
  mine: boolean;
}

export interface GroupView {
  id: string;
  name: string;
  /** Confluence says the group no longer exists. */
  gone?: true;
}

export interface SettingsView {
  scope: 'site' | 'space';
  groups: GroupView[];
  rev: number;
  siteGroups: GroupView[];
  /** The site's groups apply in this space, and this person may not see which they are. */
  siteHidden?: true;
  /** Who saved the list last (null once their account was closed) and when; null if unknown. */
  changed: { by: string | null; at: string } | null;
  /** The stored list can't be read: a save replaces it. */
  unreadable?: true;
}

/** The one refusal: it never says which check failed (spec, Behavior and limits). */
export const denied = "You can't see internal comments on this page.";
export const notSetUp =
  "Internal comments aren't set up yet. A Confluence administrator chooses the groups in Confluence administration.";
export const storageUnavailable = 'App storage is unavailable. Try again shortly.';
export const unlicensed =
  'Internal Comments for Confluence has no active subscription on this site. A site administrator can subscribe in Atlassian Administration.';
export const notAdmin = 'Only space administrators can change these settings.';
export const notSiteAdmin = 'Only Confluence administrators can change these settings.';
export const notInternal =
  "Only Confluence administrators, or space administrators who can read this space's internal comments, can change its groups.";
export const archived = "Internal comments aren't available on archived content.";
export const draft = 'Internal comments are available once this is published.';
/** Answers no retry can change: shown as information, with nothing to try again. */
export const refusals: readonly string[] = [
  denied,
  archived,
  draft,
  notSetUp,
  unlicensed,
  notAdmin,
  notSiteAdmin,
  notInternal,
];
export const fromPage = 'Open internal comments from a Confluence page or blog post.';
export const fromSpace = 'Open these settings from a Confluence space.';
export const unreadableList =
  'The stored group list is unreadable. A Confluence administrator can replace it in its settings.';
export const tooManyGroups =
  'You belong to more groups than this app can check. Ask a Confluence administrator.';
/** Failures no retry can change either: shown as errors, with nothing to try again. */
export const lasting: readonly string[] = [fromPage, fromSpace, unreadableList, tooManyGroups];

export const gone = 'This comment no longer exists.';
export const notYours = 'You can only change your own comments.';
export const keyReused = 'The comment could not be added. Refresh and add it again.';
export const commentChanged = 'This comment changed in another window. Refresh to see it.';
export const groupsChanged = 'Someone else changed these groups. Reload to see them.';
export const groupGone = 'One of the groups no longer exists. Reload and choose again.';
/**
 * Asked before a space's list is saved by someone the save would shut out: nothing was written,
 * and the same save sent again as confirmed goes through.
 */
export const endsAccess =
  "This save would end your own access. After it, no group that applies in this space would let you in, and you aren't a Confluence administrator, so you could no longer read internal comments here or change these settings. A Confluence administrator, or a space administrator who still has access here, could change them back.";
/** What Reload on a settings page can help with: the stored list may differ from the one shown. */
export const reloadable: readonly string[] = [groupsChanged, groupGone];

const invalid = () => Error('Invalid response');
const isFilled = (value: unknown, max: number): value is string =>
  isText(value, max) && value.trim() !== '';
const isTime = (value: unknown): value is string =>
  isFilled(value, 30) && !Number.isNaN(Date.parse(value));
const isRev = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0;

function comment(value: unknown): CommentView {
  if (
    !isRecord(value) ||
    !isFilled(value.id, 64) ||
    !(value.author === null || isFilled(value.author, 128)) ||
    !isTime(value.createdAt) ||
    !(value.editedAt === null || isTime(value.editedAt)) ||
    !isFilled(value.text, limits.text) ||
    !isRev(value.rev) ||
    typeof value.mine !== 'boolean'
  )
    throw invalid();
  return {
    id: value.id,
    author: value.author,
    createdAt: value.createdAt,
    editedAt: value.editedAt,
    text: value.text,
    rev: value.rev,
    mine: value.mine,
  };
}

/**
 * A group. The app stores only names with something to show; a stored name with nothing to show
 * is shown as the group's ID, so the page still loads and the group can be removed.
 */
function group(value: unknown): GroupView {
  if (
    !isRecord(value) ||
    !isFilled(value.id, 64) ||
    !isText(value.name, 255) ||
    !(value.gone === undefined || value.gone === true)
  )
    throw invalid();
  return {
    id: value.id,
    name: value.name.trim() ? value.name : value.id,
    ...(value.gone ? { gone: true as const } : {}),
  };
}

const groups = (value: unknown) => {
  if (!Array.isArray(value)) throw invalid();
  return value.map(group);
};

/** One page of the thread: `list`. */
export function readThread(response: unknown) {
  const value = unwrapResponse(response);
  if (
    !isRecord(value) ||
    !Array.isArray(value.comments) ||
    !(value.cursor === null || isFilled(value.cursor, 2000))
  )
    throw invalid();
  return { comments: value.comments.map(comment), cursor: value.cursor };
}

/** The comment `add` or `edit` stored. */
export const readComment = (response: unknown) => comment(unwrapResponse(response));

/** The ID `remove` deleted. */
export function readRemoved(response: unknown) {
  const value = unwrapResponse(response);
  if (!isRecord(value) || !isFilled(value.id, 64)) throw invalid();
  return { id: value.id };
}

function changed(value: unknown): SettingsView['changed'] {
  if (value === null) return null;
  if (!isRecord(value) || !(value.by === null || isFilled(value.by, 128)) || !isTime(value.at))
    throw invalid();
  return { by: value.by, at: value.at };
}

/** A settings page's group lists: `settings` and `saveGroups`. */
export function readSettings(response: unknown): SettingsView {
  const value = unwrapResponse(response);
  if (!isRecord(value) || (value.scope !== 'site' && value.scope !== 'space') || !isRev(value.rev))
    throw invalid();
  // Read loosely, a mark in another shape would show as a site with no groups, which is false.
  if (value.siteHidden !== undefined && value.siteHidden !== true) throw invalid();
  return {
    scope: value.scope,
    groups: groups(value.groups),
    rev: value.rev,
    siteGroups: groups(value.siteGroups),
    ...(value.siteHidden === true ? { siteHidden: true as const } : {}),
    changed: changed(value.changed),
    ...(value.unreadable === true ? { unreadable: true as const } : {}),
  };
}

/** Groups matching a search: `findGroups`. */
export function readGroups(response: unknown) {
  const value = unwrapResponse(response);
  if (!isRecord(value)) throw invalid();
  return { groups: groups(value.groups) };
}
