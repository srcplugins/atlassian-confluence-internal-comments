// Dates as Confluence shows them to the viewer (src/dates.ts): the language and the time zone of
// the product context each apply alone, and each falls back alone to the browser's.
import './support/typescript-loader.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

const { setConfluenceDates, when } = await import('../src/dates.ts');

const at = '2026-12-12T10:00:00.000Z';
const style = { dateStyle: 'medium', timeStyle: 'short' };
const shown = (language, timeZone) =>
  new Intl.DateTimeFormat(language, { ...style, timeZone }).format(new Date(at));

test('a time zone other than UTC moves the time, and the date with it', () => {
  setConfluenceDates('en_GB', 'Asia/Tokyo');
  assert.equal(when(at), '12 Dec 2026, 19:00');
  setConfluenceDates('en_GB', 'Pacific/Kiritimati');
  assert.equal(when(at), '13 Dec 2026, 00:00');
  setConfluenceDates('en_US', 'America/Los_Angeles');
  assert.equal(when(at), shown('en-US', 'America/Los_Angeles'));
  assert.match(when(at), /Dec 12, 2026, 2:00/);
});

test('an unknown time zone keeps the language, and an unknown language keeps the time zone', () => {
  setConfluenceDates('en_GB', 'Asia/Tokyo');
  setConfluenceDates('de_DE', 'Mars/Phobos');
  assert.equal(when(at), shown('de-DE', undefined));
  setConfluenceDates('not a language', 'Asia/Tokyo');
  assert.equal(when(at), shown(undefined, 'Asia/Tokyo'));
  setConfluenceDates('', '');
  assert.equal(when(at), shown(undefined, undefined));
  setConfluenceDates(undefined, 42);
  assert.equal(when(at), shown(undefined, undefined));
});

test('every underscore of a Confluence locale becomes a hyphen', () => {
  setConfluenceDates('zh_Hans_CN', 'Asia/Tokyo');
  assert.equal(when(at), shown('zh-Hans-CN', 'Asia/Tokyo'));
  setConfluenceDates('sr_Latn_RS', 'UTC');
  assert.equal(when(at), shown('sr-Latn-RS', 'UTC'));
});
