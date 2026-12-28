// Stryker disable all: this module imports react-native, which Vitest can't load.
import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { Platform } from "react-native";

import { KeyboardFocusContext } from "./focus";
import { takesText } from "./key-events";
import type { Point, Rect } from "./menu";
import type { KeptPlace, ViewPage } from "./place";
import { focusedId, unfocusedId } from "./selection";

// This plugin typechecks without the DOM library. Declare only what this module uses.
interface PageScrollEvent {
  readonly target: { readonly id?: string } | null;
}

interface PageIntersectionEntry {
  readonly target: PageElement;
  readonly isIntersecting: boolean;
  readonly intersectionRatio: number;
  readonly intersectionRect: { readonly height: number };
  readonly boundingClientRect: {
    readonly top: number;
    readonly bottom: number;
    readonly width: number;
    readonly height: number;
  };
  readonly rootBounds: { readonly top: number; readonly bottom: number } | null;
}

interface PageIntersectionObserver {
  observe: (target: PageElement) => void;
  disconnect: () => void;
}

interface PageElement {
  readonly id: string;
  readonly tagName: string;
  readonly isContentEditable: boolean;
  readonly parentElement: PageElement | null;
  contains: (other: PageElement | null) => boolean;
  closest: (selectors: string) => PageElement | null;
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  readonly style: {
    bottom: string;
    cursor: string;
    outlineOffset: string;
    overflowAnchor: string;
    paddingRight: string;
    position: string;
    top: string;
    userSelect: string;
    width: string;
    zIndex: string;
  };
  getBoundingClientRect: () => {
    readonly top: number;
    readonly bottom: number;
    readonly left: number;
    readonly width: number;
  };
  querySelectorAll: (selectors: string) => Iterable<PageElement>;
  scrollIntoView: (options: {
    block: "center" | "start" | "nearest";
    behavior?: "smooth" | "auto";
  }) => void;
}

interface PageStyleElement {
  textContent: string | null;
  remove: () => void;
}

declare const document: {
  querySelector: (selectors: string) => PageElement | null;
  createElement: (tagName: "style") => PageStyleElement;
  readonly head: { append: (element: PageStyleElement) => void };
  readonly body: PageElement;
  readonly activeElement: PageElement | null;
  readonly visibilityState?: string;
  addEventListener: (
    type: "scroll" | "visibilitychange",
    listener: (event: PageScrollEvent) => void,
    capture?: boolean,
  ) => void;
  removeEventListener: (
    type: "scroll" | "visibilitychange",
    listener: (event: PageScrollEvent) => void,
    capture?: boolean,
  ) => void;
};

declare const IntersectionObserver:
  | (new (
      callback: (entries: readonly PageIntersectionEntry[]) => void,
      options?: { root?: PageElement | null; threshold?: readonly number[] },
    ) => PageIntersectionObserver)
  | undefined;

declare function queueMicrotask(task: () => void): void;

declare const CSS: { escape: (identifier: string) => string };

declare const navigator: { readonly platform: string };

declare function getComputedStyle(element: PageElement): { readonly overflowY: string };

