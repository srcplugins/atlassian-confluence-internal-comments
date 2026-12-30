// The app's real resolvers over the site double and the store double, called the way Forge calls
// them: a trusted context naming the account, the module and the page, blog post or space, and
// the UI's payload.
import { memoryEntities } from './entities.mjs';
import { site as newSite } from './site.mjs';

const { registerResolvers } = await import(new URL('../../src/resolvers.ts', import.meta.url).href);

const development = { environmentType: 'DEVELOPMENT' };
const types = {
  byline: 'confluence:contentBylineItem',
  space: 'confluence:spaceSettings',
  site: 'confluence:globalSettings',
};
const byline = ['list', 'add', 'edit', 'remove'];

export function app({
  appContext = () => development,
  storage = memoryEntities(),
  site = newSite(),
  now = undefined,
} = {}) {
  class Resolver {
    definitions = {};
    define(name, fn) {
      this.definitions[name] = fn;
    }
    getDefinitions() {
      return this.definitions;
    }
  }
  const resolvers = registerResolvers({
    Resolver,
    appContext,
    now,
    api: site.api,
    route: site.route,
    // The doubles stand in for the SDK's classes and enums.
    kvs: /** @type {any} */ (storage.kvs),
    Sort: /** @type {any} */ (storage.Sort),
    Filter: /** @type {any} */ (storage.Filter),
    FilterConditions: /** @type {any} */ (storage.FilterConditions),
  });
  /**
   * The context Forge sends: the byline's names the content (a page unless `type` says), the
   * space settings page names the space, Confluence settings name neither.
   */
  const context = (accountId, module, { contentId = '100', type = 'page', spaceId = '42' }) => ({
    ...(accountId === undefined ? {} : { accountId }),
    extension: {
      type: types[module],
      ...(module === 'byline' ? { content: { id: contentId, type }, space: { id: spaceId } } : {}),
      ...(module === 'space' ? { space: { id: spaceId, key: 'TEST' } } : {}),
    },
  });
  /**
   * Calls one resolver as `accountId` and returns its envelope.
   * @param {string | undefined} accountId
   * @param {string} name
   * @param {{ contentId?: string, type?: string, spaceId?: string, payload?: unknown, module?: string }} [options]
   */
  const call = (accountId, name, { payload, module, ...where } = {}) =>
    site.as(accountId, () =>
      resolvers[name]({
        context: context(accountId, module ?? (byline.includes(name) ? 'byline' : 'site'), where),
        payload,
      }),
    );
  /**
   * The value of a successful call; fails the test with the error text otherwise.
   * @param {Parameters<typeof call>} args
   * @returns {Promise<any>}
   */
  const ok = async (...args) => {
    const r = await call(...args);
    if (!r.ok) throw Error(`${args[1]} refused: ${r.error}`);
    return r.value;
  };
  /**
   * The error text of a call that must fail; fails the test if it succeeded.
   * @param {Parameters<typeof call>} args
   */
  const error = async (...args) => {
    const r = await call(...args);
    if (r.ok) throw Error(`${args[1]} succeeded: ${JSON.stringify(r.value)}`);
    return r.error;
  };
  return { resolvers, call, ok, error, site, storage };
}
