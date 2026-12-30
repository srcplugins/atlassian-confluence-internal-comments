// The Internal comments popup on a page, blog post or live doc: the thread for members of the
// internal groups, with add, and edit and delete of one's own comments (spec, Surfaces).
import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Inline,
  Label,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  TextArea,
  User,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { PublicResponseError } from './shared/response.mjs';
import { setConfluenceDates, when } from './dates';
import {
  gone,
  lasting,
  notYours,
  readComment,
  readRemoved,
  readThread,
  refusals,
  storageUnavailable,
  type CommentView,
} from './client';
import { limits } from './model';

const maxText = limits.text;

const failure = (error: unknown) =>
  error instanceof PublicResponseError ? error.message : 'Connection failed. Try again.';
const counter = (text: string) => `${text.trim().length} / ${maxText}`;
const tooLong = (text: string) => text.trim().length > maxText;
// An add whose answer never came may still have stored the comment: never invite a blind retry.
const maybeAdded =
  "The answer didn't arrive, so your comment may or may not be saved. Select Add internal comment again: it won't be added twice.";
const furtherOn = 'The comment you had open is further on in the thread. Show more to reach it.';

/** How long after someone leaves the comment box the text just added is taken out of it. */
const leavingMs = 300;

type Load =
  | { state: 'loading' }
  | { state: 'refused'; message: string }
  | { state: 'failed'; message: string }
  | { state: 'ready' };

function Item({ c }: { c: CommentView }) {
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        {c.author ? <User accountId={c.author} /> : <Text>Former user</Text>}
        <Text size="small">
          {when(c.createdAt)}
          {c.editedAt ? ' (edited)' : ''}
        </Text>
      </Inline>
      {/* UI Kit's Text collapses line breaks (measured): each line is its own, and a blank line
          keeps its height. */}
      <Stack>
        {c.text.split(/\r\n?|\n/).map((line, i) => (
          <Text key={i}>{line.trim() ? line : '\u00a0'}</Text>
        ))}
      </Stack>
    </Stack>
  );
}

/** A problem, in a region a screen reader announces as soon as it fills. */
function Problem({ text }: { text: string | null }) {
  return (
    <Box role="alert">
      {text ? (
        <SectionMessage appearance="error">
          <Text>{text}</Text>
        </SectionMessage>
      ) : null}
    </Box>
  );
}

/**
 * Where an open comment is after a read of the thread from its start: among the comments read,
 * further on than they reach, or gone. The thread is oldest first, so a read that reached the end,
 * or a later comment, passed its place.
 */
function placeOf(open: Place, read: CommentView[], cursor: string | null) {
  if (read.some((c) => c.id === open.id)) return 'here';
  const last = read.at(-1);
  return !cursor || (last && open.createdAt < last.createdAt) ? 'gone' : 'further';
}
type Place = Pick<CommentView, 'id' | 'createdAt'>;

