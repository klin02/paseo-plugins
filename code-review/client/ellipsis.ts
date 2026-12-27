// Stryker disable all: this module imports react-native, which Vitest can't load.
import { useLayoutEffect } from "react";
import { Platform } from "react-native";

// This plugin typechecks without the DOM library. Declare only what this module uses.
declare const document: {
  querySelector: (
    selectors: string,
  ) => { readonly style: { direction: string; maxWidth: string } } | null;
};

declare const CSS: { escape: (identifier: string) => string };

// Has the text of the element with the id cut short at its start, rather than its end, where
// there's no room for it all, and the element with the id `box` it's in no wider than its text, so
// that what's beside it has the room it leaves. React Native's styles cut text short only at its
// end.
export function useStartEllipsis(id: string, box: string): void {
  useLayoutEffect(() => {
    if (Platform.OS !== "web") {
      return;
    }

    const text = document.querySelector(`#${CSS.escape(id)}`);
    const around = document.querySelector(`#${CSS.escape(box)}`);

    if (text !== null && around !== null) {
      text.style.direction = "rtl";
      around.style.maxWidth = "max-content";
    }
  }, [id, box]);
}