declare const localStorage: {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

// Whether the page is on a Mac, whose keys have symbols of their own.
export function onMac(): boolean {
  return Platform.OS === "web" && navigator.platform.startsWith("Mac");
}

// How far below the top of the element with the id `container` the top of the element with the id
// `target` is, if both are on the page.
export function offsetIn(container: string, target: string): number | undefined {
  if (Platform.OS !== "web") {
    return undefined;
  }

  const scroller = document.querySelector(`#${CSS.escape(container)}`);
  const element = document.querySelector(`#${CSS.escape(target)}`);

  if (scroller === null || element === null) {
    return undefined;
  }

  return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
}

// Scrolls the element with the id `container` down by the distance, or up by a negative one, as
// far as it goes.
export function scrollBy(container: string, distance: number): void {
  const scroller =
    Platform.OS === "web" ? document.querySelector(`#${CSS.escape(container)}`) : null;

  if (scroller !== null) {
    scroller.scrollTop += distance;
  }
}

// Scrolls the element with the id `container`, as far as it goes, to show the top of the element
// with the id `target` `offset` below its top.
export function scrollToOffset(container: string, target: string, offset: number): void {
  const current = offsetIn(container, target);

  if (current !== undefined) {
    scrollBy(container, current - offset);
  }
}

// Whether nothing on the page has focus, as once the element with focus is gone.
export function nothingFocused(): boolean {
  return (
    Platform.OS === "web" &&
    (document.activeElement === null || document.activeElement === document.body)
  );
}

// Whether focus is somewhere the panel with the id leaves it as it opens: in a text field, as in a
// message being written, already in the panel, or in what's open over the page, as the review is, or a
// menu.
export function keepsFocus(panel: string): boolean {
  const element = Platform.OS === "web" ? document.activeElement : null;

  return (
    element !== null &&
    (takesText(element) || element.closest(`#${CSS.escape(panel)}, [aria-modal="true"]`) !== null)
  );
}

// Once the caller renders, and no action is `busy`, moves focus to the hunk the panel's keyboard
// focus holds the place of, if nothing has focus, as once the hunk an action ran on with focus in
// its bar is gone.
export function useSettledFocus(busy: boolean): void {
  const focus = useContext(KeyboardFocusContext);

  useLayoutEffect(() => {
    focus.settle(busy, nothingFocused());
  });
}

// Scrolls the element with the id `container` up, if it has to, to show the top of the element with
// the id `target` just below the `margin` at its top, which a bar stuck there takes.
export function scrollUpTo(container: string, target: string, margin: number): void {
  const offset = offsetIn(container, target);

  if (offset !== undefined && offset < margin) {
    scrollToOffset(container, target, margin);
  }
}

// Scrolls the element with the id `container`, if it has to, to show all of the element with the id
// `target` below the `margin` at its top, which bars stuck there take.
export function scrollToShow(container: string, target: string, margin: number): void {
  const scroller =
    Platform.OS === "web" ? document.querySelector(`#${CSS.escape(container)}`) : null;

  const element = scroller === null ? null : document.querySelector(`#${CSS.escape(target)}`);

  if (scroller === null || element === null) {
    return;
  }

  const top = scroller.getBoundingClientRect().top;
  const { top: start, bottom: end } = element.getBoundingClientRect();

  if (start - top < margin) {
    scrollBy(container, start - top - margin);
  } else if (end - top > scroller.clientHeight) {
    scrollBy(container, end - top - scroller.clientHeight);
  }
}

// Scrolls the element with the id to its top.
export function scrollToTop(id: string): void {
  const scroller = Platform.OS === "web" ? document.querySelector(`#${CSS.escape(id)}`) : null;

  if (scroller !== null) {
    scroller.scrollTop = 0;
  }
}

// Scrolls the views the element with the id is in to show it in their middle, if it's on the page.
export function scrollIntoView(id: string): void {
  if (Platform.OS === "web") {
    document.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: "center" });
  }
}

function findScrollableAncestor(
  element: PageElement,
  stopAt?: PageElement | null,
): PageElement | null {
  let current = element.parentElement;

  while (current !== null && current !== document.body) {
    const overflowY = getComputedStyle(current).overflowY;
    const scrollable = overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";

    if (scrollable && current.scrollHeight > current.clientHeight + 2) {
      return current;
    }

    if (stopAt !== null && stopAt !== undefined && current === stopAt) {
      return null;
    }

    current = current.parentElement;
  }

  return null;
}

// React Native Web attaches an own `scrollTo({ x, y, animated })` method onto `<ScrollView>` DOM
// nodes, shadowing `Element.prototype.scrollTo({ top, behavior })` and resetting `scrollTop` to 0
// when passed `{ top }`. Assigning `scrollTop` directly works uniformly on RNW and plain DOM nodes.
function setContainerScrollTop(scroller: PageElement, delta: number): void {
  const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const nextScrollTop = Math.max(0, Math.min(maxScrollTop, scroller.scrollTop + delta));

  scroller.scrollTop = nextScrollTop;
}

