import { describe, expect, it } from "vitest";

import { MAX_ZOOM, clampZoom, panBy, zoomAt, zoomTransform } from "../src/zoom";

const viewport = { width: 400, height: 300 };

describe("full-screen zoom", () => {
  it("keeps the point under the fingers in place while zooming", () => {
    const zoomed = zoomAt({ scale: 1, x: 0, y: 0 }, 2, 100, 60, viewport);
    expect(zoomed).toEqual({ scale: 2, x: -100, y: -60 });
    // Content point (50, 30) was at (100, 60) before and is still there.
    expect(50 * zoomed.scale + zoomed.x).toBe(0);
    const again = zoomAt(zoomed, 1.5, 200, 150, viewport);
    expect(((200 - zoomed.x) / zoomed.scale) * again.scale + again.x).toBeCloseTo(200);
  });

  it("never zooms out past the whole diagram or beyond the maximum", () => {
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 0.5, 200, 150, viewport)).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
    expect(zoomAt({ scale: 4, x: 0, y: 0 }, 10, 0, 0, viewport).scale).toBe(MAX_ZOOM);
  });

  it("stops panning at the edges of the drawing", () => {
    const zoomed = { scale: 2, x: -100, y: -100 };
    expect(panBy(zoomed, 500, 500, viewport)).toEqual({ scale: 2, x: 0, y: 0 });
    expect(panBy(zoomed, -1000, -1000, viewport)).toEqual({ scale: 2, x: -400, y: -300 });
    expect(clampZoom({ scale: Number.NaN, x: 5, y: 5 }, viewport)).toEqual({
      scale: 1,
      x: 0,
      y: 0,
    });
  });

  it("writes a CSS transform", () => {
    expect(zoomTransform({ scale: 2, x: -10, y: 4 })).toBe("translate(-10px, 4px) scale(2)");
  });
});
