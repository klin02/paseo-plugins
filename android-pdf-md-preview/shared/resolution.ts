export const MAX_RENDER_WIDTH = 6144;
export const MAX_RENDER_EDGE = 8192;
export const MAX_RENDER_PIXELS = 16 * 1024 * 1024;

/** Layout units are not pixels on high-density Android screens. */
export function renderPixelWidth(layoutWidth: number, pixelRatio: number): number {
  const density = Number.isFinite(pixelRatio) ? Math.max(1, pixelRatio) : 1;
  return Math.max(320, Math.min(MAX_RENDER_WIDTH, Math.ceil(layoutWidth * density)));
}

export function pageRenderEdge(width: number, height: number, requestedWidth: number): number {
  const scale = Math.min(requestedWidth / width, MAX_RENDER_EDGE / Math.max(width, height), Math.sqrt(MAX_RENDER_PIXELS / (width * height)));
  return Math.max(1, Math.floor(Math.max(width, height) * scale));
}
