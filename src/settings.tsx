// Who can see internal comments: Confluence administrators choose the site's groups in Confluence
// settings, and space administrators may choose their space's own groups in space settings
// (spec, Surfaces). The resolvers check the administrator on every call.
import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Heading,
  Inline,
  Label,
  LoadingButton,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  User,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { PublicResponseError } from './shared/response.mjs';
import { setConfluenceDates, when } from './dates';
import {
  endsAccess,
  groupsChanged,
  lasting,
  readGroups,
  readSettings,
  refusals,
  reloadable,
  type GroupView,
  type SettingsView,
} from './client';
import { limits } from './model';

const failure = (error: unknown) =>
  error instanceof PublicResponseError ? error.message : 'Connection failed. Try again.';
const names = (groups: GroupView[]) => groups.map((g) => g.name).join(', ');

/** Who saved the list last, and when. */
function Changed({ changed }: { changed: NonNullable<SettingsView['changed']> }) {
  const on = ` on ${when(changed.at)}.`;
  if (!changed.by) return <Text size="small">{`Last changed by a former user${on}`}</Text>;
  return (
    <Inline space="space.050" alignBlock="center" shouldWrap>
      <Text size="small">Last changed by</Text>
      <User accountId={changed.by} />
      <Text size="small">{on.trim()}</Text>
    </Inline>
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

function Settings() {
  const [loaded, setLoaded] = useState<SettingsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<GroupView[]>([]);
  const [query, setQuery] = useState('');
  // What the search field shows. Search can be pressed before the last key's render reaches the
  // page, whose button then still holds the render before it: Search reads this.
  const typed = useRef('');
  const [found, setFound] = useState<GroupView[] | null>(null);
  const [busy, setBusy] = useState<'search' | 'save' | 'confirm' | null>(null);
  // Counts the confirmations that have ended: each takes its button away, and Search is put on
  // the page anew to take the focus the button held.
  const [confirmed, setConfirmed] = useState(0);
  // What the last save answered, and what the last search could not do. A save that was asked
  // about (`endsAccess`) keeps the list and revision it sent: the question is about those only.
  const [notice, setNotice] = useState<{
    ok: boolean;
    text: string;
    about?: { groupIds: string[]; rev: number };
  } | null>(null);
  const [searchProblem, setSearchProblem] = useState<string | null>(null);
  const running = useRef(false);

  async function load() {
    setLoadError(null);
    setLoaded(null);
    setNotice(null);
    setSearchProblem(null);
    setConfirmed(0);
    try {
      const view = readSettings(await invoke<unknown>('settings', {}));
      setLoaded(view);
      setChosen(view.groups);
    } catch (error) {
      setLoadError(failure(error));
    }
  }
  useEffect(() => {
    void load();
  }, []);

  // One at a time: while a search or a save runs, the other's button is disabled. Answers whether
  // it ran, once nothing is busy any more.
  async function run(
    kind: 'search' | 'save' | 'confirm',
    action: () => Promise<void>,
    failed: (message: string) => void,
  ) {
    if (running.current) return false;
    running.current = true;
    setBusy(kind);
    try {
      await action();
    } catch (error) {
      failed(failure(error));
    } finally {
      running.current = false;
      setBusy(null);
    }
    return true;
  }
  const search = () =>
    run(
      'search',
      async () => {
        setSearchProblem(null);
        setFound(readGroups(await invoke<unknown>('findGroups', { query: typed.current })).groups);
      },
      // What an earlier search found is no answer to this one.
      (text) => {
        setFound(null);
        setSearchProblem(text);
      },
    );
  // `confirm` is the list and revision a question was about, from the button under it: sent
  // again as confirmed, whatever the page shows by then. The question stays, its button busy,
  // until that save is answered.
  const save = async (view: SettingsView, confirm?: { groupIds: string[]; rev: number }) => {
    const sent = confirm ?? { groupIds: chosen.map((g) => g.id), rev: view.rev };
    const ran = await run(
      confirm ? 'confirm' : 'save',
      async () => {
        if (!confirm) setNotice(null);
        const next = readSettings(
          await invoke<unknown>('saveGroups', { ...sent, ...(confirm ? { confirmed: true } : {}) }),
        );
        setLoaded(next);
        setChosen(next.groups);
        setNotice({ ok: true, text: 'Saved.' });
      },
      (text) => setNotice({ ok: false, text, ...(text === endsAccess ? { about: sent } : {}) }),
    );
    // After `busy` clears: the Search that takes the focus must be enabled in the render that
    // puts it on the page.
    if (ran && confirm) setConfirmed((n) => n + 1);
  };

  // Changing the choice makes an earlier "Saved." untrue, and answers an earlier problem: except
  // that someone else changed the list, which stays true, with its Reload, until the page reloads.
  const choose = (next: (all: GroupView[]) => GroupView[]) => {
    setChosen(next);
    setNotice((shown) => (shown?.text === groupsChanged ? shown : null));
    setSearchProblem(null);
  };

  if (loadError && refusals.includes(loadError))
    return (
      <SectionMessage appearance="information">
        <Text>{loadError}</Text>
      </SectionMessage>
    );
  if (loadError)
    return (
      <Stack space="space.100">
        <SectionMessage appearance="error">
          <Text>{loadError}</Text>
        </SectionMessage>
        {lasting.includes(loadError) ? null : (
          <Inline>
            <Button onClick={() => void load()}>Try again</Button>
          </Inline>
        )}
      </Stack>
    );
  if (!loaded) return <Spinner label="Loading settings" />;
  const space = loaded.scope === 'space';
  const ids = (groups: GroupView[]) => groups.map((g) => g.id).join(',');
  // An unreadable list is replaced by any save, even of no groups.
  const unsaved = !!loaded.unreadable || ids(chosen) !== ids(loaded.groups);
  const saving = busy === 'save' || busy === 'confirm';
  const offered = (found ?? []).filter((g) => !chosen.some((x) => x.id === g.id));
  // The last save was asked about, and the page still shows the list and revision it sent: a
  // choice changed while that save ran, or since, has had no question of its own.
  const about = notice?.about;
  const asked =
    about && about.rev === loaded.rev && about.groupIds.join(',') === ids(chosen) ? about : null;

  return (
    <Stack space="space.200">
      <Heading as="h2">Internal comments</Heading>
      <Text>
        {space
          ? 'Members of these groups can read and add internal comments on the pages, blog posts and live docs they can view in this space. Leave the list empty to use the groups set for the whole site.'
          : 'Members of these groups can read and add internal comments on the pages, blog posts and live docs they can view. Space administrators can choose other groups for their space.'}
      </Text>
      {loaded.unreadable ? (
        <SectionMessage appearance="warning">
          <Text>
            The stored group list couldn't be read, so nobody sees internal comments here. Choose
            the groups and save to replace it.
          </Text>
        </SectionMessage>
      ) : null}
      {/* Announced: each appears or changes with a button press, above the button pressed. */}
      <Box role="status">
        {space && !loaded.groups.length && !loaded.unreadable ? (
          <SectionMessage appearance="information">
            <Text>
              {loaded.siteGroups.length
                ? `This space uses the site's groups: ${names(loaded.siteGroups)}.`
                : loaded.siteHidden
                  ? "This space now uses the site's groups. Only their members and Confluence administrators see which they are. If you are neither, you can no longer read internal comments here or change these settings; a Confluence administrator can."
                  : 'No groups are set for the site, so nobody sees internal comments in this space yet. Until groups are chosen, only a Confluence administrator can change these settings.'}
            </Text>
          </SectionMessage>
        ) : null}
      </Box>
      <Text weight="bold">{space ? "This space's groups" : 'Groups'}</Text>
      {loaded.changed ? <Changed changed={loaded.changed} /> : null}
      {chosen.length ? null : <Text>No groups chosen.</Text>}
      {chosen.map((g) => (
        <Inline key={g.id} space="space.100" alignBlock="center">
          <Text>{g.gone ? `${g.name} (no longer exists)` : g.name}</Text>
          <Button
            appearance="subtle"
            isDisabled={saving}
            onClick={() => choose((all) => all.filter((x) => x.id !== g.id))}
          >
            {`Remove ${g.name}`}
          </Button>
        </Inline>
      ))}
      <Stack space="space.100">
        <Label labelFor="group-query">Find a group</Label>
        <Inline space="space.100" alignBlock="center">
          {/*
            No `value`: UI Kit would put the field back to its last rendered text after each key,
            until the next render crosses the bridge, and a key pressed meanwhile would lose letters.
            `defaultValue` is only the text the field starts with, again after a reload.
          */}
          <Textfield
            id="group-query"
            defaultValue={query}
            onChange={(e) => {
              typed.current = e.target.value;
              setQuery(e.target.value);
            }}
          />
          <LoadingButton
            key={confirmed}
            autoFocus={confirmed > 0}
            isLoading={busy === 'search'}
            isDisabled={saving}
            onClick={() => void search()}
          >
            Search
          </LoadingButton>
        </Inline>
        <Problem text={searchProblem} />
        {found && !found.length ? <Text>No groups match.</Text> : null}
        {found?.length && !offered.length ? (
          <Text>Every matching group is already chosen.</Text>
        ) : null}
        {found && found.length >= limits.groupSearch ? (
          <Text>
            {`Showing the first ${limits.groupSearch} matches. Type more of the name to narrow them.`}
          </Text>
        ) : null}
        {offered.map((g) => (
          <Inline key={g.id} space="space.100" alignBlock="center">
            <Text>{g.name}</Text>
            <Button
              appearance="subtle"
              isDisabled={saving}
              onClick={() => choose((all) => [...all, g])}
            >
              {`Add ${g.name}`}
            </Button>
          </Inline>
        ))}
      </Stack>
      <Box>
        <Box role="status">
          {notice?.ok ? (
            <SectionMessage appearance="success">
              <Text>{notice.text}</Text>
            </SectionMessage>
          ) : null}
        </Box>
        <Problem text={notice && !notice.ok && !about ? notice.text : null} />
        {/* A question, not a failure: nothing was saved, and the choice is still theirs to change. */}
        <Box role="alert">
          {asked ? (
            <SectionMessage appearance="warning">
              <Text>{endsAccess}</Text>
            </SectionMessage>
          ) : null}
        </Box>
        {asked ? (
          <Box paddingBlockStart="space.100">
            <LoadingButton
              isLoading={busy === 'confirm'}
              isDisabled={busy === 'search'}
              onClick={() => void save(loaded, asked)}
            >
              Save and end my access
            </LoadingButton>
          </Box>
        ) : null}
        {/* Reload discards the choice, so only where the stored list may differ from this one. */}
        {notice && reloadable.includes(notice.text) ? (
          <Box paddingBlockStart="space.100">
            <Button onClick={() => void load()}>Reload</Button>
          </Box>
        ) : null}
      </Box>
      <Inline space="space.100" alignBlock="center">
        <LoadingButton
          appearance="primary"
          isLoading={busy === 'save'}
          isDisabled={(!unsaved && busy !== 'save') || busy === 'search' || busy === 'confirm'}
          onClick={() => void save(loaded)}
        >
          Save
        </LoadingButton>
        {ids(chosen) !== ids(loaded.groups) ? (
          <Button
            appearance="subtle"
            isDisabled={saving}
            onClick={() => choose(() => loaded.groups)}
          >
            Undo changes
          </Button>
        ) : null}
        <Box role="status">{unsaved ? <Text size="small">Unsaved changes.</Text> : null}</Box>
      </Inline>
    </Stack>
  );
}

function App() {
  const context = useProductContext();
  useEffect(() => {
    if (context) setConfluenceDates(context.locale, context.timezone);
  }, [context]);
  if (!context) return <Spinner label="Loading settings" />;
  return <Settings />;
}
ForgeReconciler.render(<App />);
