// How long a notice shows.
const showing = 1500;

export interface Notice<T> {
  // Shows what's given, in place of what showed, for a while from now.
  show: (what: T) => void;
  // Ends the wait, for good.
  dispose: () => void;
}

// Shows what's given for a while, as a button says what it did, as "Copied". `onShown` hears what
// shows, or nothing once nothing does.
export function notice<T>(onShown: (shown?: T) => void): Notice<T> {
  // Each show, and disposing, ends the wait before it: a wait ends the notice only while its show is
  // the latest.
  let latest = {};

  return {
    show: (what) => {
      const shown = {};

      latest = shown;
      onShown(what);
      setTimeout(() => {
        if (latest === shown) {
          onShown();
        }
      }, showing);
    },
    dispose: () => {
      latest = {};
    },
  };
}
