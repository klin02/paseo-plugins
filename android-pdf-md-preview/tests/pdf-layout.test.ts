import { test } from "node:test";
import assert from "node:assert/strict";
import { PDF_PADDING, pdfAnchorOffset, pdfPageLayouts, pdfReflowViewport, pdfScrollGeometryReady, pdfViewportAnchor, pdfVisibleWindow } from "../shared/pdf-layout.ts";

test("continuous PDF layout uses each page aspect ratio and a fixed gap", () => {
  const pages = pdfPageLayouts([{ width: 600, height: 800 }, { width: 800, height: 400 }], 300);
  assert.deepEqual(pages, [
    { index: 0, offset: 12, height: 400, length: 414 },
    { index: 1, offset: 426, height: 150, length: 164 },
  ]);
});

test("zoom preserves the touched point on a mixed-size document", () => {
  const sizes = [{ width: 600, height: 800 }, { width: 800, height: 400 }, { width: 600, height: 900 }];
  const original = pdfPageLayouts(sizes, 300);
  const enlarged = pdfPageLayouts(sizes, 900);
  const position = original[1].offset + original[1].height * 0.7;
  const anchor = pdfViewportAnchor(original, position);
  const offset = pdfAnchorOffset(enlarged, anchor, 120);
  assert.equal(anchor.index, 1);
  assert.ok(Math.abs(offset + 120 - (enlarged[1].offset + enlarged[1].height * 0.7)) < 0.001);
  assert.deepEqual(pdfViewportAnchor(enlarged, offset + 120), anchor);
});

test("large PDFs request only the visible window and immediate neighbours", () => {
  const pages = pdfPageLayouts(Array.from({ length: 2000 }, () => ({ width: 600, height: 800 })), 360);
  assert.deepEqual(pdfVisibleWindow(pages, 0, 700), { first: 0, last: 2, current: 0 });
  assert.deepEqual(pdfVisibleWindow(pages, pages[1000].offset, 700), { first: 999, last: 1002, current: 1000 });
  assert.deepEqual(pdfVisibleWindow(pages, pages[1999].offset, 700), { first: 1998, last: 1999, current: 1999 });
});

test("viewport anchor clamps overscroll without introducing invalid offsets", () => {
  const pages = pdfPageLayouts([{ width: 600, height: 800 }], 300);
  assert.deepEqual(pdfViewportAnchor(pages, -100), { index: 0, fraction: 0 });
  assert.deepEqual(pdfViewportAnchor(pages, 900), { index: 0, fraction: 1 });
  assert.equal(pdfAnchorOffset(pages, { index: 0, fraction: 0 }, 200), 0);
});

test("zoom scroll waits for matching native list and horizontal geometry", () => {
  const expected = { width: 1100, height: 8400 };
  const pending = { offset: 7200, expected };
  const commands: number[] = [];
  const acknowledge = (list: { width: number; height: number }, horizontal: number) => {
    if (pdfScrollGeometryReady(pending.expected, list, horizontal)) commands.push(pending.offset);
  };
  // React effects and the two native content-size acknowledgements can arrive separately.
  acknowledge({ width: 400, height: 2800 }, 400);
  acknowledge({ width: 1100, height: 8400 }, 400);
  acknowledge({ width: 1100, height: 2800 }, 1100);
  assert.deepEqual(commands, []);
  acknowledge({ width: 1100, height: 8400 }, 1100);
  assert.deepEqual(commands, [7200]);
});

test("rotating a 100-page document from width 360 to 720 preserves page 50", () => {
  const sizes = Array.from({ length: 100 }, () => ({ width: 600, height: 800 }));
  const previous = { width: 360, height: 720 };
  const next = { width: 720, height: 360 };
  const original = pdfPageLayouts(sizes, previous.width - 2 * PDF_PADDING);
  const position = { x: 0, y: original[49].offset + original[49].height * 0.35 - PDF_PADDING };
  const reflow = pdfReflowViewport(sizes, previous, next, 1, position);
  const anchor = pdfViewportAnchor(reflow.pages, reflow.y + PDF_PADDING);
  assert.equal(anchor.index, 49);
  assert.ok(Math.abs(anchor.fraction - 0.35) < 0.000001);
  // The previous absolute offset would incorrectly display approximately page 25.
  assert.ok(pdfViewportAnchor(reflow.pages, position.y + PDF_PADDING).index < 30);
  assert.equal(reflow.expected.width, 720);
  assert.ok(!pdfScrollGeometryReady(reflow.expected, { width: 360, height: original[99].offset + original[99].length + PDF_PADDING }, 360));
});

test("height-only resizing preserves reading position and pending zoom preserves horizontal centre", () => {
  const sizes = Array.from({ length: 100 }, () => ({ width: 600, height: 800 }));
  const previous = { width: 360, height: 720 };
  const original = pdfPageLayouts(sizes, (360 - 2 * PDF_PADDING) * 2);
  const pendingZoomPosition = { x: 180, y: original[49].offset + 120 - PDF_PADDING };
  const taller = pdfReflowViewport(sizes, previous, { width: 360, height: 960 }, 2, pendingZoomPosition);
  assert.equal(taller.y, pendingZoomPosition.y);
  assert.ok(Math.abs(taller.x - pendingZoomPosition.x) < 0.000001);
  const rotated = pdfReflowViewport(sizes, previous, { width: 720, height: 360 }, 2, pendingZoomPosition);
  const oldFraction = (pendingZoomPosition.x + 180 - PDF_PADDING) / ((360 - 2 * PDF_PADDING) * 2);
  const newFraction = (rotated.x + 360 - PDF_PADDING) / ((720 - 2 * PDF_PADDING) * 2);
  assert.ok(Math.abs(oldFraction - newFraction) < 0.000001);
  assert.equal(pdfViewportAnchor(rotated.pages, rotated.y + PDF_PADDING).index, 49);
});
