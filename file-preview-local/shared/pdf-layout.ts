export type PdfSize = { width: number; height: number };
export type PdfPageLayout = { index: number; offset: number; length: number; height: number };
export type PdfAnchor = { index: number; fraction: number };
export const PDF_PAGE_GAP = 14;
export const PDF_PADDING = 12;
export type PdfContentSize = { width: number; height: number };

/** Native scroll commands are safe only after both containers accept geometry. */
export function pdfScrollGeometryReady(expected: PdfContentSize, list: PdfContentSize, horizontalWidth: number): boolean {
  return Math.abs(list.width - expected.width) <= 1
    && Math.abs(list.height - expected.height) <= 1
    && Math.abs(horizontalWidth - expected.width) <= 1;
}

export function pdfPageLayouts(sizes: PdfSize[], width: number): PdfPageLayout[] {
  let offset = PDF_PADDING;
  return sizes.map((size, index) => {
    const height = width * size.height / size.width;
    const result = { index, offset, length: height + PDF_PAGE_GAP, height };
    offset += result.length;
    return result;
  });
}

/** Find by geometry, never by mounted rows or the number of loaded rasters. */
export function pdfPageIndex(layouts: PdfPageLayout[], position: number): number {
  let low = 0;
  let high = layouts.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (layouts[middle].offset + layouts[middle].length <= position) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function pdfViewportAnchor(layouts: PdfPageLayout[], position: number): PdfAnchor {
  const index = pdfPageIndex(layouts, position);
  const page = layouts[index];
  return { index, fraction: page ? Math.max(0, Math.min(1, (position - page.offset) / page.height)) : 0 };
}

export function pdfAnchorOffset(layouts: PdfPageLayout[], anchor: PdfAnchor, focalY: number): number {
  const page = layouts[Math.min(anchor.index, layouts.length - 1)];
  return page ? Math.max(0, page.offset + anchor.fraction * page.height - focalY) : 0;
}

/** Preserve the top reading point and horizontal centre when the viewport reflows. */
export function pdfReflowViewport(sizes: PdfSize[], previous: PdfContentSize, next: PdfContentSize, zoom: number, position: { x: number; y: number }) {
  const previousWidth = Math.max(1, previous.width - 2 * PDF_PADDING) * zoom;
  const nextWidth = Math.max(1, next.width - 2 * PDF_PADDING) * zoom;
  const anchor = pdfViewportAnchor(pdfPageLayouts(sizes, previousWidth), position.y + PDF_PADDING);
  const horizontalFraction = (position.x + previous.width / 2 - PDF_PADDING) / previousWidth;
  const pages = pdfPageLayouts(sizes, nextWidth);
  const height = pages.length ? pages[pages.length - 1].offset + pages[pages.length - 1].length + PDF_PADDING : 2 * PDF_PADDING;
  return {
    x: Math.max(0, Math.min(nextWidth + 2 * PDF_PADDING - next.width, PDF_PADDING + horizontalFraction * nextWidth - next.width / 2)),
    y: Math.min(Math.max(0, height - next.height), pdfAnchorOffset(pages, anchor, PDF_PADDING)),
    expected: { width: Math.max(next.width, nextWidth + 2 * PDF_PADDING), height },
    pages,
  };
}

/** Only visible pages plus one neighbour on each side may fetch raster data. */
export function pdfVisibleWindow(layouts: PdfPageLayout[], offset: number, viewportHeight: number): { first: number; last: number; current: number } {
  const current = pdfPageIndex(layouts, offset + PDF_PADDING);
  return {
    current,
    first: Math.max(0, pdfPageIndex(layouts, offset) - 1),
    last: Math.min(layouts.length - 1, pdfPageIndex(layouts, offset + Math.max(1, viewportHeight)) + 1),
  };
}
