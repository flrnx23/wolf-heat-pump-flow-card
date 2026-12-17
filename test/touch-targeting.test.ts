import { describe, expect, it } from "vitest";

import {
  clientToDiagram,
  collectDiagramHitTargets,
  distanceToShape,
  pixelsPerUnit,
  resolveTouchTarget,
  type HitTarget,
} from "../src/touch-targeting";

const circle = (
  key: string,
  cx: number,
  cy: number,
  r: number,
  extra: Partial<HitTarget> = {},
): HitTarget => ({
  key,
  label: key,
  container: false,
  shapes: [{ kind: "circle", cx, cy, r }],
  ...extra,
});

const rect = (
  key: string,
  x: number,
  y: number,
  width: number,
  height: number,
  extra: Partial<HitTarget> = {},
): HitTarget => ({
  key,
  label: key,
  container: false,
  shapes: [{ kind: "rect", x, y, width, height }],
  ...extra,
});

/** Phone-like scale: a 930-unit drawing on a ~370 px wide card. */
const PHONE = 0.4;

describe("distanceToShape", () => {
  it("is zero inside and euclidean outside", () => {
    expect(distanceToShape({ x: 5, y: 5 }, { kind: "circle", cx: 0, cy: 0, r: 10 })).toBe(0);
    expect(distanceToShape({ x: 0, y: 20 }, { kind: "circle", cx: 0, cy: 0, r: 10 })).toBe(10);
    const box = { kind: "rect", x: 0, y: 0, width: 10, height: 10 } as const;
    expect(distanceToShape({ x: 5, y: 5 }, box)).toBe(0);
    expect(distanceToShape({ x: 13, y: 14 }, box)).toBe(5);
    expect(distanceToShape({ x: -3, y: 5 }, box)).toBe(3);
  });
});

describe("resolveTouchTarget", () => {
  const heater = rect("auxiliaryHeater", 405, 266, 50, 50);
  const flowMeter = circle("flowRate", 430, 338, 22);
  const sensorDot = circle("heatPumpSupplyTemperature", 430, 360, 10);
  const valve = circle("diverterValve", 430, 410, 32);
  const column = [heater, flowMeter, sensorDot, valve];

  it("opens a part that is clearly nearest", () => {
    expect(resolveTouchTarget({ x: 430, y: 291 }, column, PHONE)).toEqual({
      kind: "target",
      target: heater,
    });
    expect(resolveTouchTarget({ x: 430, y: 412 }, column, PHONE)).toEqual({
      kind: "target",
      target: valve,
    });
  });

  it("lets a tap right on an icon win against a neighbour a few pixels away", () => {
    // The flow-meter centre is 12 units (4.8 px) from the sensor dot.
    expect(resolveTouchTarget({ x: 430, y: 338 }, column, PHONE)).toEqual({
      kind: "target",
      target: flowMeter,
    });
  });

  it("offers a choice when the finger lands between equally close parts", () => {
    const result = resolveTouchTarget({ x: 430, y: 356 }, column, PHONE);
    expect(result.kind).toBe("ambiguous");
    if (result.kind !== "ambiguous") return;
    expect(result.candidates.map(({ key }) => key)).toEqual(
      expect.arrayContaining(["heatPumpSupplyTemperature", "flowRate"]),
    );
    expect(result.candidates.length).toBeLessThanOrEqual(3);
  });

  it("ignores parts beyond the finger radius", () => {
    expect(resolveTouchTarget({ x: 100, y: 100 }, column, PHONE)).toEqual({ kind: "none" });
  });

  it("uses large containers only when nothing more specific is near", () => {
    const tank = rect("dhwTemperature", 43, 307, 205, 251, { container: true });
    const target = rect("dhwTargetTemperature", 85, 521, 120, 30);
    const parts = [tank, target];

    expect(resolveTouchTarget({ x: 145, y: 536 }, parts, PHONE)).toEqual({
      kind: "target",
      target,
    });
    expect(resolveTouchTarget({ x: 145, y: 420 }, parts, PHONE)).toEqual({
      kind: "target",
      target: tank,
    });
  });

  it("treats several parts that open the same entity as one", () => {
    const reading = rect("heatingSupplyTemperature", 616, 348, 116, 50);
    const duplicate = rect("heatingSupplyTemperature", 600, 340, 140, 70);
    expect(resolveTouchTarget({ x: 700, y: 370 }, [reading, duplicate], PHONE)).toMatchObject({
      kind: "target",
      target: { key: "heatingSupplyTemperature" },
    });
  });

  it("needs a valid scale", () => {
    expect(resolveTouchTarget({ x: 430, y: 291 }, column, 0)).toEqual({ kind: "none" });
  });
});

describe("screen to diagram mapping", () => {
  it("inverts a scaled and translated screen matrix", () => {
    const matrix = { a: 0.4, b: 0, c: 0, d: 0.4, e: 10, f: 20 };
    expect(clientToDiagram(matrix, 10 + 430 * 0.4, 20 + 338 * 0.4)).toEqual({
      x: expect.closeTo(430, 6),
      y: expect.closeTo(338, 6),
    });
    expect(pixelsPerUnit(matrix)).toBeCloseTo(0.4, 6);
  });
});

