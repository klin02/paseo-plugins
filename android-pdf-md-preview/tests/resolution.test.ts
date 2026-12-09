import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_RENDER_EDGE, MAX_RENDER_PIXELS, MAX_RENDER_WIDTH, pageRenderEdge, renderPixelWidth } from "../shared/resolution.ts";

test("high-density screens request real pixels without enlarging layout", () => {
  assert.equal(renderPixelWidth(360, 3), 1080);
  assert.equal(renderPixelWidth(360 * 2, 3), 2160);
  assert.equal(renderPixelWidth(1024, 2), 2048);
  assert.equal(renderPixelWidth(2000, 4), MAX_RENDER_WIDTH);
  assert.equal(renderPixelWidth(360, NaN), 360);
});

test("portrait PDF density is not silently capped to 2400 pixels", () => {
  assert.equal(pageRenderEdge(360, 576, 1920), 3072);
  for (const [width, height] of [[1, 100], [100, 1], [360, 576], [720, 360]]) {
    const edge = pageRenderEdge(width, height, MAX_RENDER_WIDTH);
    const scale = edge / Math.max(width, height);
    assert.ok(edge <= MAX_RENDER_EDGE);
    assert.ok(width * height * scale * scale <= MAX_RENDER_PIXELS);
  }
});
