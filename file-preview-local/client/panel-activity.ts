import { useEffect, useRef, useState, type RefObject } from "react";
import { AppState, Dimensions, View } from "react-native";
import type { LayoutChangeEvent } from "react-native";

/** SDK 0.13 has no panel-focus event; measure the retained panel's native backing view. */
export function usePanelActivity(platform: "android" | "ios" | "web", onActivate: () => void, onDeactivate?: () => void, backingView?: RefObject<View | null>) {
  const ownView = useRef<View>(null);
  const view = backingView ?? ownView;
  const callback = useRef({ onActivate, onDeactivate });
  callback.current = { onActivate, onDeactivate };
  const [active, setActive] = useState(false);
  const current = useRef(false);
  const foreground = useRef(AppState.currentState !== "background" && AppState.currentState !== "inactive");
  const measureNow = useRef(() => {});
  const invalidate = useRef(() => {});
  const change = (visible: boolean) => {
    if (visible === current.current) return;
    current.current = visible;
    setActive(visible);
    if (visible) callback.current.onActivate();
    else callback.current.onDeactivate?.();
  };
  useEffect(() => {
    let disposed = false;
    let measuring = false;
    let generation = 0;
    const measure = () => {
      if (disposed || measuring || !foreground.current || !view.current) return;
      measuring = true;
      const ticket = generation;
      view.current.measureInWindow((x, y, width, height) => {
        measuring = false;
        if (disposed || ticket !== generation) return;
        const window = Dimensions.get("window");
        change(foreground.current && width > 0 && height > 0 && (!!backingView || x < window.width && y < window.height && x + width > 0 && y + height > 0));
      });
    };
    measureNow.current = measure;
    invalidate.current = () => { generation++; measuring = false; };
    measure();
    // Retained panels may not remount or advance revision when the host changes tabs.
    const timer = setInterval(measure, 500);
    const subscription = AppState.addEventListener("change", (state) => {
      generation++;
      measuring = false;
      foreground.current = state === "active";
      if (!foreground.current) change(false);
      else measure();
    });
    return () => { disposed = true; measureNow.current = () => {}; invalidate.current = () => {}; clearInterval(timer); subscription.remove(); };
  }, [platform, view]);
  const onLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    invalidate.current();
    if (!width || !height) change(false);
    else measureNow.current();
    // Positive native size is confirmed by measureInWindow after ancestor display changes.
  };
  return { view, active, onLayout };
}