function Thread() {
  const [load, setLoad] = useState<Load>({ state: 'loading' });
  const [comments, setComments] = useState<CommentView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  // The comment box as rendered: its number (a new one replaces it, see `newBox`), its text, and
  // whether it takes the focus.
  const [draft, setDraft] = useState({ box: 0, text: '', focus: false });
  // The same as the page shows it. A press can come before the last key's render reaches the page,
  // whose buttons then still hold the render before it: Add reads this.
  const shown = useRef({ box: 0, text: '', focused: false });
  // The text an add sent, while the box still starts with it, and whether it was added.
  const sent = useRef<{ text: string; added: boolean } | null>(null);
  const [editing, setEditing] = useState<{ id: string; form: number; text: string } | null>(null);
  // The same for the edit form: which one is open, and the text it holds. Save reads this.
  const edit = useRef({ form: 0, text: '' });
  const [confirming, setConfirming] = useState<string | null>(null);
  // The comment an edit or a confirmation stays open on although a refresh did not read as far.
  const [away, setAway] = useState<Place | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // A problem, beside the comment it concerns (`on`) or by the form (null).
  const [notice, setNotice] = useState<{ on: string | null; text: string } | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  // The comment whose Edit takes the focus when it comes back in place of the pressed control.
  const [back, setBack] = useState<string | null>(null);
  // One write at a time: a second click while one runs does nothing.
  const writing = useRef(false);
  // The draft's key, kept until the add is answered, so sending it again stores it once; new text
  // is a new comment and gets a new key.
  const addKey = useRef<string | null>(null);
  // Only the latest load may set the thread.
  const latest = useRef(0);

  /** Reads the thread from its start; `open` is the comment an edit or a confirmation is open on. */
  async function read(open: Place | null) {
    // A write still running would answer into a thread read before it was stored.
    if (writing.current) return;
    const request = ++latest.current;
    setLoad({ state: 'loading' });
    setNotice(null);
    setInfo(null);
    setBack(null);
    try {
      const page = readThread(await invoke<unknown>('list', {}));
      if (request !== latest.current) return;
      setComments(page.comments);
      setCursor(page.cursor);
      // An edit or a confirmation left open closes when this read shows its comment is gone, and
      // stays, with what was typed, when the read stopped before its comment: Show more reaches it.
      const place = open ? placeOf(open, page.comments, page.cursor) : 'gone';
      if (place === 'gone') {
        setEditing(null);
        setConfirming(null);
      }
      setAway(open && place === 'further' ? { id: open.id, createdAt: open.createdAt } : null);
      setLoad({ state: 'ready' });
    } catch (error) {
      if (request !== latest.current) return;
      const message = failure(error);
      setLoad({ state: refusals.includes(message) ? 'refused' : 'failed', message });
    }
  }
  useEffect(() => {
    void read(null);
  }, []);
  const openId = editing?.id ?? confirming;
  const refresh = () =>
    read(comments.find((c) => c.id === openId) ?? (away?.id === openId ? away : null));
  const closeOpen = () => {
    setEditing(null);
    setConfirming(null);
  };

  async function write(
    key: string,
    action: () => Promise<void>,
    onFailure: (message: string) => void = (text) => setNotice({ on: null, text }),
  ) {
    if (writing.current) return;
    writing.current = true;
    setBusy(key);
    setNotice(null);
    setInfo(null);
    try {
      await action();
    } catch (error) {
      const message = failure(error);
      if (refusals.includes(message)) setLoad({ state: 'refused', message });
      // Storage that failed to answer may still have stored the comment.
      else if (
        key === 'add' &&
        (!(error instanceof PublicResponseError) || message === storageUnavailable)
      )
        setNotice({ on: null, text: maybeAdded });
      else onFailure(message);
    } finally {
      writing.current = false;
      setBusy(null);
    }
  }

  /** Replaces the comment box with one that starts with `text`: only a new box shows it. */
  const newBox = (text: string) => {
    shown.current = { ...shown.current, box: shown.current.box + 1, text };
    setDraft({ box: shown.current.box, text, focus: shown.current.focused });
  };
  /** Takes the text just added out of the comment box; what was typed after it stays. */
  const dropAdded = () => {
    if (!sent.current?.added) return;
    const { text } = sent.current;
    sent.current = null;
    const rest = shown.current.text.slice(text.length);
    newBox(rest.trim() ? rest : '');
  };
  const typed = (box: number, text: string) => {
    // A key from a box already replaced changes nothing.
    if (box !== shown.current.box) return;
    shown.current.text = text;
    addKey.current = null;
    // A box typed anew stays whole, though it may come to start like the text sent.
    if (sent.current && !text.startsWith(sent.current.text)) sent.current = null;
    setDraft((now) => ({ ...now, text }));
  };
  const leaveBox = () => {
    shown.current.focused = false;
    setDraft((now) => (now.focus ? { ...now, focus: false } : now));
    // Not at once: a shorter box moves the buttons under it, and the press that left the box would
    // miss the one it was on. Add does it by itself.
    setTimeout(() => {
      if (!shown.current.focused) dropAdded();
    }, leavingMs);
  };
  const add = () =>
    write('add', async () => {
      dropAdded();
      const { text } = shown.current;
      sent.current = { text, added: false };
      addKey.current ??= crypto.randomUUID();
      const added = readComment(await invoke<unknown>('add', { text, key: addKey.current }));
      addKey.current = null;
      // With older pages still unloaded, the new comment belongs after them: Show more reaches it.
      if (cursor)
        setInfo('Your comment was added at the end of the thread. Show more to reach it.');
      else setComments((all) => [...all.filter((c) => c.id !== added.id), added]);
      if (!sent.current) return;
      sent.current.added = true;
      // Someone typing on keeps the box until they leave it: a new one that starts with text would
      // put their caret before it.
      if (!shown.current.focused || !shown.current.text.slice(text.length).trim()) dropAdded();
    });
  /** Closes the edit form or the confirmation; the comment's Edit comes back with the focus. */
  const close = (id: string) => {
    setEditing(null);
    setConfirming(null);
    setBack(id);
  };
  const drop = (id: string) => {
    setComments((all) => all.filter((x) => x.id !== id));
    setEditing((open) => (open?.id === id ? null : open));
    setConfirming((open) => (open === id ? null : open));
  };
  /** A failed edit or delete: said beside the comment; an answer no retry can change closes it. */
  const failed = (c: CommentView, text: string) => {
    if (text === notYours) close(c.id);
    setNotice({ on: c.id, text });
  };
  const save = (c: CommentView) =>
    write(
      `edit-${c.id}`,
      async () => {
        const { text } = edit.current;
        const saved = readComment(await invoke<unknown>('edit', { id: c.id, rev: c.rev, text }));
        setComments((all) => all.map((x) => (x.id === saved.id ? saved : x)));
        close(c.id);
      },
      // Deleted in another window: nothing is left to edit, and the form says why it closed.
      (message) => {
        if (message !== gone) return failed(c, message);
        drop(c.id);
        setNotice({ on: null, text: message });
      },
    );
  const remove = (c: CommentView) =>
    write(
      `remove-${c.id}`,
      async () => {
        drop(readRemoved(await invoke<unknown>('remove', { id: c.id, rev: c.rev })).id);
      },
      // Deleted in another window: it's gone either way.
      (message) => (message === gone ? drop(c.id) : failed(c, message)),
    );
  // While a write runs, the other write buttons wait for it.
  const waiting = (key: string) => busy !== null && busy !== key;
  // Only a comment shown is being changed: one a refresh left further on hides nobody's buttons.
  const changing = comments.some((c) => c.id === openId);
  const unreached = away !== null && away.id === openId && !changing;
  const more = () =>
    write('more', async () => {
      if (!cursor) return;
      const page = readThread(await invoke<unknown>('list', { cursor }));
      const all = [
        ...comments,
        ...page.comments.filter((c) => !comments.some((x) => x.id === c.id)),
      ];
      setComments(all);
      setCursor(page.cursor);
      if (!away || !unreached) return;
      const place = placeOf(away, all, page.cursor);
      if (place !== 'further') setAway(null);
      if (place !== 'gone') return;
      closeOpen();
      setNotice({ on: null, text: gone });
    });

  if (load.state === 'loading') return <Spinner label="Loading internal comments" />;
  if (load.state === 'refused')
    return (
      <SectionMessage appearance="information">
        <Text>{load.message}</Text>
      </SectionMessage>
    );
  if (load.state === 'failed')
    return (
      <Stack space="space.100">
        <SectionMessage appearance="error">
          <Text>{load.message}</Text>
        </SectionMessage>
        {lasting.includes(load.message) ? null : (
          <Inline>
            <Button onClick={() => void refresh()}>Try again</Button>
          </Inline>
        )}
      </Stack>
    );

  return (
    <Stack space="space.200">
      <Text size="small">Only members of your internal groups can see these comments.</Text>
      {comments.length ? null : <Text>No internal comments yet.</Text>}
      {comments.map((c) => (
        <Box key={c.id} padding="space.100" backgroundColor="color.background.neutral.subtle">
          <Item c={c} />
          {editing?.id === c.id ? (
            <Stack space="space.100">
              <Label labelFor={`edit-${c.id}`}>Edit comment</Label>
              <TextArea
                id={`edit-${c.id}`}
                defaultValue={editing.text}
                isInvalid={tooLong(editing.text)}
                autoFocus
                onChange={(e) => {
                  // A key from a form already closed changes nothing.
                  if (editing.form !== edit.current.form) return;
                  const text = e.target.value;
                  edit.current.text = text;
                  setEditing((open) => open && { ...open, text });
                }}
              />
              <Text size="small">{counter(editing.text)}</Text>
              <Inline space="space.100">
                <LoadingButton
                  appearance="primary"
                  isLoading={busy === `edit-${c.id}`}
                  isDisabled={waiting(`edit-${c.id}`)}
                  onClick={() => void save(c)}
                >
                  Save
                </LoadingButton>
                <Button
                  appearance="subtle"
                  isDisabled={busy === `edit-${c.id}`}
                  onClick={() => (writing.current ? undefined : close(c.id))}
                >
                  Cancel
                </Button>
              </Inline>
            </Stack>
          ) : confirming === c.id ? (
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text>Delete this comment? This can&apos;t be undone.</Text>
              <LoadingButton
                appearance="danger"
                isLoading={busy === `remove-${c.id}`}
                isDisabled={waiting(`remove-${c.id}`)}
                onClick={() => void remove(c)}
              >
                Delete
              </LoadingButton>
              <Button
                appearance="subtle"
                autoFocus
                isDisabled={busy === `remove-${c.id}`}
                onClick={() => (writing.current ? undefined : close(c.id))}
              >
                Cancel
              </Button>
            </Inline>
          ) : c.mine && !changing ? (
            <Inline space="space.100">
              <Button
                appearance="subtle"
                autoFocus={back === c.id}
                onClick={() => {
                  setBack(null);
                  setConfirming(null);
                  edit.current = { form: edit.current.form + 1, text: c.text };
                  setEditing({ id: c.id, ...edit.current });
                }}
              >
                Edit
              </Button>
              <Button
                appearance="subtle"
                onClick={() => {
                  setBack(null);
                  setEditing(null);
                  setConfirming(c.id);
                }}
              >
                Delete
              </Button>
            </Inline>
          ) : null}
          <Problem text={notice?.on === c.id ? notice.text : null} />
        </Box>
      ))}
      {cursor ? (
        <Inline>
          <LoadingButton
            isLoading={busy === 'more'}
            isDisabled={waiting('more')}
            onClick={() => void more()}
          >
            Show more
          </LoadingButton>
        </Inline>
      ) : null}
      <Box>
        <Box role="status">
          {info || unreached ? (
            <SectionMessage appearance="information">
              <Text>{info ?? furtherOn}</Text>
            </SectionMessage>
          ) : null}
        </Box>
        <Problem text={notice && notice.on === null ? notice.text : null} />
      </Box>
      <Stack space="space.100">
        <Label labelFor="comment">Comment</Label>
        {/*
          No text box here has a `value`: UI Kit puts one that does back to its last rendered text
          after each key, until the next render crosses the bridge, so a key pressed meanwhile would
          lose letters. `defaultValue` is only the text a box starts with.
        */}
        <TextArea
          key={draft.box}
          id="comment"
          defaultValue={draft.text}
          isInvalid={tooLong(draft.text)}
          autoFocus={draft.focus}
          onFocus={() => {
            shown.current.focused = true;
          }}
          onBlur={leaveBox}
          onChange={(e) => typed(draft.box, e.target.value)}
        />
        <Text size="small">{counter(draft.text)}</Text>
        <Inline space="space.100">
          <LoadingButton
            appearance="primary"
            isLoading={busy === 'add'}
            isDisabled={waiting('add')}
            onClick={() => void add()}
          >
            Add internal comment
          </LoadingButton>
          <Button appearance="subtle" isDisabled={busy !== null} onClick={() => void refresh()}>
            Refresh
          </Button>
        </Inline>
      </Stack>
    </Stack>
  );
}

function App() {
  const context = useProductContext();
  useEffect(() => {
    if (context) setConfluenceDates(context.locale, context.timezone);
  }, [context]);
  if (!context) return <Spinner label="Loading internal comments" />;
  return <Thread />;
}
ForgeReconciler.render(<App />);
