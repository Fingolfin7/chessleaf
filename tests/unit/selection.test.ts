import assert from "node:assert/strict";
import { test } from "node:test";
import { canvasCrops, cropSelection, pixelRectangles } from "../../src/local/passages/selection";
import { IMAGE } from "./passageFixtures";

test("crops preserve order, round outward and warn without OCR", async () => {
  const png = new Uint8Array([1, 2, 3]);
  const result = await cropSelection(async () => png, [[20.5, 40.1, 8, 8], [2, 3, 10, 11]], 100, 100, true, async (image, w, h, boxes) => {
    assert.equal(image, png);
    assert.deepEqual([w, h], [100, 100]);
    assert.deepEqual(boxes, [[20, 40, 29, 49], [2, 3, 12, 14]]);
    return [IMAGE, IMAGE];
  });
  assert.deepEqual(result.rects, [[0.2, 0.4, 0.09, 0.09], [0.02, 0.03, 0.1, 0.11]]);
  assert.deepEqual(result.images, [IMAGE, IMAGE]);
  assert.equal(result.text, "");
  assert.match(result.warnings[0], /Local text recognition is unavailable/);
});

test("invalid selections fail before image access and enforce pixel limits", async () => {
  let loaded = 0;
  for (const [rects, message] of [
    [[], /between 1 and 8/],
    [[[0, 0, 10]], /needs x, y, width, and height/],
    [[[0, NaN, 10, 10]], /finite numbers/],
    [[[-0.1, 0, 10, 10]], /within the page/],
    [[[0, 0, 7, 10]], /at least 8 pixels/],
    [[[0, 0, 3000, 3000]], /region is too large/],
    [Array.from({ length: 3 }, () => [0, 0, 2000, 2000]), /regions are too large together/],
  ] as const) {
    await assert.rejects(() => cropSelection(async () => { loaded++; return null; },
      rects.map((rect) => [...rect]), 3000, 3000, false), message);
  }
  assert.equal(loaded, 0);
  assert.throws(() => pixelRectangles([[0, 0, 8, 8]], 6000, 6000), /image-size limit/);
  await assert.rejects(() => cropSelection(async () => null, [[0, 0, 8, 8]], 10, 10, false), /image could not be opened/);
});

test("production cropper draws the exact PNG bounds and releases its bitmap", async (t) => {
  const png = new Uint8Array(24);
  png.set([137, 80, 78, 71, 13, 10, 26, 10]);
  new DataView(png.buffer).setUint32(16, 20);
  new DataView(png.buffer).setUint32(20, 24);
  const previousBitmap = globalThis.createImageBitmap;
  const previousCanvas = globalThis.OffscreenCanvas;
  t.after(() => {
    globalThis.createImageBitmap = previousBitmap;
    globalThis.OffscreenCanvas = previousCanvas;
  });
  const sizes: number[][] = [], draws: unknown[][] = [];
  let closed = false;
  const bitmap = { width: 20, height: 24, close: () => { closed = true; } };
  globalThis.createImageBitmap = (async () => bitmap) as typeof createImageBitmap;
  globalThis.OffscreenCanvas = class {
    constructor(width: number, height: number) { sizes.push([width, height]); }
    getContext() { return { drawImage: (...args: unknown[]) => draws.push(args) }; }
    async convertToBlob() { return new Blob([new Uint8Array([0])], { type: "image/png" }); }
  } as unknown as typeof OffscreenCanvas;
  assert.deepEqual(await canvasCrops(png, 20, 24, [[2, 4, 10, 16]]), [IMAGE]);
  assert.deepEqual(sizes, [[8, 12]]);
  assert.deepEqual(draws, [[bitmap, 2, 4, 8, 12, 0, 0, 8, 12]]);
  assert.equal(closed, true);
  await assert.rejects(() => canvasCrops(png, 20, 25, [[2, 4, 10, 16]]), /Page dimensions do not match/);
  await assert.rejects(() => canvasCrops(new Uint8Array(), 20, 24, []), /local page image could not be opened/);
});
