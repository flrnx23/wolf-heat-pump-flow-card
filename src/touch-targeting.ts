/**
 * Touch targeting for the scaled hydraulic diagram.
 *
 * On a phone the 930×720 drawing is shown at roughly 0.4× its size, so many
 * clickable parts are only 20–25 CSS px wide and sit a few pixels apart. A
 * fingertip is larger than that. Instead of trusting the element the browser
 * hit-tests, a touch tap is resolved here by its distance to every clickable
 * part, measured in screen pixels:
 *
 * - one clear nearest part opens directly;
 * - a tap that lands right on a part needs only half the usual margin over
 *   its neighbours, so aiming at an icon or a value just works;
 * - a tap exactly on one part's sensor dot or label wins outright, even where
 *   a neighbour's larger focus ring overlaps it (zooming in relies on this);
 * - several parts that are about equally close produce a short list the user
 *   picks from, rather than a guess;
 * - large containers (tank, heating circuit) only win when nothing more
 *   specific is near the finger.
 *
 * Mouse and keyboard input never pass through this module.
 */

export type HitShape =
  | { kind: "rect"; x: number; y: number; width: number; height: number }
  | { kind: "circle"; cx: number; cy: number; r: number };

export interface HitTarget {
  /** Click key understood by the card, e.g. `flowRate` or `primaryPump`. */
  key: string;
  /** Localized accessible label, e.g. `Durchfluss: 12.9 L/min`. */
  label: string;
  /** Large surfaces that contain smaller targets, such as the tank. */
  container: boolean;
  /** Hit shapes in diagram (viewBox) units; the first one is the main shape. */
  shapes: HitShape[];
  /**
   * The part's own marks, such as its sensor dot and its labels. A touch
   * inside them is unmistakably meant for this part, unlike one that is only
   * inside its generous focus ring.
   */
  exact?: HitShape[];
}

export interface Point {
  x: number;
  y: number;
}

export interface TouchResolveOptions {
  /** Radius around the touch point that counts as "under the finger", in CSS px. */
  radiusPx: number;
  /**
   * Two candidates closer than this to each other are treated as ambiguous, in
   * CSS px. When the touch point lies on the nearest part, half of it applies.
   */
  ambiguityPx: number;
  /** Maximum number of entries offered in the chooser. */
  maxCandidates: number;
}

export const DEFAULT_TOUCH_OPTIONS: TouchResolveOptions = {
  radiusPx: 22,
  ambiguityPx: 6,
  maxCandidates: 3,
};

export type TouchResolution<T extends HitTarget = HitTarget> =
  { kind: "none" } | { kind: "target"; target: T } | { kind: "ambiguous"; candidates: T[] };

/** Euclidean distance from a point to a shape; 0 inside the shape. */
export function distanceToShape(point: Point, shape: HitShape): number {
  if (shape.kind === "circle") {
    return Math.max(0, Math.hypot(point.x - shape.cx, point.y - shape.cy) - shape.r);
  }
  const dx = Math.max(shape.x - point.x, 0, point.x - (shape.x + shape.width));
  const dy = Math.max(shape.y - point.y, 0, point.y - (shape.y + shape.height));
  return Math.hypot(dx, dy);
}

function shapeArea(shape: HitShape | undefined): number {
  if (!shape) return Number.POSITIVE_INFINITY;
  return shape.kind === "circle" ? Math.PI * shape.r * shape.r : shape.width * shape.height;
}

interface Measured<T extends HitTarget> {
  target: T;
  distancePx: number;
  area: number;
}

function measure<T extends HitTarget>(
  point: Point,
  targets: readonly T[],
  pxPerUnit: number,
): Measured<T>[] {
  return targets
    .filter((target) => target.shapes.length > 0)
    .map((target) => ({
      target,
      distancePx:
        Math.min(...target.shapes.map((shape) => distanceToShape(point, shape))) * pxPerUnit,
      area: shapeArea(target.shapes[0]),
    }));
}

function byDistanceThenSize<T extends HitTarget>(a: Measured<T>, b: Measured<T>): number {
  return a.distancePx - b.distancePx || a.area - b.area;
}

/** Keep the closest entry per click key: several parts may open the same entity. */
function uniqueByKey<T extends HitTarget>(entries: Measured<T>[]): Measured<T>[] {
  const seen = new Set<string>();
  return entries.filter(({ target }) => {
    if (seen.has(target.key)) return false;
    seen.add(target.key);
    return true;
  });
}

/**
 * Decide what a touch at `point` (diagram units) means.
 *
 * @param pxPerUnit CSS pixels per diagram unit at the current size.
 */
