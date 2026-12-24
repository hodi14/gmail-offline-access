import type { DateSource } from "../shared/types.ts";

const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

export const MAX_SANE_DATE_MS = 8.64e15;

function validDate(date: Date): Date | null {
  const ms = date.getTime();
  if (!Number.isFinite(ms) || Math.abs(ms) > MAX_SANE_DATE_MS) return null;
  return date;
}

function parseCalendarDate(
  monthName: string,
  day: number,
  year: number,
  hour = 0,
  minute = 0,
  second = 0,
  meridiem?: string,
): Date | null {
  const month = MONTHS[monthName.toLowerCase()];
  if (month === undefined) return null;
  let h = hour;
  if (meridiem) {
    const upper = meridiem.toUpperCase();
    if (h < 1 || h > 12) return null;
    if (upper === "PM" && h !== 12) h += 12;
    if (upper === "AM" && h === 12) h = 0;
  }
  if (h < 0 || h > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return null;
  const date = new Date(year, month, day, h, minute, second, 0);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month ||
    date.getDate() !== day
  ) {
    return null;
  }
  return validDate(date);
}

function parseEnglishLongDate(text: string): Date | null {
  const stripped = text.replace(/^[A-Za-z]{3,9},\s*/, "").trim();
  const match =
    /^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})(?:,?\s+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i.exec(
      stripped,
    );
  if (!match) return null;
  return parseCalendarDate(
    match[1],
    Number(match[2]),
    Number(match[3]),
    match[4] ? Number(match[4]) : 0,
    match[5] ? Number(match[5]) : 0,
    match[6] ? Number(match[6]) : 0,
    match[7],
  );
}

interface LocaleDates {
  months: Array<{ name: string; month: number }>;
  /** Field order of an all-numeric date, e.g. ["day", "month", "year"]. */
  order: string[];
  am: string;
  pm: string;
}

const localeCache = new Map<string, LocaleDates | null>();

function localeDates(locale: string): LocaleDates | null {
  const cached = localeCache.get(locale);
  if (cached !== undefined) return cached;
  let result: LocaleDates | null = null;
  try {
    const format = (options: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat(locale, { ...options, calendar: "gregory", numberingSystem: "latn" });
    const months: LocaleDates["months"] = [];
    for (let month = 0; month < 12; month++) {
      const date = new Date(2026, month, 15);
      for (const style of ["long", "short"] as const) {
        // With a day the name can be inflected ("22 декабря"), alone it may not be.
        for (const options of [{ month: style }, { month: style, day: "numeric" }] as const) {
          const part = format(options).formatToParts(date).find((p) => p.type === "month");
          const name = part?.value.toLowerCase().replace(/\.$/, "") ?? "";
          if (name && !/^\d+$/.test(name)) months.push({ name, month });
        }
      }
    }
    const period = (hour: number) =>
      format({ hour: "numeric", hour12: true })
        .formatToParts(new Date(2026, 0, 1, hour))
        .find((p) => p.type === "dayPeriod")
        ?.value.toLowerCase() ?? "";
    result = {
      months,
      order: format({ year: "numeric", month: "numeric", day: "numeric" })
        .formatToParts(new Date(2026, 0, 1))
        .map((p) => p.type)
        .filter((type) => type !== "literal"),
      am: period(9),
      pm: period(15),
    };
  } catch {
    // Unknown language tag.
  }
  localeCache.set(locale, result);
  return result;
}

/** Digits of any script to ASCII; every Unicode decimal run starts at a zero. */
function asciiDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, (digit) => {
    let code = digit.codePointAt(0) as number;
    let value = 0;
    while (value < 9 && /\p{Nd}/u.test(String.fromCodePoint(code - 1))) {
      code -= 1;
      value += 1;
    }
    return String(value);
  });
}

/** Parse dates as Gmail writes them in its other display languages. */
function parseLocalizedDate(raw: string, now: number, locale: string): Date | null {
  const names = localeDates(locale);
  if (!names) return null;
  let text = asciiDigits(raw).toLowerCase();
  const today = new Date(now);

  let hour = 0;
  let minute = 0;
  const time = /(\d{1,2})[:.](\d{2})(?::\d{2})?(?![\d.])/g;
  // Of "22.12.2026 9.15" only the last pair can be a time.
  const timeMatch = [...text.matchAll(time)].filter((m) => !/[\d][./-]$/.test(text.slice(0, m.index))).pop();
  if (timeMatch) {
    hour = Number(timeMatch[1]);
    minute = Number(timeMatch[2]);
    if (hour > 23 || minute > 59) return null;
    const isPm = /\bp\.?\s?m\b/.test(text) || (names.pm !== "" && text.includes(names.pm));
    const isAm = /\ba\.?\s?m\b/.test(text) || (names.am !== "" && text.includes(names.am));
    if (isPm && !isAm && hour < 12) hour += 12;
    if (isAm && !isPm && hour === 12) hour = 0;
    text = `${text.slice(0, timeMatch.index)} ${text.slice(timeMatch.index + timeMatch[0].length)}`;
  }

  let year: number | undefined;
  let month: number | undefined;
  let day: number | undefined;
  const cjk = /(?:(\d{4})\s*[年년]\s*)?(\d{1,2})\s*[月월]\s*(\d{1,2})\s*[日일]/.exec(text);
  if (cjk) {
    year = cjk[1] ? Number(cjk[1]) : undefined;
    month = Number(cjk[2]) - 1;
    day = Number(cjk[3]);
  } else {
    // Weekdays come first and can look like months: Spanish "mar, 22 dic" is a
    // Tuesday in December. The last month name in the text is the real one.
    let named: { month: number; at: number } | undefined;
    for (const { name, month: index } of names.months) {
      const at = text.lastIndexOf(name);
      if (at < 0 || (named && at <= named.at)) continue;
      // Whole words only: "mar" must not match inside "mardi".
      if (/\p{L}/u.test(text[at - 1] ?? "") || /\p{L}/u.test(text[at + name.length] ?? "")) continue;
      named = { month: index, at };
    }
    const numbers: string[] = text.match(/\d+/g) ?? [];
    if (named) {
      month = named.month;
      year = numbers.filter((n) => n.length === 4).map(Number)[0];
      const days = numbers.filter((n) => n.length <= 2);
      if (days.length !== 1) return null;
      day = Number(days[0]);
    } else if (numbers.length === 3) {
      const order = numbers[0].length === 4 ? ["year", "month", "day"] : names.order;
      const field = (type: string) => Number(numbers[order.indexOf(type)]);
      year = field("year");
      if (year < 100) year += 2000;
      month = field("month") - 1;
      day = field("day");
    } else if (numbers.length === 0 && timeMatch && !/\p{L}{3,}/u.test(text)) {
      // Time only means today, or yesterday when that would be in the future.
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour, minute);
      if (date.getTime() > now + 10 * 60 * 1000) date.setDate(date.getDate() - 1);
      return date;
    }
  }
  if (month === undefined || day === undefined) return null;
  const build = (y: number): Date | null => {
    const date = new Date(y, month, day, hour, minute);
    return date.getFullYear() === y && date.getMonth() === month && date.getDate() === day ? date : null;
  };
  if (year !== undefined) return build(year);
  const guess = build(today.getFullYear());
  return guess && guess.getTime() > now + 24 * 60 * 60 * 1000 ? build(today.getFullYear() - 1) : guess;
}

