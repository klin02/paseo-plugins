export type Point = { x: number; y: number };
export type Size = { width: number; height: number };

export function clampScale(scale: number, min = 1, max = 4): number {
  return Math.max(min, Math.min(max, Number.isFinite(scale) ? scale : min));
}

export function touchDistance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Translate around the focal point while transforms scale around the center. */
export function focalPan(pan: Point, focal: Point, previousScale: number, scale: number): Point {
  const ratio = scale / Math.max(Number.EPSILON, previousScale);
  return { x: focal.x - (focal.x - pan.x) * ratio, y: focal.y - (focal.y - pan.y) * ratio };
}

export function boundedPan(pan: Point, image: Size, viewport: Size, scale: number): Point {
  const x = Math.max(0, (image.width * scale - viewport.width) / 2);
  const y = Math.max(0, (image.height * scale - viewport.height) / 2);
  return { x: x ? Math.max(-x, Math.min(x, pan.x)) : 0, y: y ? Math.max(-y, Math.min(y, pan.y)) : 0 };
}
