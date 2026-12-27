// What a commit's row dates it with, as Sublime Merge's list of commits does, in a locale and a
// time zone: the user's, unless they're given.
export interface RowDates {
  // The year, month and day a time is in, in the time zone, whatever the locale writes them as.
  day: Intl.DateTimeFormat;
  // Its time, as "10:57".
  time: Intl.DateTimeFormat;
  // Its weekday and time, as "Sat 20:30".
  weekday: Intl.DateTimeFormat;
  // Its day, as "28 Nov", and with the year, as "28 Nov 2025".
  date: Intl.DateTimeFormat;
  dateWithYear: Intl.DateTimeFormat;
}

export function rowDates(locale?: string, timeZone?: string): RowDates {
  const date = { day: "numeric", month: "short", timeZone } as const;

  return {
    day: new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "numeric",
      day: "numeric",
      timeZone,
    }),
    time: new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone }),
    weekday: new Intl.DateTimeFormat(locale, {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
      timeZone,
    }),
    date: new Intl.DateTimeFormat(locale, date),
    dateWithYear: new Intl.DateTimeFormat(locale, { ...date, year: "numeric" }),
  };
}

const dayLength = 24 * 60 * 60 * 1000;

// The day a time, in milliseconds since 1970, is in, counted in days since 1970, and its year.
function dayOf(time: number, { day }: RowDates) {
  const parts = new Map(day.formatToParts(time).map(({ type, value }) => [type, Number(value)]));
  const year = Number(parts.get("year"));

  return {
    days: Date.UTC(year, Number(parts.get("month")) - 1, parts.get("day")) / dayLength,
    year,
  };
}

// When a commit's row says it was written, as Sublime Merge dates a commit, by its time, in seconds
// since 1970, as of `now`, in milliseconds since 1970: its time where that's today, with its weekday
// where it's in the six days before, and else its day, with the year where that's another than
// this one.
export function writtenOn(time: number, now: number, dates: RowDates): string {
  const written = dayOf(time * 1000, dates);
  const today = dayOf(now, dates);
  const before = today.days - written.days;

  if (before >= 0 && before < 7) {
    return (before === 0 ? dates.time : dates.weekday).format(time * 1000);
  }

  return (written.year === today.year ? dates.date : dates.dateWithYear).format(time * 1000);
}
