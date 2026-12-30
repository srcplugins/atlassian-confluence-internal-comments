// What the app stores, and the readers that accept only well-formed stored values (spec, Data).
import { isRecord } from './shared/response.mjs';

/** One internal comment on a page, blog post or live doc. */
export interface Comment {
  id: string;
  contentId: string;
  /** The author's account ID, or `former` once Atlassian reported the account closed. */
  author: string;
  createdAt: string;
  /** Set once the author edits the comment. */
  editedAt?: string;
  text: string;
  rev: number;
}

/** A Confluence group as the app keeps it: its ID decides, its name is for display. */
export interface Group {
  id: string;
  name: string;
}

/** A scope's group list. */
export interface Access {
  groups: Group[];
  rev: number;
  /** Who saved it last: an account ID, or `former` once Atlassian reported the account closed. */
  changedBy: string;
  changedAt: string;
}

/** An account the app stores, for the weekly personal data report. */
export interface Account {
  accountId: string;
  since: string;
}

export const limits = {
  text: 2000,
  /** Groups per list, the site's or a space's. */
  groups: 20,
  /** Comments per page of the thread. */
  listPage: 50,
  groupQuery: 100,
  /** Groups one search answers. */
  groupSearch: 20,
} as const;

/** The author of a comment whose account was closed. */
export const former = 'former';

// Confluence IDs are 64-bit, kept as decimal strings (REST v2 returns them so).
export const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
export const isAccountId = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== 'unknown' &&
  value !== former &&
  /^[\w:-]{1,128}$/.test(value);
/** Group IDs (UUIDs on Confluence Cloud, measured) and comment IDs; anything else is refused. */
export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const isTime = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 30 && !Number.isNaN(Date.parse(value));

// Characters a reader can't see, or that can carry text nobody sees: controls other than line
// breaks and tabs, every format character (direction marks, embeddings, overrides and isolates,
// zero-width spaces, soft hyphens, invisible operators, tag characters, the Mongolian vowel
// separator) except the zero-width joiner and non-joiner that emoji and scripts need; private-use
// code points and half of a surrogate pair (text that isn't well formed); and the characters
// below, which render as nothing. Unassigned code points pass: which ones those are depends on
// the runtime's Unicode version, and next year's emoji is one of them. Variation selectors pass
// too: Mongolian and Japanese names are written with them.
const unseen = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u;
// Blank fillers, the braille blank, the object replacement character and the Khmer inherent vowels.
const blanks = new Set([0x034f, 0x115f, 0x1160, 0x3164, 0xffa0, 0x2800, 0xfffc, 0x17b4, 0x17b5]);
// Code points Unicode will never assign: the last two of every plane, and U+FDD0 to U+FDEF.
const noncharacter = (c: number) => (c & 0xfffe) === 0xfffe || (c >= 0xfdd0 && c <= 0xfdef);
const hidden = (ch: string) => {
  const c = ch.codePointAt(0) ?? 0;
  if (c === 0x09 || c === 0x0a || c === 0x0d || c === 0x200c || c === 0x200d) return false;
  return unseen.test(ch) || blanks.has(c) || noncharacter(c);
};
// Tag characters are format characters that spell text nobody sees. The only use Unicode
// recommends is the three subdivision flags (England, Scotland, Wales): a black flag, the tags
// gbeng, gbsct or gbwls, and the cancel tag. Those are taken out before the check; any other tag
// is refused.
const subdivisionFlag =
  /\u{1F3F4}(?:\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073}))\u{E007F}/gu;
export const hasHidden = (value: string) =>
  [...value.replace(subdivisionFlag, '\u{1F3F4}')].some(hidden);
/**
 * Whether there is anything to read: a letter, digit, punctuation mark or symbol (or a code point
 * this runtime doesn't know yet), not only spaces, joiners and combining marks.
 */
export const hasVisible = (value: string) => /[^\p{M}\p{Z}\p{Cc}\p{Cf}\p{Co}\p{Cs}]/u.test(value);

/** A stored comment, or undefined when the stored value isn't one. */
export function readComment(value: unknown): Comment | undefined {
  if (
    !isRecord(value) ||
    !isUuid(value.id) ||
    !isId(value.contentId) ||
    !(isAccountId(value.author) || value.author === former) ||
    !isTime(value.createdAt) ||
    !(value.editedAt === undefined || isTime(value.editedAt)) ||
    typeof value.text !== 'string' ||
    !value.text.trim() ||
    value.text.length > limits.text ||
    !Number.isInteger(value.rev)
  )
    return undefined;
  return {
    id: value.id,
    contentId: value.contentId,
    author: value.author,
    createdAt: value.createdAt,
    ...(value.editedAt === undefined ? {} : { editedAt: value.editedAt }),
    text: value.text,
    rev: value.rev as number,
  };
}

const isGroup = (value: unknown): value is Group =>
  isRecord(value) &&
  isUuid(value.id) &&
  typeof value.name === 'string' &&
  value.name.length > 0 &&
  value.name.length <= 255;

/**
 * A stored group list, or undefined when the stored value isn't one. A list that can't be read
 * lets nobody in: the caller treats it as a failure, never as "no list".
 */
export function readAccess(value: unknown): Access | undefined {
  if (
    !isRecord(value) ||
    !Array.isArray(value.groups) ||
    value.groups.length > limits.groups ||
    !value.groups.every(isGroup) ||
    !Number.isInteger(value.rev) ||
    !(isAccountId(value.changedBy) || value.changedBy === former) ||
    !isTime(value.changedAt)
  )
    return undefined;
  return {
    groups: value.groups.map((g: Group) => ({ id: g.id, name: g.name })),
    rev: value.rev as number,
    changedBy: value.changedBy,
    changedAt: value.changedAt,
  };
}

/**
 * Whether `list` is the save of exactly these groups, by this account, over revision `rev`: how a
 * save whose answer was lost is told from someone else's change.
 */
export const isSaveOf = (
  list: Access | null | undefined,
  rev: number,
  by: string,
  groupIds: readonly string[],
) =>
  !!list &&
  list.rev === rev + 1 &&
  list.changedBy === by &&
  list.groups.length === groupIds.length &&
  list.groups.every((g, i) => g.id === groupIds[i]);
