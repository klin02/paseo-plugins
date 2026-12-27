// What's held of where focus was as an action runs, as the action settles: once no action is
// `busy`, and `find` finds what to move focus to from what's held, moves focus there with `land` if
// nothing has focus, as once what the action ran from is gone, and lets go of it, leaving
// undefined. Held until then.
export function settled<Held, Found>(
  held: Held | undefined,
  { busy, unfocused }: { busy: boolean; unfocused: boolean },
  { find, land }: { find: (held: Held) => Found | undefined; land: (found: Found) => void },
): Held | undefined {
  const found = held === undefined || busy ? undefined : find(held);

  if (found === undefined) {
    return held;
  }

  if (unfocused) {
    land(found);
  }

  return undefined;
}

// Whether focus, left nowhere as what it was on in the panel is `gone` from the page, falls back
// to what's open in the sidebar's tab that shows, as an arrow pressed where keys act on nothing
// moves it: while it's still nowhere, no action is `busy`, and it isn't `waiting` to move on, as
// the action, or the file keys in the view opened, moves it on itself.
export function fallsBack({
  gone,
  unfocused,
  busy,
  waiting,
}: Record<"gone" | "unfocused" | "busy" | "waiting", boolean>): boolean {
  return gone && unfocused && !busy && !waiting;
}
