// Stryker disable all: this module imports react-native, which Vitest can't load.
import { useEffect } from "react";
import { Platform } from "react-native";

import type { PageStorage } from "./left-writes";
import { useLatest } from "./web";

type WindowEvent = "focus" | "pagehide";

// This plugin typechecks without the DOM library. Declare only what this module uses.
declare const window: {
  addEventListener: (type: WindowEvent, listener: () => void) => void;
  removeEventListener: (type: WindowEvent, listener: () => void) => void;
  readonly localStorage: PageStorage;
};

// Calls the latest listener whenever the app's window has the event, while the caller is mounted.
// Only on the web, where the desktop app runs.
function useWindowEvent(type: WindowEvent, listener: () => void): void {
  const latest = useLatest(listener);

  useEffect(() => {
    if (Platform.OS !== "web") {
      return () => {};
    }

    function heard(): void {
      latest.current();
    }

    window.addEventListener(type, heard);

    return () => {
      window.removeEventListener(type, heard);
    };
  }, [type, latest]);
}

// Calls the latest listener whenever the app's window gains focus, as on switching back to it from
// another app, while the caller is mounted.
export function useWindowFocus(listener: () => void): void {
  useWindowEvent("focus", listener);
}

// Calls the latest listener as the page goes away, as once Paseo reloads or closes, while the
// caller is mounted.
export function usePageHide(listener: () => void): void {
  useWindowEvent("pagehide", listener);
}

const nowhere: PageStorage = {
  length: 0,
  key: () => null,
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

// What keeps text though the page goes away. Only on the web, as only there does a page go away.
export const pageStorage: PageStorage = Platform.OS === "web" ? window.localStorage : nowhere;