// Scrolls the nearest scrollable ancestor so `target` sits `topOffset` px below its top edge.
// When `boundaryContainerId` is given and already contains `target` without overflowing, returns
// true without scrolling outer host containers.
export function scrollElementToTopInContainer(
  target: string,
  topOffset = 16,
  boundaryContainerId?: string,
): boolean {
  if (Platform.OS !== "web") {
    return false;
  }

  const element = document.querySelector(`#${CSS.escape(target)}`);

  if (element === null) {
    return false;
  }

  const boundary =
    boundaryContainerId !== undefined
      ? document.querySelector(`#${CSS.escape(boundaryContainerId)}`)
      : null;
  const scroller = findScrollableAncestor(element, boundary);

  if (scroller === null) {
    if (boundary !== null) {
      return true;
    }

    element.scrollIntoView({ block: "start" });

    return true;
  }

  const delta =
    element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - topOffset;

  setContainerScrollTop(scroller, delta);

  return true;
}

// Scrolls the nearest scrollable ancestor only when `target` is clipped or too close to its
// top/bottom edge, leaving breathing room so a focused reply composer stays inside the page.
export function scrollElementIntoContainer(
  target: string,
  topMargin = 24,
  bottomMargin = 56,
): void {
  if (Platform.OS !== "web") {
    return;
  }

  const element = document.querySelector(`#${CSS.escape(target)}`);

  if (element === null) {
    return;
  }

  const scroller = findScrollableAncestor(element);

  if (scroller === null) {
    return;
  }

  const visibleHeight = scroller.clientHeight;

  if (visibleHeight <= 0) {
    return;
  }

  const containerRect = scroller.getBoundingClientRect();
  const elemRect = element.getBoundingClientRect();
  const effectiveBottomMargin = Math.min(
    bottomMargin,
    Math.max(12, Math.floor(visibleHeight * 0.16)),
  );
  const effectiveTopMargin = Math.min(topMargin, Math.max(8, Math.floor(visibleHeight * 0.1)));
  const topLimit = containerRect.top + effectiveTopMargin;
  const bottomLimit = containerRect.bottom - effectiveBottomMargin;

  let delta = 0;

  if (elemRect.bottom > bottomLimit) {
    delta = elemRect.bottom - bottomLimit;

    const nextTop = elemRect.top - delta;

    if (nextTop < topLimit && elemRect.bottom - elemRect.top <= bottomLimit - topLimit) {
      delta = elemRect.top - topLimit;
    }
  } else if (elemRect.top < topLimit) {
    delta = elemRect.top - topLimit;
  }

  if (Math.abs(delta) < 2) {
    return;
  }

  setContainerScrollTop(scroller, delta);
}

export function readStorageJson<T>(key: string): T | null {
  if (Platform.OS !== "web") {
    return null;
  }

  try {
    const raw = localStorage.getItem(key);

    return raw === null ? null : (JSON.parse(raw) as T);
  } catch {
    return null;
  }
}

