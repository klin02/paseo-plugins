// Stryker disable all: this module imports react-native, which Vitest can't load.
import { useEffect, useRef } from "react";
import { Platform } from "react-native";

import type { Controls } from "./actions";
import type { KeyboardFocus } from "./focus";
import { fallsBack } from "./focus-held";
import { useListener } from "./keyboard";
import type { PageTarget } from "./keyboard";
import { nothingFocused, useLatest } from "./web";

// This plugin typechecks without the DOM library. Declare only what this module uses.
interface PageElement {
  readonly isConnected: boolean;
}

declare const document: { querySelector: (selectors: string) => PageElement | null };

declare const CSS: { escape: (identifier: string) => string };

declare const MutationObserver: new (changed: () => void) => {
  observe: (element: PageElement, options: { childList: true; subtree: true }) => void;
  disconnect: () => void;
};

// Calls `changed` once what's in the element changes, as elements are added to it or taken out,
// until what's returned is disconnected.
function observing(element: PageElement, changed: () => void) {
  const observer = new MutationObserver(changed);

  observer.observe(element, { childList: true, subtree: true });

  return observer;
}

// Moves focus to what's open in the sidebar's tab that shows, as an arrow pressed where keys act on
// nothing does, or while the sidebar is hidden, to its button, once what it was last on in the panel
// with the id is gone from the page, leaving it nowhere, as once the row it was on is, or the
// sidebar hides with focus in it, so that keys still act in the panel. Not once focus has
// moved on from there itself, as to the rest of Paseo, nor while an action runs or focus waits to
// move on, which moves it on in place of that, as fallsBack has it. A browser may not tell of focus
// leaving what's taken off the page, so changes to what's in the panel are watched too.
export function useFocusFallback(id: string, focus: KeyboardFocus, controls: Controls): void {
  const last = useRef<PageTarget>(undefined);

  const fallBack = useLatest(() => {
    const lost =
      last.current !== undefined &&
      fallsBack({
        gone: last.current.isConnected === false,
        unfocused: nothingFocused(),
        busy: controls.state().busy,
        waiting: focus.waiting(),
      });

    if (lost) {
      last.current = undefined;
      focus.toSidebar("fallback");
    }
  });

  useListener(id, "focusin", ({ target }) => {
    last.current = target ?? undefined;
  });
  useListener(id, "focusout", ({ target, relatedTarget }) => {
    if (relatedTarget !== null) {
      last.current = undefined;

      return;
    }

    // Once what took it off the page has, if it was, rather than focus leaving it for nothing that
    // takes it, as with a click on the rest of the page, or the window losing focus.
    setTimeout(() => {
      if (last.current === target && target.isConnected === true) {
        last.current = undefined;
      }

      fallBack.current();
    }, 0);
  });

  useEffect(() => {
    const element = Platform.OS === "web" ? document.querySelector(`#${CSS.escape(id)}`) : null;

    const observer =
      element === null
        ? undefined
        : observing(element, () => {
            fallBack.current();
          });

    return () => {
      observer?.disconnect();
    };
  }, [id, fallBack]);
}
