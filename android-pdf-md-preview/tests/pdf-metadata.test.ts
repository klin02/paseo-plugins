import { test } from "node:test";
import assert from "node:assert/strict";
import { pdfPageSizes } from "../server/pdf-metadata.ts";
test("page geometry preserves mixed sizes and rotation for continuous layout", () => {
  assert.deepEqual(pdfPageSizes("Page 1 size: 200 x 100 pts\nPage 1 rot: 0\nPage 2 size: 300 x 600 pts\nPage 2 rot: 90", 2), [{ width: 200, height: 100 }, { width: 600, height: 300 }]);
  assert.deepEqual(pdfPageSizes("Page size: 200 x 100 pts\nPage rot: 270", 1), [{ width: 100, height: 200 }]);
  assert.throws(() => pdfPageSizes("Page 1 size: 200 x 100 pts", 2), /page 2/);
});
