// Stryker disable all: this module imports react-native, which Vitest can't load.
import { useEffect, useMemo, useRef } from "react";
import { Platform } from "react-native";

// This plugin typechecks without the DOM library. Declare only what this module uses.
interface PageElement {
  readonly isConnected: boolean;
  focus: () => void;
}

declare const document: {
  querySelector: (selectors: string) => PageElement | null;
  readonly body: PageElement;
  readonly activeElement: PageElement | null;
};

declare const CSS: { escape: (identifier: string) => string };

// The element with focus, which the returned function moves focus back to, while it's still on the
// page, or else to the element with the id `fallback`.
export function focusReturner(fallback: string): () => void {
  const focused = Platform.OS === "web" ? document.activeElement : null;

  return () => {
    const back =
      focused !== null && focused !== document.body && focused.isConnected
        ? focused
        : document.querySelector(`#${CSS.escape(fallback)}`);

    back?.focus();
  };
}

// Where focus goes back to once what took it from the panel closes.
export interface FocusReturn {
  // Has it go back to what has it now.
  keep: () => void;
  // Has it go nowhere, as it moves on elsewhere.
  leave: () => void;
}

// Moves focus back where it was, as last kept, once what's `open` over the panel with the id closes,
// or else to the panel.
export function useFocusReturn(open: boolean, panel: string): FocusReturn {
  const returnFocus = useRef<() => void>(undefined);

  useEffect(() => {
    if (!open) {
      return () => {};
    }

    return () => {
      setTimeout(() => {
        returnFocus.current?.();
      }, 0);
    };
  }, [open]);

  return useMemo(
    () => ({
      keep: () => {
        returnFocus.current = focusReturner(panel);
      },
      leave: () => {
        returnFocus.current = undefined;
      },
    }),
    [panel],
  );
}