export function writeStorageJson(key: string, value: unknown | null): void {
  if (Platform.OS !== "web") {
    return;
  }

  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

// Has the element with the id keep its scroll position when what it shows changes size, rather than
// keep what it shows in place, as browsers that anchor scrolling do: they move a view that scrolls
// itself to what takes the place of something an action removes back to what was before it.
export function stopScrollAnchoring(id: string): void {
  if (Platform.OS !== "web") {
    return;
  }

  const element = document.querySelector(`#${CSS.escape(id)}`);

  if (element !== null) {
    element.style.overflowAnchor = "none";
  }
}

// Has the element with the id, once it scrolls up to `top` below the top of the view it's in, stay
// there while what it's in scrolls under it, until the end of what it's in reaches it, as a sticky
// header of the view does. React Native's styles have no sticky position. Nothing while `top` is
// undefined.
export function useStuckAt(id: string, top: number | undefined): void {
  useLayoutEffect(() => {
    const element =
      Platform.OS === "web" && top !== undefined
        ? document.querySelector(`#${CSS.escape(id)}`)
        : null;

    if (element !== null) {
      element.style.position = "sticky";
      element.style.top = `${top}px`;
    }
  }, [id, top]);
}

export function hasVisibleDwellSupport(): boolean {
  return Platform.OS === "web" && typeof IntersectionObserver === "function";
}

function isDomPageElement(node: unknown): node is PageElement {
  return (
    typeof node === "object" &&
    node !== null &&
    "getBoundingClientRect" in node &&
    typeof (node as { getBoundingClientRect?: unknown }).getBoundingClientRect === "function" &&
    "contains" in node &&
    typeof (node as { contains?: unknown }).contains === "function"
  );
}

function resolveDomElement(node: unknown, fallbackId?: string | null): PageElement | null {
  if (isDomPageElement(node)) {
    return node;
  }

  if (
    typeof node === "object" &&
    node !== null &&
    "getScrollableNode" in node &&
    typeof (node as { getScrollableNode?: unknown }).getScrollableNode === "function"
  ) {
    const inner = (node as { getScrollableNode: () => unknown }).getScrollableNode();

    if (isDomPageElement(inner)) {
      return inner;
    }
  }

  if (fallbackId !== undefined && fallbackId !== null && fallbackId.length > 0) {
    return document.querySelector(`#${CSS.escape(fallbackId)}`);
  }

  return null;
}

// Fires `onDwell` once `targetNode`/`elementId` stays visibly inside `rootNode`/`containerId` (or
// the viewport) for `dwellMs` while the page is visible, so unread reminders clear naturally after
// the user reads. Direct node refs prevent multi-tab `useId()` collisions.
export function useVisibleDwell(
  elementId: string | undefined,
  containerId: string | null,
  active: boolean,
  onDwell: (() => void) | undefined,
  dwellMs = 1200,
  targetNode?: unknown,
  rootNode?: unknown,
): void {
  const latestOnDwell = useLatest(onDwell);

  useEffect(() => {
    if (
      Platform.OS !== "web" ||
      !active ||
      typeof IntersectionObserver !== "function"
    ) {
      return () => {};
    }

    const element = resolveDomElement(targetNode, elementId);

    if (element === null) {
      return () => {};
    }

    const candidateRoot = resolveDomElement(rootNode, containerId);
    const root =
      candidateRoot !== null && candidateRoot.contains(element) ? candidateRoot : null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let visibleNow = false;
    let fired = false;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const scheduleIfVisible = () => {
      if (fired || !visibleNow || document.visibilityState === "hidden") {
        clearTimer();

        return;
      }

      if (timer !== null) {
        return;
      }

      timer = setTimeout(() => {
        timer = null;

        if (!fired && visibleNow && document.visibilityState !== "hidden") {
          fired = true;
          latestOnDwell.current?.();
        }
      }, dwellMs);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];

        if (entry === undefined) {
          return;
        }

        visibleNow =
          entry.isIntersecting &&
          entry.boundingClientRect.width > 0 &&
          (entry.intersectionRatio >= 0.4 || entry.intersectionRect.height >= 120);
        scheduleIfVisible();
      },
      { root, threshold: [0, 0.05, 0.2, 0.4] },
    );

    const onVisibility = () => {
      scheduleIfVisible();
    };

    observer.observe(element);
    document.addEventListener("visibilitychange", onVisibility, false);

    return () => {
      clearTimer();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility, false);
    };
  }, [elementId, containerId, active, dwellMs, targetNode, rootNode, latestOnDwell]);
}