/**
 * Parse a date string exposed by Gmail. Prefers absolute values; handles the
 * common Gmail visible-date forms ("3:45 PM", "Dec 22") relative to `now` in
 * the local timezone. Returns null when nothing can be parsed reliably.
 */
export function parseGmailDate(
  raw: string | null | undefined,
  now: number,
  source: DateSource,
  locale?: string,
): { iso: string; source: DateSource } | null {
  if (!raw) return null;
  const text = raw.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  if (!text || text.length > 200) return null;

  const longDate = parseEnglishLongDate(text);
  if (longDate) return { iso: longDate.toISOString(), source };

  // Relative Gmail forms must be handled before Date.parse, which otherwise
  // misinterprets strings such as "Dec 22" as a date in 2001.
  if (source === "visible" || source === "header" || source === "title") {
    const nowDate = new Date(now);

    const timeOnly = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(text);
    if (timeOnly) {
      let hour = Number(timeOnly[1]);
      const minute = Number(timeOnly[2]);
      const meridiem = timeOnly[3].toUpperCase();
      if (hour >= 1 && hour <= 12 && minute >= 0 && minute <= 59) {
        if (meridiem === "PM" && hour !== 12) hour += 12;
        if (meridiem === "AM" && hour === 12) hour = 0;
        const candidate = new Date(
          nowDate.getFullYear(),
          nowDate.getMonth(),
          nowDate.getDate(),
          hour,
          minute,
          0,
          0,
        );
        if (candidate.getTime() > now + 10 * 60 * 1000) {
          candidate.setDate(candidate.getDate() - 1);
        }
        return { iso: candidate.toISOString(), source };
      }
    }

    const monthDay = /^([A-Za-z]{3,9})\s+(\d{1,2})$/.exec(text);
    if (monthDay) {
      const month = MONTHS[monthDay[1].toLowerCase()];
      const day = Number(monthDay[2]);
      if (month !== undefined) {
        let year = nowDate.getFullYear();
        let candidate = new Date(year, month, day, 0, 0, 0, 0);
        if (candidate.getMonth() !== month || candidate.getDate() !== day) return null;
        if (candidate.getTime() > now + 24 * 60 * 60 * 1000) {
          year -= 1;
          candidate = new Date(year, month, day, 0, 0, 0, 0);
        }
        return { iso: candidate.toISOString(), source };
      }
    }

    // Before Date.parse, which assumes US order for numeric dates.
    if (locale) {
      const localized = parseLocalizedDate(text, now, locale);
      if (localized && localized.getTime() <= now + 366 * 24 * 60 * 60 * 1000) {
        return { iso: localized.toISOString(), source };
      }
    }

    // Numeric dates such as "12/22/2026, 3:45 PM" (locale-specific; best effort).
    const numeric = Date.parse(text.replace(/\bat\b/i, " "));
    if (Number.isFinite(numeric) && Math.abs(numeric) <= MAX_SANE_DATE_MS && numeric <= now + 366 * 24 * 60 * 60 * 1000) {
      return { iso: new Date(numeric).toISOString(), source };
    }
  }

  // Explicit absolute timestamps (ISO 8601 and similar) must include a year.
  if (/\d{4}/.test(text)) {
    const timestamp = Date.parse(text);
    if (
      Number.isFinite(timestamp) &&
      Math.abs(timestamp) <= MAX_SANE_DATE_MS &&
      timestamp <= now + 366 * 24 * 60 * 60 * 1000
    ) {
      return { iso: new Date(timestamp).toISOString(), source };
    }
  }

  return null;
}

export function latestOf(dates: Array<{ iso: string; source: DateSource }>): {
  iso: string;
  source: DateSource;
} | null {
  let best: { iso: string; source: DateSource; ms: number } | null = null;
  for (const candidate of dates) {
    const ms = Date.parse(candidate.iso);
    if (!Number.isFinite(ms)) continue;
    if (!best || ms > best.ms) best = { iso: candidate.iso, source: candidate.source, ms };
  }
  return best ? { iso: best.iso, source: best.source } : null;
}
