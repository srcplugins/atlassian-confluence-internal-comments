// Inputs for the shared needs-consent contract (tests/consent.test.mjs): what reaches each request
// the plugin makes as the user. Give every new resolver and exported function its inputs here, or
// an exemption with the reason.
const group = '00000000-0000-4000-8000-000000000001';
const comment = '00000000-0000-4000-8000-0000000000c1';
const byline = {
  accountId: 'consent-user',
  extension: { type: 'confluence:contentBylineItem', content: { id: '100', type: 'page' } },
};
const page = { status: 200, body: { id: '100', spaceId: '42', status: 'current' } };
const member = { status: 200, body: { results: [{ id: group }], _links: {} } };
const siteList = [
  { key: 'site', entityName: 'access', value: { groups: [{ id: group, name: 'g' }], rev: 1 } },
];
const stored = {
  key: comment,
  entityName: 'comment',
  value: {
    id: comment,
    contentId: '100',
    author: 'consent-user',
    createdAt: '2026-12-12T10:00:00.000Z',
    text: 'x',
    rev: 1,
  },
};
const admin = {
  status: 200,
  body: { operations: [{ operation: 'administer', targetType: 'application' }] },
};
const site = { accountId: 'consent-user', extension: { type: 'confluence:globalSettings' } };
const space = {
  accountId: 'consent-user',
  extension: { type: 'confluence:spaceSettings', space: { id: '42', key: 'TEST' } },
};

export const resolvers = {
  list: { context: byline, answers: [page, member], storage: siteList },
  add: { context: byline, payload: { text: 'x' }, answers: [page, member], storage: siteList },
  edit: {
    context: byline,
    payload: { id: comment, rev: 1, text: 'y' },
    answers: [page, member],
    storage: [...siteList, stored],
  },
  remove: {
    context: byline,
    payload: { id: comment, rev: 1 },
    answers: [page, member],
    storage: [...siteList, stored],
  },
  settings: [{ context: site }, { context: space }],
  findGroups: { context: site, payload: { query: 'g' }, answers: [admin] },
  saveGroups: {
    context: site,
    payload: { groupIds: [group], rev: 0 },
    answers: [admin, { status: 200, body: { id: group, name: 'g' } }],
  },
};
export const exempt = {
  privacyReport: 'Makes no asUser request: it reports accounts as the app.',
};