// Fires `onViewed` once an expanded FileCard has been read to its end: either its bottom edge
// stays visible in the scroll container for `dwellMs`, or the user scrolls completely past its
// bottom after seeing the file. Hidden/display:none tabs and unseen below-the-fold files never fire.
export function useFileViewed(
  fileNode: unknown,
  bottomNode: unknown,
  rootNode: unknown,
  containerId: string | null,
  active: boolean,
  onViewed: (() => void) | undefined,
  dwellMs = 700,
): void {
  const latestOnViewed = useLatest(onViewed);

  useEffect(() => {
    if (Platform.OS !== "web" || !active || typeof IntersectionObserver !== "function") {
      return () => {};
    }

    const fileElement = resolveDomElement(fileNode);
    const bottomElement = resolveDomElement(bottomNode);

    if (fileElement === null || bottomElement === null) {
      return () => {};
    }

    const candidateRoot = resolveDomElement(rootNode, containerId);
    const root =
      candidateRoot !== null && candidateRoot.contains(bottomElement) ? candidateRoot : null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let sawFile = false;
    let bottomVisible = false;
    let fired = false;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const markViewed = () => {
      if (fired || document.visibilityState === "hidden") {
        return;
      }

      fired = true;
      clearTimer();
      latestOnViewed.current?.();
    };

    const scheduleBottomDwell = () => {
      if (fired || !bottomVisible || document.visibilityState === "hidden") {
        clearTimer();

        return;
      }

      if (timer !== null) {
        return;
      }

      timer = setTimeout(() => {
        timer = null;

        if (!fired && bottomVisible && document.visibilityState !== "hidden") {
          markViewed();
        }
      }, dwellMs);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === fileElement) {
            if (entry.isIntersecting && entry.boundingClientRect.width > 0) {
              sawFile = true;
            }

            continue;
          }

          if (entry.target !== bottomElement) {
            continue;
          }

          const isVisibleLayout = fileElement.getBoundingClientRect().width > 0;

          if (!isVisibleLayout) {
            bottomVisible = false;
            clearTimer();
            continue;
          }

          if (entry.isIntersecting) {
            sawFile = true;
            bottomVisible = true;
            scheduleBottomDwell();
          } else {
            bottomVisible = false;
            clearTimer();

            // User scrolled past the bottom of this file after seeing it -> finished reading.
            const rootTop = entry.rootBounds?.top ?? 0;

            if (sawFile && entry.boundingClientRect.bottom <= rootTop + 4) {
              markViewed();
            }
          }
        }
      },
      { root, threshold: [0, 0.01] },
    );

    const onVisibility = () => {
      scheduleBottomDwell();
    };

    observer.observe(fileElement);
    observer.observe(bottomElement);
    document.addEventListener("visibilitychange", onVisibility, false);

    return () => {
      clearTimer();
      observer.disconnect();
      document.removeEventListener("visibilitychange", onVisibility, false);
    };
  }, [fileNode, bottomNode, rootNode, containerId, active, dwellMs, latestOnViewed]);
}

// Has the element with the id stick `bottom` px above the bottom edge of its scroll container while
// scrolling up through its parent card, keeping a focused in-card composer visible in its own place.
export function useStuckAtBottom(id: string, bottom: number | undefined): void {
  useLayoutEffect(() => {
    if (Platform.OS !== "web") {
      return () => {};
    }

    const element = document.querySelector(`#${CSS.escape(id)}`);

    if (element === null) {
      return () => {};
    }

    if (bottom === undefined) {
      element.style.position = "";
      element.style.bottom = "";
      element.style.zIndex = "";

      return () => {};
    }

    element.style.position = "sticky";
    element.style.bottom = `${bottom}px`;
    element.style.zIndex = "4";

    return () => {
      element.style.position = "";
      element.style.bottom = "";
      element.style.zIndex = "";
    };
  }, [id, bottom]);
}

// Has the focus ring of the element with the id inside it, where what's beside it, such as a bar
// stuck over it, doesn't cover it. Paseo's own focus ring is outside, and its rule outranks React
// Native's styles.
export function useInsetFocusRing(id: string): void {
  useLayoutEffect(() => {
    const element = Platform.OS === "web" ? document.querySelector(`#${CSS.escape(id)}`) : null;

    if (element !== null) {
      element.style.outlineOffset = "-2px";
    }
  }, [id]);
}

// Has the text selected in the element with the id highlighted in the colour, rather than in the
// browser's own, which suits no theme in particular. React Native's styles have no ::selection.
// Nothing while the colour is undefined.
export function useSelectionColor(id: string, color: string | undefined): void {
  useLayoutEffect(() => {
    if (Platform.OS !== "web" || color === undefined) {
      return () => {};
    }

    const style = document.createElement("style");

    style.textContent = `#${CSS.escape(id)} ::selection { background-color: ${color}; }`;
    document.head.append(style);

    return () => {
      style.remove();
    };
  }, [id, color]);
}

// Has the element with the id show the cursor for resizing what's either side of it.
export function showResizeCursor(id: string): void {
  if (Platform.OS !== "web") {
    return;
  }

  const element = document.querySelector(`#${CSS.escape(id)}`);

  if (element !== null) {
    element.style.cursor = "col-resize";
  }
}

// Shows the cursor for resizing all over the page, which then selects no text, until the returned
// function is called: a separator dragged past the diff's text resizes what's beside it, rather
// than selecting the text.
export function resizing(): () => void {
  if (Platform.OS !== "web") {
    return () => {};
  }

  const { style } = document.body;
  const { cursor, userSelect } = style;

  style.cursor = "col-resize";
  style.userSelect = "none";

  return () => {
    style.cursor = cursor;
    style.userSelect = userSelect;
  };
}

