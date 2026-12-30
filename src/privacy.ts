// Atlassian's personal data reporting: the app stores the account IDs of comment authors and of
// whoever last changed each group list, so each week it reports those IDs, erases the ones
// Atlassian says are closed, and removes the ones no comment or list names any more. Each part fails
// alone: a refused request or one account's erasure doesn't stop the rest, and whatever didn't
// finish is reported and erased again next week. Forge doesn't retry a failed scheduled run, so
// the run fails at the end, with counts only, to show in the app's invocation errors.
//
// The store hands out the accounts one report request at a time (90, the most the reporting API
// takes), and the requests go one after another. A request Atlassian throttles (HTTP 429) is sent
// once more after the wait its Retry-After names, if the run has the time; otherwise the report
// stops there, what it reported so far is still erased and tidied, and the rest waits for next week.
import type { PrivacyDeps, Store } from './integration';
import type { Account } from './model';
import { isRecord } from './shared/response.mjs';

// The function may run fifteen minutes (manifest.yml). The report starts no request, and takes no
// wait that ends, after the run's first ten; the erasures start none after thirteen, and the
// checks of unused accounts none after fourteen, so the run ends inside its fifteen however slow
// each step is. What didn't fit is counted and waits for next week.
const reportBudgetMs = 600_000;
const eraseBudgetMs = 780_000;
const forgetBudgetMs = 840_000;

/**
 * What a failed report request asks for: undefined when it wasn't throttled, null when it was
 * and names no wait, else the wait. `reportPersonalData` rejects with the response itself.
 */
function waitAsked(error: unknown) {
  if (!isRecord(error) || error.status !== 429) return undefined;
  const headers = error.headers as { get?: (name: string) => unknown } | undefined;
  const value = typeof headers?.get === 'function' ? headers.get('Retry-After') : null;
  // Whole seconds only, as Atlassian sends them.
  return typeof value === 'string' && /^[1-9]\d{0,5}$/.test(value.trim())
    ? Number(value) * 1000
    : null;
}

export function createPrivacyReport({
  store,
  privacy,
  now = Date.now,
  sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: { store: Store; now?: () => number; sleep?: (ms: number) => Promise<void> } & PrivacyDeps) {
  return async () => {
    const started = now();
    /** One request; a throttled one is sent once more after the wait it names, if that fits. */
    async function report(accounts: Account[]) {
      const body = accounts.map(({ accountId, since }) => ({ accountId, updatedAt: since }));
      for (let again = false; ; again = true) {
        try {
          return (await privacy.reportPersonalData(body)) ?? [];
        } catch (error) {
          const wait = waitAsked(error);
          if (wait === undefined) return 'refused';
          if (again || wait === null || now() - started + wait > reportBudgetMs) return 'limited';
          await sleep(wait);
        }
      }
    }
    const closed: string[] = [];
    const stillOpen: Account[] = [];
    let requests = 0;
    let refused = 0;
    let unread = false;
    let limited = false;
    let outOfTime = false;
    const late = (budget: number) => now() - started >= budget;
    let cursor: string | undefined;
    do {
      if (late(reportBudgetMs)) {
        outOfTime = true;
        break;
      }
      let page;
      try {
        page = await store.accounts(cursor);
      } catch {
        unread = true;
        break;
      }
      const { accounts } = page;
      if (accounts.length) {
        const reported = new Set(accounts.map((a) => a.accountId));
        requests++;
        const updates = await report(accounts);
        if (updates === 'limited') {
          limited = true;
          break;
        }
        if (updates === 'refused') refused++;
        else {
          // `updated` asks for a fresh copy of personal data the app doesn't keep: only the ID.
          const closedHere = new Set<string>();
          for (const update of updates)
            if (update.status === 'closed' && reported.has(update.accountId))
              closedHere.add(update.accountId);
          closed.push(...closedHere);
          stillOpen.push(...accounts.filter((a) => !closedHere.has(a.accountId)));
        }
      }
      cursor = page.cursor;
    } while (cursor);
    // Erased after the report, so removing accounts doesn't disturb its cursor.
    let unerased = 0;
    for (const [i, accountId] of closed.entries()) {
      if (late(eraseBudgetMs)) {
        unerased += closed.length - i;
        break;
      }
      try {
        if (!(await store.erase(accountId))) unerased++;
      } catch {
        unerased++;
      }
    }
    // Accounts no comment names any more aren't kept (or reported) after this week.
    let unforgotten = 0;
    for (const [i, account] of stillOpen.entries()) {
      if (late(forgetBudgetMs)) {
        unforgotten += stillOpen.length - i;
        break;
      }
      try {
        await store.forget(account);
      } catch {
        unforgotten++;
      }
    }
    const problems = [
      unread && 'the stored accounts could not all be read',
      limited && "Atlassian limited the report's rate, so it stopped early",
      outOfTime && 'the run ran out of time, so the report stopped early',
      refused && `${refused} of ${requests} report requests failed`,
      unerased && `${unerased} of ${closed.length} closed accounts not yet erased`,
      unforgotten && `${unforgotten} unused accounts not checked`,
    ].filter(Boolean);
    if (problems.length)
      throw new Error(`Personal data report: ${problems.join('; ')}. Next week's run continues.`);
  };
}
