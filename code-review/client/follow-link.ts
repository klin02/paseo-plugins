// Stryker disable all: this module imports react-native, which Vitest can't load.
import { Platform } from "react-native";

// This plugin typechecks without the DOM library. Declare only what this module uses.
declare const document: {
  querySelector: (selectors: string) => { click?: () => void } | null;
};

declare const CSS: { escape: (identifier: string) => string };

// Follows the link in the element with the id, as a press on it does.
export function followLink(id: string): void {
  if (Platform.OS === "web") {
    document.querySelector(`#${CSS.escape(id)} [role=link]`)?.click?.();
  }
}