// The value the latest render gave, for what runs after it, such as a listener added once rather
// than again with each render's value.
export function useLatest<Value>(value: Value): { readonly current: Value } {
  const latest = useRef(value);

  useLayoutEffect(() => {
    latest.current = value;
  });

  return latest;
}

// The element with the id `view`, which scrolls, as what it shows keeps its place: each line on
// either side of a side-by-side view as the side with focus has it.
export function viewPage(view: string): ViewPage {
  function scroller(): PageElement | null {
    return Platform.OS === "web" ? document.querySelector(`#${CSS.escape(view)}`) : null;
  }

  return {
    ids: () => [...(scroller()?.querySelectorAll("[id]") ?? [])].map(({ id }) => focusedId(id)),
    offsetOf: (id) =>
      id === undefined ? undefined : (offsetIn(view, id) ?? offsetIn(view, unfocusedId(id))),
    scrollTop: () => scroller()?.scrollTop ?? 0,
    atEnd: () => {
      const element = scroller();

      return (
        element !== null && element.scrollTop >= element.scrollHeight - element.clientHeight - 1
      );
    },
    scrollBy: (distance) => {
      scrollBy(view, distance);
    },
  };
}

// A view's, which its diffs keep its place with: until a view gives its own, one that keeps none.
export const KeptPlaceContext = createContext<KeptPlace>({
  show: () => () => {},
  showStarts: () => {},
  hold: () => {},
  settle: () => {},
  scrolled: () => {},
});

// Runs the task once what's rendering now has rendered, and before the page shows it.
export function afterRender(task: () => void): void {
  queueMicrotask(task);
}

// Calls the latest listener each time the element with the id scrolls, whenever it's on the page.
export function useScrolled(id: string, listener: () => void): void {
  const latest = useLatest(listener);

  useEffect(() => {
    if (Platform.OS !== "web") {
      return () => {};
    }

    function listen(event: PageScrollEvent): void {
      if (event.target?.id === id) {
        latest.current();
      }
    }

    document.addEventListener("scroll", listen, true);

    return () => {
      document.removeEventListener("scroll", listen, true);
    };
  }, [id, latest]);
}

// Where the element with the id is on the page, or nowhere, at the page's top left corner, while
// it's not on it, or there's no id.
export function rectOf(id?: string): Rect {
  const box =
    Platform.OS === "web" && id !== undefined
      ? document.querySelector(`#${CSS.escape(id)}`)?.getBoundingClientRect()
      : undefined;

  return box === undefined
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { x: box.left, y: box.top, width: box.width, height: box.bottom - box.top };
}

// Where a menu the keyboard opens for the element with the id shows: under its left end.
export function pointUnder(id: string): Point {
  const { x, y, height } = rectOf(id);

  return { x, y: y + height };
}

// What ids of elements laid over the end of the row they're in start with.
const overlay = "overlay";

// The id of an element laid over the end of the row it's in, from an id of its own.
export function overlayId(id: string): string {
  return `${overlay}${id}`;
}

// The width the element with the id takes to show all of its content, unwrapped and uncut, as it
// does without a width of its own, and each of its rows' content beside what's laid over the row's
// end rather than under it. Null without a page to measure it on.
export function fittingWidth(id: string): number | null {
  const element = Platform.OS === "web" ? document.querySelector(`#${CSS.escape(id)}`) : null;

  if (element === null) {
    return null;
  }

  const rows = [...element.querySelectorAll(`[id^="${overlay}"]`)].flatMap((laid) => {
    const row = laid.parentElement;

    return row === null
      ? []
      : [{ row, padding: row.style.paddingRight, room: laid.getBoundingClientRect().width }];
  });

  const { width } = element.style;

  for (const { row, room } of rows) {
    row.style.paddingRight = `${room}px`;
  }

  element.style.width = "max-content";

  const fitting = element.getBoundingClientRect().width;

  element.style.width = width;

  for (const { row, padding } of rows) {
    row.style.paddingRight = padding;
  }

  return Math.ceil(fitting);
}
