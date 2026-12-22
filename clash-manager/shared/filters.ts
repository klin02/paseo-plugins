export const US_ONLY_FILTER =
  "(?i)(?:^|[^a-z])usa?(?:[^a-z]|$)|美国|美國|🇺🇸|united.?states";

export const US_CMIN_FILTER =
  "(?i)(?:(?:^|[^a-z])usa?(?:[^a-z]|$)|美国|美國|🇺🇸|united.?states).*cmin";

/**
 * Shared eligibility predicate (R10-H5) for names that may be selected in structured UI pickers,
 * default form values, bulk selection, or live actions.
 */
export function isSelectableEntityName(name: string, masked?: boolean): boolean {
  return (
    Boolean(name) &&
    !masked &&
    !name.includes("••••") &&
    name === name.trim() &&
    !name.includes(",")
  );
}

const US_SAMPLE_NAMES = [
  "US-01",
  "USA-LAX",
  "🇺🇸 美国 01",
  "United States 01",
  "☀US-美国SJC-[CMIN2][三网优]-1x",
] as const;

const NON_US_SAMPLE_NAMES = [
  "JP-01",
  "日本 东京 01",
  "SG-01 新加坡",
  "AUS-CMIN",
  "Russia-01",
] as const;

const UNSUPPORTED_RE2_ESCAPES = new Set([
  "A",
  "z",
  "Q",
  "E",
  "a",
  "C",
  "p",
  "P",
  "u",
  "0",
  "1",
  "2",
  "3",
  "4",
  "5",
  "6",
  "7",
  "8",
  "9",
]);

function hasUnsupportedRe2Constructs(body: string): boolean {
  let inCharClass = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === "\\") {
      if (i + 1 >= body.length) return true;
      const next = body[i + 1];
      if (UNSUPPORTED_RE2_ESCAPES.has(next)) return true;
      if (next === "x") {
        // RE2 supports \x{...} braced hex code points as well as \xHH; only plain \xHH matches JS directly.
        if (body[i + 2] === "{") return true;
        if (!/^[0-9a-fA-F]{2}/.test(body.slice(i + 2, i + 4))) return true;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === "[" && body[i + 1] === ":") {
        // POSIX character class like [[:alpha:]] or [[:^digit:]]
        return true;
      }
      if (ch === "]") {
        inCharClass = false;
      }
      continue;
    }
    if (ch === "[") {
      inCharClass = true;
      continue;
    }
    if (ch === "(" && body[i + 1] === "?") {
      // Only allow plain non-capturing groups (?:...) to avoid RE2 inline flags (?i:...), (?P<...>), etc.
      if (body[i + 2] !== ":") return true;
    }
  }
  return false;
}

/**
 * Conservative conversion of common Go RE2 regex filters (as used by Mihomo) to a Unicode JS RegExp (`u` flag).
 * Uses `u` so `.` and quantifiers follow Unicode code-point (rune) semantics matching Go RE2,
 * and returns null whenever the pattern uses RE2-only constructs (`\A`, `\z`, `\Q...\E`, `\x{...}`,
 * `\p{...}`, octal escapes, POSIX classes `[[:...:]]`, scoped inline flags `(?i:...)`) or fails compilation.
 */
export function compileFilterRegex(pattern: string): RegExp | null {
  if (!pattern) return null;

  let flags = "u";
  let body = pattern;
  const leadingFlagMatch = /^\(\?([imsU-]+)\)/.exec(body);
  if (leadingFlagMatch) {
    const rawFlags = leadingFlagMatch[1];
    if (rawFlags.includes("-") || rawFlags.includes("U")) return null;
    if (rawFlags.includes("i")) flags += "i";
    if (rawFlags.includes("m")) flags += "m";
    if (rawFlags.includes("s")) flags += "s";
    body = body.slice(leadingFlagMatch[0].length);
  }

  if (hasUnsupportedRe2Constructs(body)) return null;

  try {
    return new RegExp(body, flags);
  } catch {
    return null;
  }
}

export function isUsOnlyGroupFilter(filter: string): boolean {
  if (!filter) return false;
  if (filter === US_ONLY_FILTER || filter === US_CMIN_FILTER) return true;
  const re = compileFilterRegex(filter);
  if (!re) return false;
  const matchesAnyUs = US_SAMPLE_NAMES.some((name) => re.test(name));
  const matchesAnyNonUs = NON_US_SAMPLE_NAMES.some((name) => re.test(name));
  return matchesAnyUs && !matchesAnyNonUs;
}

export type ProviderUsFilterStatus = "ok" | "excludes-us" | "unknown";

/**
 * Assesses whether a proxy-provider's inclusion (`filter`) and exclusion (`exclude-filter`)
 * settings together allow representative US node names to pass through.
 * - "ok": both filters are compatible with at least one representative US node name.
 * - "excludes-us": the combined filters reject all representative US node names.
 * - "unknown": either filter uses RE2-only or unparseable syntax; callers should warn conservatively.
 */
export function assessProviderFilterForUs(
  includeFilter: string,
  excludeFilter = "",
): ProviderUsFilterStatus {
  if (!includeFilter && !excludeFilter) return "ok";

  const incRe = includeFilter ? compileFilterRegex(includeFilter) : null;
  if (includeFilter && !incRe) return "unknown";

  const excRe = excludeFilter ? compileFilterRegex(excludeFilter) : null;
  if (excludeFilter && !excRe) return "unknown";

  const survives = (name: string) =>
    (incRe === null || incRe.test(name)) && (excRe === null || !excRe.test(name));

  return US_SAMPLE_NAMES.some(survives) ? "ok" : "excludes-us";
}
