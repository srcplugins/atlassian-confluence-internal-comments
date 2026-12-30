import { resolveSafely } from './shared/resolver.mjs';
import { createConfluence, createStore, type ConfluenceDeps, type StoreDeps } from './integration';
import { requireLicense, type AppLicense } from './license';
import { admin, createService, reader, UserError, type Service } from './service';

// Forge passes { context, payload }; anything else fails the context check.
type ResolverRequest = { context?: unknown; payload?: unknown } | null | undefined;

// Each module's resolvers: the byline's comment calls, and the settings pages' group calls.
const byline = ['list', 'add', 'edit', 'remove'] as const;
const settings = ['settings', 'findGroups', 'saveGroups'] as const;
type Name = (typeof byline)[number] | (typeof settings)[number];
const modules: Record<string, ReadonlySet<string>> = {
  'confluence:contentBylineItem': new Set<string>(byline),
  'confluence:spaceSettings': new Set<string>(settings),
  'confluence:globalSettings': new Set<string>(settings),
};

const moduleOf = (context: unknown) => {
  const extension =
    context && typeof context === 'object' && 'extension' in context
      ? (context as { extension?: { type?: unknown } }).extension
      : undefined;
  return typeof extension?.type === 'string' ? extension.type : '';
};

export function registerResolvers({
  Resolver,
  appContext,
  now = Date.now,
  ...deps
}: ConfluenceDeps &
  StoreDeps & {
    Resolver: typeof import('@forge/resolver').default;
    /** This invocation's environment and license, from the Forge runtime. */
    appContext(): AppLicense;
    /** The clock, in milliseconds; tests inject one. */
    now?: () => number;
  }) {
  const service = createService({
    confluence: createConfluence(deps),
    store: createStore({ ...deps, now }),
    now,
  });
  const resolver = new Resolver();
  const define = (name: Name, run: (s: Service, context: unknown, payload: unknown) => unknown) =>
    resolver.define(name, (request: ResolverRequest) =>
      resolveSafely(
        () => {
          if (!modules[moduleOf(request?.context)]?.has(name))
            throw new UserError('This action isn’t available here.');
          requireLicense(appContext());
          return run(service, request?.context, request?.payload);
        },
        (error) => error instanceof UserError,
      ),
    );
  const inSpace = (context: unknown) => moduleOf(context) === 'confluence:spaceSettings';
  define('list', (s, c, p) => s.list(reader(c), p));
  define('add', (s, c, p) => s.add(reader(c), p));
  define('edit', (s, c, p) => s.edit(reader(c), p));
  define('remove', (s, c, p) => s.remove(reader(c), p));
  define('settings', (s, c) => s.settings(admin(c, inSpace(c))));
  define('findGroups', (s, c, p) => s.findGroups(admin(c, inSpace(c)), p));
  define('saveGroups', (s, c, p) => s.saveGroups(admin(c, inSpace(c)), p));
  return resolver.getDefinitions();
}
