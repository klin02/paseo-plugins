import { createContext } from "react";

import type { Hint, Needed } from "./key-hints";

// Which of what some keys act on the panel has.
type Having = Readonly<Partial<Record<Needed, boolean>>>;

// The hints the panel shows: those of the place focus is in, by what showed them, but for those of
// keys that act on what it hasn't, and what hears them change.
export interface KeyHints {
  // Shows the hints of the owner with the id, in place of any others.
  show: (owner: string, shown: readonly Hint[]) => void;
  // Shows none, if the hints shown are those of the owner with the id.
  hide: (owner: string) => void;
  // Tells whether the panel has some of what some keys act on now: none of it until it's told.
  having: (now: Having) => void;
  // The hints shown, the same list until they change.
  state: () => readonly Hint[];
  // Calls the listener each time the hints change, until the returned function is called.
  subscribe: (listener: () => void) => () => void;
}

const none: readonly Hint[] = [];

// The hints of keys that do something while the panel has that.
function holding(hints: readonly Hint[], having: Having): readonly Hint[] {
  return hints.filter(({ needs }) => needs === undefined || having[needs] === true);
}

function written(shown: readonly Hint[]): string {
  return JSON.stringify(shown.map(({ keys, does, needs }) => [keys, does, needs]));
}

export function keyHints(): KeyHints {
  let shownBy: string | undefined;
  let hints = none;
  let has: Having = {};
  // Those of the hints that hold.
  let shown = none;
  const listeners = new Set<() => void>();

  function change(next: readonly Hint[]): void {
    shown = next;

    for (const listener of listeners) {
      listener();
    }
  }

  return {
    show: (owner, next) => {
      if (shownBy !== owner || written(hints) !== written(next)) {
        shownBy = owner;
        hints = next;
        change(holding(next, has));
      }
    },
    hide: (owner) => {
      if (shownBy === owner) {
        shownBy = undefined;
        hints = none;
        change(none);
      }
    },
    having: (now) => {
      has = { ...has, ...now };

      const held = holding(hints, has);

      if (written(held) !== written(shown)) {
        change(held);
      }
    },
    state: () => shown,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

// The panel's, which the places focus is in show their hints with.
export const KeyHintsContext = createContext(keyHints());
