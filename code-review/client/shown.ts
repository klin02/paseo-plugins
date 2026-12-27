// The size a view is laid out at.
interface Size {
  readonly width: number;
  readonly height: number;
}

// Whether a view laid out at the size shows, rather than being hidden, as Paseo hides a tab while
// another in its pane shows: it measures 0 by 0 then, not the room it has once it shows again.
export function isShown({ width, height }: Size): boolean {
  return width > 0 || height > 0;
}

// What hears a view's layout as the listener does, but not while the view is hidden.
export function whileShown(
  listener: (size: Size) => void,
): (event: { nativeEvent: { layout: Size } }) => void {
  return ({ nativeEvent: { layout } }) => {
    if (isShown(layout)) {
      listener(layout);
    }
  };
}
