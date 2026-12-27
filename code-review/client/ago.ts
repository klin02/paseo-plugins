const minute = 60 * 1000;
const hour = 60 * minute;
const day = 24 * hour;
const year = 365.25 * day;
const month = year / 12;

// The units an age is told in, the longest first, each with what follows its number.
const units = [
  [year, "y"],
  [month, "mo"],
  [day, "d"],
  [hour, "h"],
  [minute, "m"],
] as const;

// How long ago something was, `elapsed` milliseconds ago: under a minute as just now, and else in
// the whole number of the longest unit it's at least one of: minutes, hours, days, months or years.
export function agoLabel(elapsed: number): string {
  const unit = units.find(([length]) => elapsed >= length);

  return unit === undefined ? "Just now" : `${String(Math.floor(elapsed / unit[0]))}${unit[1]} ago`;
}
