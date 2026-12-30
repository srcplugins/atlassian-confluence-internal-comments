// Dates as Confluence shows them to the viewer: their language and time zone from the product
// context, or the browser's until it arrives. Each falls back alone: a language the browser can't
// read keeps the viewer's time zone, and a time zone it doesn't know keeps their language.

const style = { dateStyle: 'medium', timeStyle: 'short' } as const;
let dateFormat = new Intl.DateTimeFormat(undefined, style);

/** Confluence's locale (`en_GB`, `zh_Hans_CN`) as a language tag, if it is one. */
function languageOf(locale: unknown) {
  if (typeof locale !== 'string' || !locale) return undefined;
  try {
    return Intl.getCanonicalLocales(locale.replaceAll('_', '-'))[0];
  } catch {
    return undefined;
  }
}

/** The time zone, if the browser knows it. */
function zoneOf(timeZone: unknown) {
  if (typeof timeZone !== 'string' || !timeZone) return undefined;
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
}

export function setConfluenceDates(locale: unknown, timeZone: unknown) {
  dateFormat = new Intl.DateTimeFormat(languageOf(locale), {
    ...style,
    timeZone: zoneOf(timeZone),
  });
}

export const when = (at: string) => dateFormat.format(new Date(at));
