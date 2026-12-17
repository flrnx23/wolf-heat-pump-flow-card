/**
 * Pan and zoom of the full-screen diagram. The content is drawn at the
 * viewport's size and transformed with `translate(x, y) scale(scale)` around
 * its top-left corner, so a content point p appears at `p * scale + (x, y)`.
 */
export interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
export const IDENTITY_ZOOM: ZoomState = { scale: 1, x: 0, y: 0 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Keep the zoomed content covering the viewport: no empty margins. */
export function clampZoom(state: ZoomState, viewport: Size): ZoomState {
  const scale = clamp(Number.isFinite(state.scale) ? state.scale : 1, MIN_ZOOM, MAX_ZOOM);
  const minX = viewport.width * (1 - scale);
  const minY = viewport.height * (1 - scale);
  return {
    scale,
    x: clamp(Number.isFinite(state.x) ? state.x : 0, minX, 0),
    y: clamp(Number.isFinite(state.y) ? state.y : 0, minY, 0),
  };
}

/** Zoom by `factor` while the content under (px, py) stays where it is. */
export function zoomAt(
  state: ZoomState,
  factor: number,
  px: number,
  py: number,
  viewport: Size,
): ZoomState {
  const scale = clamp(state.scale * factor, MIN_ZOOM, MAX_ZOOM);
  const contentX = (px - state.x) / state.scale;
  const contentY = (py - state.y) / state.scale;
  return clampZoom({ scale, x: px - contentX * scale, y: py - contentY * scale }, viewport);
}

export function panBy(state: ZoomState, dx: number, dy: number, viewport: Size): ZoomState {
  return clampZoom({ ...state, x: state.x + dx, y: state.y + dy }, viewport);
}

export function zoomTransform(state: ZoomState): string {
  return `translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
}