export function resolveTouchTarget<T extends HitTarget>(
  point: Point,
  targets: readonly T[],
  pxPerUnit: number,
  options: TouchResolveOptions = DEFAULT_TOUCH_OPTIONS,
): TouchResolution<T> {
  if (!Number.isFinite(pxPerUnit) || pxPerUnit <= 0) return { kind: "none" };

  const measured = measure(point, targets, pxPerUnit).sort(byDistanceThenSize);
  const near = measured.filter((entry) => entry.distancePx <= options.radiusPx);
  const specific = uniqueByKey(near.filter((entry) => !entry.target.container));

  if (specific.length === 0) {
    const container = near[0];
    return container ? { kind: "target", target: container.target } : { kind: "none" };
  }

  const exactHits = specific.filter(({ target }) =>
    target.exact?.some((shape) => distanceToShape(point, shape) === 0),
  );
  const [exact] = exactHits;
  if (exact && exactHits.length === 1) return { kind: "target", target: exact.target };

  const [best, second] = specific;
  if (!best) return { kind: "none" };
  const requiredMargin = best.distancePx === 0 ? options.ambiguityPx / 2 : options.ambiguityPx;
  if (!second || second.distancePx - best.distancePx >= requiredMargin) {
    return { kind: "target", target: best.target };
  }

  return {
    kind: "ambiguous",
    candidates: specific.slice(0, Math.max(2, options.maxCandidates)).map((entry) => entry.target),
  };
}

/** Minimal affine matrix, compatible with `SVGMatrix` / `DOMMatrix`. */
export interface AffineMatrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** Map a client (viewport) coordinate into the SVG user space of `matrix`. */
export function clientToDiagram(matrix: AffineMatrix, clientX: number, clientY: number): Point {
  const det = matrix.a * matrix.d - matrix.b * matrix.c;
  if (!det) return { x: Number.NaN, y: Number.NaN };
  const x = clientX - matrix.e;
  const y = clientY - matrix.f;
  return {
    x: (matrix.d * x - matrix.c * y) / det,
    y: (matrix.a * y - matrix.b * x) / det,
  };
}

/** CSS pixels per diagram unit for a screen transformation matrix. */
export function pixelsPerUnit(matrix: AffineMatrix): number {
  return Math.sqrt(Math.abs(matrix.a * matrix.d - matrix.b * matrix.c));
}

function numberAttribute(element: Element, name: string): number {
  return Number.parseFloat(element.getAttribute(name) ?? "");
}

function ringShape(ring: Element | null): HitShape | undefined {
  if (!ring) return undefined;
  if (ring.localName === "circle") {
    const shape: HitShape = {
      kind: "circle",
      cx: numberAttribute(ring, "cx"),
      cy: numberAttribute(ring, "cy"),
      r: numberAttribute(ring, "r"),
    };
    return [shape.cx, shape.cy, shape.r].every(Number.isFinite) ? shape : undefined;
  }
  if (ring.localName === "rect") {
    const shape: HitShape = {
      kind: "rect",
      x: numberAttribute(ring, "x"),
      y: numberAttribute(ring, "y"),
      width: numberAttribute(ring, "width"),
      height: numberAttribute(ring, "height"),
    };
    return [shape.x, shape.y, shape.width, shape.height].every(Number.isFinite) ? shape : undefined;
  }
  return undefined;
}

function textShapes(group: Element): HitShape[] {
  const shapes: HitShape[] = [];
  for (const text of Array.from(group.querySelectorAll("text"))) {
    const measurable = text as unknown as { getBBox?: () => DOMRect };
    if (typeof measurable.getBBox !== "function") continue;
    try {
      const box = measurable.getBBox();
      if (box.width > 0 && box.height > 0) {
        shapes.push({ kind: "rect", x: box.x, y: box.y, width: box.width, height: box.height });
      }
    } catch {
      // Text that is not rendered (for example display:none) cannot be measured.
    }
  }
  return shapes;
}

export interface DiagramHitTarget extends HitTarget {
  element: SVGElement;
}

/**
 * Read the clickable parts from the rendered diagram. Each part contributes its
 * focus ring plus the boxes of its visible labels, so tapping a label such as
 * "12.9 L/min" counts as tapping the flow meter.
 *
 * A part may mark a tighter `.hit-core` shape (a sensor's dot). When its labels
 * can be measured, the core replaces the generous focus ring, which would
 * otherwise reach over neighbouring parts in the dense hydraulic column.
 */
export function collectDiagramHitTargets(svg: Element): DiagramHitTarget[] {
  const targets: DiagramHitTarget[] = [];
  for (const element of Array.from(svg.querySelectorAll<SVGElement>("[data-hit-key]"))) {
    const key = element.getAttribute("data-hit-key");
    if (!key) continue;
    const texts = textShapes(element);
    const core =
      texts.length > 0 ? ringShape(element.querySelector(":scope > .hit-core")) : undefined;
    const main = core ?? ringShape(element.querySelector(":scope > .focus-ring"));
    const shapes = [...(main ? [main] : []), ...texts];
    if (shapes.length === 0) continue;
    const exact = [...(core ? [core] : []), ...texts];
    targets.push({
      key,
      label: element.getAttribute("aria-label") ?? key,
      container: element.hasAttribute("data-hit-container"),
      shapes,
      ...(exact.length > 0 ? { exact } : {}),
      element,
    });
  }
  return targets;
}
