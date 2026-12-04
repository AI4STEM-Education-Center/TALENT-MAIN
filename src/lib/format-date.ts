/**
 * Timestamp formatting in the *viewer's* time zone, with the zone's short name
 * (EST, PDT, GMT+8, …) on every value that shows a clock time.
 *
 * Server renders cannot know the browser's zone, so anything rendered during
 * SSR must go through `<LocalTime>` or `useLocalTimeFormat()` (see
 * `src/components/ui/local-time.tsx`): they render a UTC-labelled value on the
 * server and for the hydration pass, then switch to the browser's zone. The
 * plain functions below are for code that only ever runs in the browser after
 * mount (fetched data, chart tooltips) or that explicitly passes `timeZone`.
 *
 * `DISPLAY_TIME_ZONE` is *not* a display default any more: it is the
 * institution's zone, used where the app needs one shared calendar day
 * regardless of who is looking (the syllabus "today", the backup scheduler).
 */
export const DISPLAY_LOCALE = "en-US";
export const DISPLAY_TIME_ZONE = "America/New_York";

export type TimestampValue = string | number | Date;

/** Built-in presets. Any preset with a clock time gets a zone label. */
export const TIME_PRESETS = {
  /** 3/14/2026 */
  date: { year: "numeric", month: "numeric", day: "numeric" },
  /** Mar 14, 2026 */
  dateMedium: { year: "numeric", month: "short", day: "numeric" },
  /** March 14, 2026 */
  dateLong: { year: "numeric", month: "long", day: "numeric" },
  /** Mar 14 */
  monthDay: { month: "short", day: "numeric" },
  /** 3/14/2026, 9:05 AM EDT */
  dateTime: {
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  },
  /** Mar 14, 2026, 9:05 AM EDT */
  dateTimeMedium: {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  },
  /** Mar 14, 9:05 AM EDT */
  monthDayTime: {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  },
  /** 9:05 AM EDT */
  time: { hour: "numeric", minute: "2-digit" },
  /** 9:05:12 AM EDT */
  timeSeconds: { hour: "numeric", minute: "2-digit", second: "2-digit" },
} satisfies Record<string, Intl.DateTimeFormatOptions>;

export type TimePreset = keyof typeof TIME_PRESETS;
export type TimeFormat = TimePreset | Intl.DateTimeFormatOptions;

function hasClockTime(options: Intl.DateTimeFormatOptions): boolean {
  return (
    options.hour !== undefined ||
    options.minute !== undefined ||
    options.second !== undefined ||
    options.timeStyle !== undefined
  );
}

function resolveOptions(
  format: TimeFormat,
  timeZone: string | undefined,
): Intl.DateTimeFormatOptions {
  const base: Intl.DateTimeFormatOptions =
    typeof format === "string" ? TIME_PRESETS[format] : format;
  const options: Intl.DateTimeFormatOptions = { ...base, timeZone };
  // timeStyle/dateStyle cannot be combined with timeZoneName.
  if (
    hasClockTime(base) &&
    base.timeZoneName === undefined &&
    base.timeStyle === undefined &&
    base.dateStyle === undefined
  ) {
    options.timeZoneName = "short";
  }
  return options;
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

/** Short zone name for `date` in `timeZone` (default: the runtime's zone). */
function zoneLabel(date: Date, timeZone: string | undefined): string {
  const key = timeZone ?? "";
  let formatter = zoneFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(DISPLAY_LOCALE, {
      timeZone,
      timeZoneName: "short",
    });
    zoneFormatters.set(key, formatter);
  }
  return (
    formatter.formatToParts(date).find((p) => p.type === "timeZoneName")
      ?.value ?? ""
  );
}

/**
 * Formats `value` in `timeZone` (default: the runtime's own zone, i.e. the
 * browser's). Returns "" for an unparseable value.
 */
export function formatTimestamp(
  value: TimestampValue,
  format: TimeFormat = "dateTime",
  timeZone?: string,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const options = resolveOptions(format, timeZone);
  const text = date.toLocaleString(DISPLAY_LOCALE, options);
  // `timeStyle` rejects `timeZoneName`; "short"/"medium" carry no zone, so
  // append it ("long"/"full" already include one).
  if (
    (options.timeStyle === "short" || options.timeStyle === "medium") &&
    options.timeZoneName === undefined
  ) {
    return `${text} ${zoneLabel(date, timeZone)}`;
  }
  return text;
}

/** The runtime's short zone name, e.g. "EST" or "GMT+8". */
export function localTimeZoneLabel(at: TimestampValue = Date.now()): string {
  const date = at instanceof Date ? at : new Date(at);
  return zoneLabel(date, undefined);
}