describe("exact hits", () => {
  const flowMeter: HitTarget = {
    key: "flowRate",
    label: "Durchfluss",
    container: false,
    shapes: [{ kind: "circle", cx: 430, cy: 338, r: 22 }],
  };
  const reading: HitTarget = {
    key: "heatPumpSupplyTemperature",
    label: "Kessel/Vorlauf",
    container: false,
    shapes: [{ kind: "circle", cx: 430, cy: 360, r: 10 }],
    exact: [{ kind: "circle", cx: 430, cy: 360, r: 10 }],
  };

  it("lets a tap on a part's own dot beat a neighbour's overlapping ring", () => {
    expect(resolveTouchTarget({ x: 430, y: 358 }, [flowMeter, reading], 1.2)).toMatchObject({
      kind: "target",
      target: { key: "heatPumpSupplyTemperature" },
    });
  });

  it("still asks when the finger is only near both parts", () => {
    expect(resolveTouchTarget({ x: 445, y: 352 }, [flowMeter, reading], 0.4)).toMatchObject({
      kind: "ambiguous",
    });
  });
});

describe("collectDiagramHitTargets", () => {
  it("reads keys, labels and focus-ring geometry from the rendered diagram", () => {
    const host = document.createElement("div");
    host.innerHTML = `
      <svg viewBox="0 0 930 720">
        <g data-hit-key="flowRate" aria-label="Durchfluss: 12.9 L/min">
          <circle class="focus-ring" cx="430" cy="338" r="22"></circle>
        </g>
        <g data-hit-key="dhwTemperature" data-hit-container aria-label="Warmwasser: 50 °C">
          <rect class="focus-ring" x="43" y="307" width="205" height="251"></rect>
        </g>
        <g data-hit-key="heatPumpSupplyTemperature" aria-label="Kessel/Vorlauf: 36 °C">
          <rect class="focus-ring" x="326" y="338" width="116" height="50"></rect>
          <circle class="sensor-dot hit-core" cx="430" cy="360" r="10"></circle>
        </g>
        <g aria-label="not clickable"><circle class="focus-ring" cx="1" cy="1" r="1"></circle></g>
      </svg>`;

    const targets = collectDiagramHitTargets(host.querySelector("svg") as Element);
    expect(targets.map(({ key, label, container }) => ({ key, label, container }))).toEqual([
      { key: "flowRate", label: "Durchfluss: 12.9 L/min", container: false },
      { key: "dhwTemperature", label: "Warmwasser: 50 °C", container: true },
      { key: "heatPumpSupplyTemperature", label: "Kessel/Vorlauf: 36 °C", container: false },
    ]);
    expect(targets[0]?.shapes[0]).toEqual({ kind: "circle", cx: 430, cy: 338, r: 22 });
    // Without measurable labels the sensor keeps its full focus ring.
    expect(targets[2]?.shapes[0]).toEqual({
      kind: "rect",
      x: 326,
      y: 338,
      width: 116,
      height: 50,
    });
  });

  it("uses a sensor's dot and its measured labels once text can be measured", () => {
    const host = document.createElement("div");
    host.innerHTML = `
      <svg viewBox="0 0 930 720">
        <g data-hit-key="heatPumpSupplyTemperature" aria-label="Kessel/Vorlauf: 36 °C">
          <rect class="focus-ring" x="310" y="336" width="132" height="52"></rect>
          <circle class="sensor-dot hit-core" cx="430" cy="360" r="10"></circle>
          <text class="sensor-code">Kessel/Vorlauf</text>
          <text class="sensor-value">36.4 °C</text>
        </g>
        <g data-hit-key="flowRate" aria-label="Durchfluss: 12.9 L/min">
          <circle class="focus-ring" cx="430" cy="338" r="22"></circle>
          <text class="micro-label">12.9 L/min</text>
        </g>
      </svg>`;
    const boxes = [
      { x: 313, y: 341, width: 102, height: 15 },
      { x: 345, y: 362, width: 70, height: 21 },
      { x: 455, y: 330, width: 60, height: 14 },
    ];
    Array.from(host.querySelectorAll("text")).forEach((text, index) => {
      const box = boxes[index];
      Object.defineProperty(text, "getBBox", {
        value: () => new DOMRect(box?.x, box?.y, box?.width, box?.height),
      });
    });

    const targets = collectDiagramHitTargets(host.querySelector("svg") as Element);
    const [sensor, flow] = targets;
    // The dot replaces the wide ring, which would otherwise cover the flow meter.
    expect(sensor?.shapes).toEqual([
      { kind: "circle", cx: 430, cy: 360, r: 10 },
      { kind: "rect", x: 313, y: 341, width: 102, height: 15 },
      { kind: "rect", x: 345, y: 362, width: 70, height: 21 },
    ]);
    expect(sensor?.exact).toEqual(sensor?.shapes);
    // Parts without a dot keep their ring and gain their label.
    expect(flow?.shapes).toEqual([
      { kind: "circle", cx: 430, cy: 338, r: 22 },
      { kind: "rect", x: 455, y: 330, width: 60, height: 14 },
    ]);
    // Tapping the flow meter's label opens the flow meter, not the reading below.
    expect(resolveTouchTarget({ x: 480, y: 337 }, targets, 0.4)).toMatchObject({
      kind: "target",
      target: { key: "flowRate" },
    });
  });
});
