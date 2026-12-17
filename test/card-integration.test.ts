import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type {
  ConfigFormControlSchema,
  ConfigFormExpandableSchema,
  ConfigFormSchema,
} from "../src/config-form";
import { currentLanguage, localize, normalizeLanguage } from "../src/localize";
import {
  ENTITY_KEYS,
  WOLF_CARD_TAG,
  WOLF_CARD_TYPE,
  type HassEntity,
  type HomeAssistantLike,
  type WolfHeatPumpFlowCardConfig,
} from "../src/types";
import type { WolfHeatPumpFlowCard } from "../src/wolf-heat-pump-flow-card";

let CardClass: typeof WolfHeatPumpFlowCard;

const isExpandable = (field: ConfigFormSchema): field is ConfigFormExpandableSchema =>
  "type" in field && field.type === "expandable";

const isControl = (field: ConfigFormSchema): field is ConfigFormControlSchema =>
  !isExpandable(field);

function hass(
  states: Record<string, HassEntity> = {},
  language?: string,
): HomeAssistantLike & { language?: string; locale?: { language?: string } } {
  return language ? { states, language, locale: { language } } : { states };
}

async function mountCard(
  config?: WolfHeatPumpFlowCardConfig,
  homeAssistant?: HomeAssistantLike,
): Promise<WolfHeatPumpFlowCard> {
  const card = document.createElement(WOLF_CARD_TAG) as WolfHeatPumpFlowCard;
  if (config) card.setConfig(config);
  if (homeAssistant) card.hass = homeAssistant;
  document.body.append(card);
  await card.updateComplete;
  return card;
}

/** Make the diagram report a phone-like screen scale (happy-dom has no layout). */
function stubScreenMatrix(card: WolfHeatPumpFlowCard, scale = 0.4): SVGSVGElement {
  const svg = card.shadowRoot?.querySelector<SVGSVGElement>("svg.flow-diagram");
  if (!svg) throw new Error("diagram missing");
  Object.defineProperty(svg, "getScreenCTM", {
    configurable: true,
    value: () => ({ a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 }),
  });
  return svg;
}

/** A finger tap at diagram coordinates, delivered to `target`. */
function touchTap(target: Element, x: number, y: number, scale = 0.4): void {
  const init = { bubbles: true, composed: true, clientX: x * scale, clientY: y * scale };
  target.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerType: "touch" }));
  target.dispatchEvent(new MouseEvent("click", init));
}

beforeAll(async () => {
  window.customCards = [];
  const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
  const module = await import("../src/wolf-heat-pump-flow-card");
  CardClass = module.WolfHeatPumpFlowCard;
  info.mockRestore();
});

afterEach(() => {
  document.body.replaceChildren();
});

describe("Home Assistant card registration", () => {
  it("registers the custom element and card-picker metadata", () => {
    expect(customElements.get(WOLF_CARD_TAG)).toBe(CardClass);

    const registrations = window.customCards?.filter(({ type }) => type === WOLF_CARD_TAG);
    expect(registrations).toHaveLength(1);
    expect(registrations?.[0]).toMatchObject({
      type: WOLF_CARD_TAG,
      name: "WOLF Heat Pump Flow Card",
      preview: true,
    });
    expect(registrations?.[0]).not.toHaveProperty("documentationURL");
    expect(registrations?.[0]).not.toHaveProperty("getEntitySuggestion");
  });
});

describe("native Home Assistant config form", () => {
  it("returns a type-less, independent default stub", () => {
    const first = CardClass.getStubConfig();
    const second = CardClass.getStubConfig();

    expect(first).not.toHaveProperty("type");
    expect(first).toMatchObject({
      title: localize("card.title", currentLanguage()),
      animations: true,
      temperature_coloring: false,
      show_legend: true,
      label_mode: "friendly",
      layout: "auto",
      flow_rate_threshold: 0.1,
      entities: {},
    });
    expect(first).not.toBe(second);
    expect(first.entities).not.toBe(second.entities);
  });

  it("exposes every supported entity exactly once through native selectors", () => {
    const form = CardClass.getConfigForm();
    expect(form.schema.map(({ name }) => name)).toEqual([
      "title",
      "language",
      "entities",
      "pressure_limits",
      "interactions",
      "display",
    ]);
    expect(form.computeLabel).toEqual(expect.any(Function));
    expect(form.computeHelper).toEqual(expect.any(Function));
    expect(form.assertConfig).toEqual(expect.any(Function));

    const entities = form.schema.find(({ name }) => name === "entities");
    expect(entities && isExpandable(entities)).toBe(true);
    if (!entities || !isExpandable(entities)) throw new Error("Missing entities section");

    expect(entities).toMatchObject({
      type: "expandable",
      expanded: true,
    });
    const groups = entities.schema.filter(isExpandable);
    expect(groups.map(({ name }) => name)).toEqual([
      "temperatures",
      "hydraulics",
      "components",
      "status",
      "performance",
    ]);
    expect(groups.every(({ flatten }) => flatten === true)).toBe(true);

    const controls = groups.flatMap(({ schema }) => schema.filter(isControl));
    expect(controls.map(({ name }) => name).sort()).toEqual([...ENTITY_KEYS].sort());
    expect(new Set(controls.map(({ name }) => name)).size).toBe(ENTITY_KEYS.length);

    const compressor = controls.find(({ name }) => name === "compressor");
    const outdoor = controls.find(({ name }) => name === "outdoor_temperature");
    expect(compressor?.selector).toEqual({
      entity: {
        multiple: false,
        filter: { domain: ["sensor", "binary_sensor", "input_boolean"] },
      },
    });
    expect(outdoor?.selector).toEqual({
      entity: {
        multiple: false,
        filter: { domain: ["sensor", "number", "input_number"] },
      },
    });
    expect(form.computeLabel(compressor as ConfigFormControlSchema)).toBeTruthy();
    expect(form.computeHelper(compressor as ConfigFormControlSchema)).toBeTruthy();
  });

  it("offers an exact German and English language dropdown", () => {
    const formLanguage = currentLanguage();
    const form = CardClass.getConfigForm();
    const language = form.schema.find(({ name }) => name === "language");
    expect(language && isControl(language)).toBe(true);
    if (!language || !isControl(language)) throw new Error("Missing language selector");

    expect(language).toEqual({
      name: "language",
      default: normalizeLanguage(formLanguage),
      selector: {
        select: {
          mode: "dropdown",
          options: [
            { value: "de", label: localize("editor.language.de", formLanguage) },
            { value: "en", label: localize("editor.language.en", formLanguage) },
          ],
        },
      },
    });
    expect(form.computeLabel(language)).toBe(localize("editor.language", formLanguage));
  });

  it("contains native controls for all requested display settings", () => {
    const form = CardClass.getConfigForm();
    const display = form.schema.find(({ name }) => name === "display");
    expect(display && isExpandable(display)).toBe(true);
    if (!display || !isExpandable(display)) throw new Error("Missing display section");

    const controls = display.schema.filter(isControl);
    expect(controls.map(({ name }) => name)).toEqual([
      "animations",
      "temperature_coloring",
      "show_legend",
      "show_fullscreen_button",
      "label_mode",
      "layout",
      "flow_rate_threshold",
      "hidden_metrics",
    ]);
    const hidden = controls.find(({ name }) => name === "hidden_metrics");
    if (!hidden || !("select" in hidden.selector)) throw new Error("Missing tile selector");
    expect(hidden.selector.select.multiple).toBe(true);
    expect(hidden.selector.select.options.map(({ value }) => value)).toContain("spf");
    expect(controls.find(({ name }) => name === "animations")?.selector).toEqual({
      boolean: {},
    });
    expect(controls.find(({ name }) => name === "show_legend")?.selector).toEqual({
      boolean: {},
    });
    expect(controls.find(({ name }) => name === "label_mode")?.default).toBe("friendly");
    const layout = controls.find(({ name }) => name === "layout");
    if (!layout || !("select" in layout.selector)) throw new Error("Missing layout selector");
    expect(layout.selector.select.options.map(({ value }) => value)).toEqual(["auto", "wide"]);
    expect(controls.find(({ name }) => name === "flow_rate_threshold")?.selector).toEqual({
      number: {
        min: 0,
        max: 100,
        step: 0.1,
        mode: "box",
        unit_of_measurement: "L/min",
      },
    });
  });

  it("offers four optional system-pressure thresholds in the visual editor", () => {
    const form = CardClass.getConfigForm();
    const pressure = form.schema.find(({ name }) => name === "pressure_limits");
    expect(pressure && isExpandable(pressure)).toBe(true);
    if (!pressure || !isExpandable(pressure)) throw new Error("Missing pressure limits section");

    const controls = pressure.schema.filter(isControl);
    expect(controls.map(({ name }) => name)).toEqual([
      "system_pressure_critical_low",
      "system_pressure_warning_low",
      "system_pressure_warning_high",
      "system_pressure_critical_high",
    ]);
    expect(controls.every(({ selector }) => "number" in selector)).toBe(true);
    expect(controls.every((control) => form.computeHelper(control))).toBe(true);
  });

  it("accepts valid config and rejects malformed native-form values", () => {
    const { assertConfig } = CardClass.getConfigForm();
    expect(() =>
      assertConfig({ entities: { compressor: "sensor.demo_compressor" } }),
    ).not.toThrow();
    expect(() => assertConfig({ language: "de" })).not.toThrow();
    expect(() => assertConfig({ language: "en" })).not.toThrow();
    expect(() => assertConfig(null)).toThrow(/object/i);
    expect(() => assertConfig({ entities: [] })).toThrow(/entities/i);
    expect(() => assertConfig({ entities: { compressor: 42 } })).toThrow(/strings/i);
    expect(() => assertConfig({ animations: "yes" })).toThrow(/boolean/i);
    expect(() => assertConfig({ show_legend: "yes" })).toThrow(/boolean/i);
    expect(() => assertConfig({ flow_rate_threshold: "0.1" })).toThrow(/number/i);
    expect(() => assertConfig({ language: "fr" })).toThrow(/language/i);
    expect(() => assertConfig({ system_pressure_warning_low: -1 })).toThrow(/non-negative/i);
    expect(() =>
      assertConfig({ system_pressure_warning_low: 2, system_pressure_warning_high: 1.5 }),
    ).toThrow(/ordered/i);
    expect(() =>
      assertConfig({
        tap_action: { action: "navigate", navigation_path: "/energy" },
        actions: { compressor: { hold_action: { action: "none" } } },
      }),
    ).not.toThrow();
    expect(() => assertConfig({ tap_action: "more-info" })).toThrow(/action object/i);
    expect(() => assertConfig({ hidden_metrics: ["cop_today", "spf"] })).not.toThrow();
    expect(() => assertConfig({ hidden_metrics: "spf" })).toThrow(/list/i);
    expect(() => assertConfig({ hidden_metrics: ["jaz"] })).toThrow(/unknown tile/i);
    expect(() => assertConfig({ actions: [] })).toThrow(/entity roles/i);
    expect(() => assertConfig({ actions: { boiler: {} } })).toThrow(/not a supported/i);
    expect(() => assertConfig({ actions: { fan: { tap_action: {} } } })).toThrow(/action object/i);
  });

  it("offers Home Assistant's action pickers for tap and hold", () => {
    const form = CardClass.getConfigForm();
    const interactions = form.schema.find(({ name }) => name === "interactions");
    if (!interactions || !isExpandable(interactions)) throw new Error("Missing interactions");
    const controls = interactions.schema.filter(isControl);
    expect(controls.map(({ name, selector }) => ({ name, selector }))).toEqual([
      { name: "tap_action", selector: { ui_action: { default_action: "more-info" } } },
      { name: "hold_action", selector: { ui_action: { default_action: "none" } } },
    ]);
    expect(controls.every((control) => form.computeLabel(control))).toBe(true);
    expect(controls.every((control) => form.computeHelper(control))).toBe(true);
  });
});

describe("custom card rendering and interaction", () => {
  it("maps legacy compact configuration to the wide diagram", async () => {
    const legacyConfig = {
      type: WOLF_CARD_TYPE,
      entities: {},
      layout: "compact",
    } as unknown as WolfHeatPumpFlowCardConfig;
    const card = await mountCard(legacyConfig, hass());

    expect(card.shadowRoot?.querySelector("svg.flow-diagram")?.getAttribute("data-layout")).toBe(
      "wide",
    );
    expect(card.shadowRoot?.querySelector("article")?.classList.contains("layout--auto")).toBe(
      true,
    );
  });

  it("renders a stable placeholder before config and hass are available", async () => {
    const card = await mountCard();
    expect(card.shadowRoot?.querySelector("ha-card")).not.toBeNull();
    expect(card.shadowRoot?.textContent).toContain("WOLF Heat Pump Flow Card");
  });

  it("renders the complete diagram with no configured or available entities", async () => {
    const card = await mountCard(
      { type: WOLF_CARD_TYPE, title: "Testanlage", entities: {} },
      hass(),
    );
    const root = card.shadowRoot;
    expect(root?.querySelector("ha-card")).not.toBeNull();
    expect(root?.querySelector("article")?.getAttribute("aria-label")).toBe("Testanlage");
    expect(root?.querySelector("svg[role='group']")).not.toBeNull();
    expect(root?.querySelector("svg[role='group']")?.getAttribute("viewBox")).toBe("0 0 930 720");
    expect(root?.querySelector("svg[role='group']")?.getAttribute("data-layout")).toBe("wide");
    expect(root?.querySelectorAll(".pipe-segment")).toHaveLength(8);
    expect(root?.querySelectorAll(".pipe-segment.is-active")).toHaveLength(0);
    expect(root?.querySelectorAll("[data-value-key]")).toHaveLength(0);
    expect(root?.querySelectorAll(".diagram-component.is-unknown").length).toBeGreaterThan(0);
    expect(root?.querySelectorAll("[role='button']")).toHaveLength(0);
    expect(root?.querySelector(".metrics-grid")).toBeNull();
  });

  it("lets an explicit card language override a conflicting Home Assistant locale", async () => {
    const cases = [
      {
        language: "en" as const,
        homeAssistantLanguage: "de-DE",
        legacyTitle: "WOLF Wärmepumpe",
        expectedTitle: localize("card.title", "en"),
        expectedComponent: "Outdoor unit",
      },
      {
        language: "de" as const,
        homeAssistantLanguage: "en-US",
        legacyTitle: "WOLF heat pump",
        expectedTitle: localize("card.title", "de"),
        expectedComponent: "Außeneinheit",
      },
    ];

    for (const testCase of cases) {
      const card = await mountCard(
        {
          type: WOLF_CARD_TYPE,
          title: testCase.legacyTitle,
          language: testCase.language,
          entities: {},
        },
        hass({}, testCase.homeAssistantLanguage),
      );

      expect(card.shadowRoot?.querySelector("article")?.getAttribute("aria-label")).toBe(
        testCase.expectedTitle,
      );
      expect(card.shadowRoot?.querySelector(".card-title")?.textContent?.trim()).toBe(
        testCase.expectedTitle,
      );
      expect(
        card.shadowRoot?.querySelector(".outdoor-unit .label-friendly")?.textContent?.trim(),
      ).toBe(testCase.expectedComponent);
      card.remove();
    }
  });

  it("follows the Home Assistant locale when no card language is configured", async () => {
    const cases = [
      {
        homeAssistantLanguage: "de-DE",
        expectedTitle: localize("card.title", "de"),
        expectedComponent: "Außeneinheit",
      },
      {
        homeAssistantLanguage: "en-US",
        expectedTitle: localize("card.title", "en"),
        expectedComponent: "Outdoor unit",
      },
    ];

    for (const testCase of cases) {
      const card = await mountCard(
        { type: WOLF_CARD_TYPE, entities: {} },
        hass({}, testCase.homeAssistantLanguage),
      );

      expect(card.shadowRoot?.querySelector("article")?.getAttribute("aria-label")).toBe(
        testCase.expectedTitle,
      );
      expect(
        card.shadowRoot?.querySelector(".outdoor-unit .label-friendly")?.textContent?.trim(),
      ).toBe(testCase.expectedComponent);
      card.remove();
    }
  });

  it("uses friendly labels by default and keeps technical codes secondary in both mode", async () => {
    const friendly = await mountCard({ type: WOLF_CARD_TYPE, entities: {} }, hass());
    const friendlyHeading = friendly.shadowRoot?.querySelector(".outdoor-unit .component-title");
    expect(friendlyHeading?.textContent).toMatch(/Außeneinheit|Outdoor unit/);
    expect(friendlyHeading?.querySelector(".label-code")).toBeNull();
    friendly.remove();

    const both = await mountCard(
      { type: WOLF_CARD_TYPE, entities: {}, label_mode: "both" },
      hass(),
    );
    const bothHeading = both.shadowRoot?.querySelector(".outdoor-unit .component-title");
    expect(bothHeading?.querySelector(".label-friendly")?.textContent).toMatch(
      /Außeneinheit|Outdoor unit/,
    );
    expect(bothHeading?.querySelector(".label-code")?.textContent).toContain("WP");
  });

  it("renders every operating mode with text and a decorative semantic icon", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: { operation_mode: "sensor.demo_operation_mode" },
      },
      hass(),
    );
    const modes = [
      ["Heizen", "heating"],
      ["Warmwasser", "dhw"],
      ["Kühlen", "cooling"],
      ["Abtauen", "defrost"],
      ["Standby", "idle"],
      ["Störung", "fault"],
    ] as const;

    for (const [rawMode, expectedMode] of modes) {
      card.hass = hass({
        "sensor.demo_operation_mode": { state: rawMode, attributes: {} },
      });
      await card.updateComplete;

      const pill = card.shadowRoot?.querySelector<SVGGElement>(".status-pill");
      const visibleText = pill?.querySelector(".status-pill__text")?.textContent?.trim();
      expect(pill?.getAttribute("data-mode")).toBe(expectedMode);
      expect(pill?.getAttribute("role")).toBe("status");
      expect(visibleText).toBeTruthy();
      expect(pill?.getAttribute("aria-label")).toBe(visibleText);
      expect(pill?.querySelectorAll(".status-pill__icon")).toHaveLength(1);
      expect(pill?.querySelector(".status-pill__icon")?.getAttribute("aria-hidden")).toBe("true");
      expect(pill?.querySelector(".status-pill__dot")).toBeNull();
    }
  });

  it("defines subtle pointer hover rings without weakening keyboard focus", () => {
    const css = String(CardClass.styles);
    expect(css).toMatch(/\.diagram-component\.is-clickable:hover\s+\.focus-ring/);
    expect(css).toMatch(/\.pipe-segment\.is-clickable:hover\s+\.pipe-hit/);
    expect(css).toMatch(/\.diagram-component\.is-clickable:focus-visible\s+\.focus-ring/);
    expect(css).toMatch(/\.pipe-segment\.is-clickable:focus-visible\s+\.pipe-hit/);
  });

  it("keeps valves and pumps on straight hydraulic axes", async () => {
    const card = await mountCard({ type: WOLF_CARD_TYPE, entities: {} }, hass());
    const path = (segment: string): string | null | undefined =>
      card.shadowRoot?.querySelector(`[data-segment="${segment}"] .pipe-base`)?.getAttribute("d");

    expect(path("hp-supply")).toBe("M 430 205 V 410");
    expect(path("hp-return")).toBe("M 570 475 V 205");
    expect(path("system-supply")).toBe("M 430 410 V 574 H 720");
    expect(path("heating-supply")).toBe("M 720 574 V 325");
    expect(path("heating-return")).toBe("M 830 325 V 620 H 720");
    expect(card.shadowRoot?.querySelector(".tank-coil-base")?.getAttribute("d")).toContain("H 240");
    expect(card.shadowRoot?.querySelector(".collector-body")?.getAttribute("x")).toBe("616");
    expect(
      card.shadowRoot
        ?.querySelector('[data-segment="system-supply"] .pipe-direction-arrow')
        ?.getAttribute("transform"),
    ).toBe("translate(640 574) rotate(0)");
    expect(
      card.shadowRoot
        ?.querySelector('[data-segment="system-return"] .pipe-direction-arrow')
        ?.getAttribute("transform"),
    ).toBe("translate(640 620) rotate(180)");
    expect(card.shadowRoot?.querySelector(".internal-flow__base")?.getAttribute("d")).toBe(
      "M 720 325 V 222 H 742 V 292 H 764 V 222 H 786 V 292 H 808 V 222 H 830 V 325",
    );
    expect(card.shadowRoot?.querySelectorAll(".emitter-fin")).toHaveLength(6);
    expect(card.shadowRoot?.querySelector(".emitter-heat")).toBeNull();
  });

  it("can hide the supply and return legend independently of other labels", async () => {
    const card = await mountCard(
      { type: WOLF_CARD_TYPE, entities: {}, show_legend: false, label_mode: "both" },
      hass(),
    );

    expect(card.shadowRoot?.querySelector(".flow-legend")).toBeNull();
    expect(card.shadowRoot?.querySelector(".component-title")).not.toBeNull();
  });

  it("shows optional outdoor temperature and simplified outdoor water flow", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          outdoor_temperature: "sensor.demo_outdoor_temperature",
          heat_pump_return_temperature: "sensor.demo_heat_pump_return_temperature",
          operation_mode: "sensor.demo_operation_mode",
          compressor: "sensor.demo_compressor",
        },
      },
      hass({
        "sensor.demo_outdoor_temperature": {
          state: "8.4",
          attributes: { unit_of_measurement: "°C" },
        },
        "sensor.demo_heat_pump_return_temperature": {
          state: "31.6",
          attributes: { unit_of_measurement: "°C" },
        },
        "sensor.demo_operation_mode": { state: "Heizen", attributes: {} },
        "sensor.demo_compressor": { state: "Betrieb", attributes: {} },
      }),
    );

    expect(card.shadowRoot?.querySelectorAll(".outdoor-water.is-active")).toHaveLength(2);
    expect(card.shadowRoot?.querySelectorAll(".fan-blade")).toHaveLength(4);
    expect(card.shadowRoot?.querySelector(".outdoor-status")).toBeNull();
    expect(
      card.shadowRoot?.querySelector('[data-value-key="outdoorTemperature"]')?.textContent,
    ).toContain("8.4 °C");
    const returnValue = card.shadowRoot?.querySelector(
      '[data-value-key="heatPumpReturnTemperature"] .sensor-value',
    );
    expect(returnValue?.getAttribute("x")).toBe("585");
    expect(returnValue?.getAttribute("y")).toBe("244");
    expect(returnValue?.getAttribute("text-anchor")).toBe("start");
  });

  it("shows the optional hot-water target in the tank, clear of the tank reading", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          dhw_temperature: "sensor.demo_dhw_temperature",
          dhw_target_temperature: "sensor.demo_dhw_target_temperature",
        },
      },
      hass({
        "sensor.demo_dhw_temperature": {
          state: "46.1",
          attributes: { unit_of_measurement: "°C" },
        },
        "sensor.demo_dhw_target_temperature": {
          state: "53",
          attributes: { unit_of_measurement: "°C" },
        },
      }),
    );

    const target = card.shadowRoot?.querySelector('[data-value-key="dhwTargetTemperature"]');
    expect(target?.textContent).toMatch(/Soll|Target/);
    expect(target?.textContent).toContain("53 °C");
    expect(target?.querySelector(".sensor-target")?.getAttribute("y")).toBe("541");
    // The chip sits below the coil: the tank's centre and the tank reading stay
    // free, so tapping the middle of the tank opens the tank temperature.
    const ring = target?.querySelector(".focus-ring");
    expect(Number(ring?.getAttribute("y"))).toBeGreaterThan(515);
    const reading = card.shadowRoot?.querySelector(
      '.sensor-reading[data-value-key="dhwTemperature"] .focus-ring',
    );
    const readingBottom =
      Number(reading?.getAttribute("y")) + Number(reading?.getAttribute("height"));
    expect(readingBottom).toBeLessThan(Number(ring?.getAttribute("y")));
    expect(card.shadowRoot?.querySelector(".metrics-grid")).toBeNull();
  });

  it("hides configured measurements while their state is unavailable", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          outdoor_temperature: "sensor.demo_outdoor_temperature",
          system_pressure: "sensor.demo_system_pressure",
        },
      },
      hass({
        "sensor.demo_outdoor_temperature": { state: "unavailable", attributes: {} },
        "sensor.demo_system_pressure": { state: "unknown", attributes: {} },
      }),
    );

    expect(card.shadowRoot?.querySelector('[data-value-key="outdoorTemperature"]')).toBeNull();
    expect(card.shadowRoot?.querySelector(".metrics-grid")).toBeNull();
  });

  it("shows the rounded system pressure in the diagram and the measurement panel", async () => {
    const card = await mountCard(
      { type: WOLF_CARD_TYPE, entities: { system_pressure: "sensor.demo_system_pressure" } },
      hass({
        "sensor.demo_system_pressure": {
          state: "0.191549986600876",
          attributes: { unit_of_measurement: "bar" },
        },
      }),
    );

    expect(
      card.shadowRoot?.querySelector('[data-value-key="systemPressure"] .sensor-value')
        ?.textContent,
    ).toBe("0.19 bar");
    expect(card.shadowRoot?.querySelector(".metric-value")?.textContent).toBe("0.19 bar");
  });

  it("highlights configurable system-pressure warning and critical ranges", async () => {
    const config: WolfHeatPumpFlowCardConfig = {
      type: WOLF_CARD_TYPE,
      entities: { system_pressure: "sensor.demo_system_pressure" },
      system_pressure_critical_low: 1,
      system_pressure_warning_low: 1.5,
      system_pressure_warning_high: 2.2,
      system_pressure_critical_high: 2.5,
    };
    const card = await mountCard(
      config,
      hass({
        "sensor.demo_system_pressure": {
          state: "2.3",
          attributes: { unit_of_measurement: "bar" },
        },
      }),
    );

    expect(
      card.shadowRoot
        ?.querySelector('[data-value-key="systemPressure"]')
        ?.getAttribute("data-pressure-status"),
    ).toBe("warning");
    expect(card.shadowRoot?.querySelector(".metric--warning")?.textContent).toContain("2.3 bar");
    expect(card.shadowRoot?.querySelector(".pressure-reading-surface")).not.toBeNull();
    expect(card.shadowRoot?.querySelector(".pressure-alert-badge")).not.toBeNull();

    card.hass = hass({
      "sensor.demo_system_pressure": {
        state: "2.6",
        attributes: { unit_of_measurement: "bar" },
      },
    });
    await card.updateComplete;

    expect(
      card.shadowRoot
        ?.querySelector('[data-value-key="systemPressure"]')
        ?.getAttribute("data-pressure-status"),
    ).toBe("critical");
    expect(card.shadowRoot?.querySelector(".metric--critical")?.textContent).toContain("2.6 bar");
  });

  it("keeps the selected valve route and inactive heating circuit neutral in standby", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          operation_mode: "sensor.demo_operation_mode",
          flow_rate: "sensor.demo_flow",
          primary_pump: "sensor.demo_primary_pump",
          heating_circuit_pump: "sensor.demo_heating_pump",
          three_way_valve: "sensor.demo_three_way_valve",
        },
      },
      hass({
        "sensor.demo_operation_mode": { state: "Standby", attributes: {} },
        "sensor.demo_flow": { state: "0", attributes: { unit_of_measurement: "L/min" } },
        "sensor.demo_primary_pump": { state: "Aus", attributes: {} },
        "sensor.demo_heating_pump": { state: "Aus", attributes: {} },
        "sensor.demo_three_way_valve": { state: "Heizen", attributes: {} },
      }),
    );

    const root = card.shadowRoot;
    expect(root?.querySelector(".valve-route-selected")).not.toBeNull();
    expect(root?.querySelector(".valve-route-selected.is-flowing")).toBeNull();
    expect(root?.querySelector(".internal-flow.is-active")).toBeNull();
    expect(root?.querySelector(".collector.is-active")).toBeNull();
  });

  it("supports Home Assistant's subscribed states context without a hass property", async () => {
    const unsubscribe = vi.fn();
    const container = document.createElement("div");
    document.body.append(container);
    container.addEventListener("context-request", (event) => {
      const request = event as CustomEvent & {
        context: string;
        subscribe: boolean;
        callback: (states: Record<string, HassEntity>, unsubscribeCallback: () => void) => void;
      };
      expect(request.context).toBe("states");
      expect(request.subscribe).toBe(true);
      request.callback(
        { "sensor.demo_flow": { state: "9.3", attributes: { unit_of_measurement: "L/min" } } },
        unsubscribe,
      );
    });

    const card = document.createElement(WOLF_CARD_TAG) as WolfHeatPumpFlowCard;
    card.setConfig({
      type: WOLF_CARD_TYPE,
      entities: { flow_rate: "sensor.demo_flow" },
    });
    container.append(card);
    await card.updateComplete;

    expect(card.hass).toBeUndefined();
    expect(card.shadowRoot?.textContent).toContain("9.3 L/min");
    card.remove();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("does not mutate a frozen Lovelace config", async () => {
    const entities = Object.freeze({ compressor: "sensor.demo_compressor" });
    const config = Object.freeze({
      type: WOLF_CARD_TYPE,
      entities,
      state_mapping: Object.freeze({ active: Object.freeze(["running"]) }),
    }) as unknown as WolfHeatPumpFlowCardConfig;
    const before = JSON.stringify(config);

    const card = await mountCard(config, hass());
    expect(card.shadowRoot?.querySelector("svg")).not.toBeNull();
    expect(JSON.stringify(config)).toBe(before);
  });

  it("rejects a different custom-card type", async () => {
    const card = await mountCard();
    expect(() =>
      card.setConfig({
        type: "custom:not-this-card",
      } as unknown as WolfHeatPumpFlowCardConfig),
    ).toThrow(WOLF_CARD_TYPE);
  });

  it("dispatches a composed hass-more-info event for an SVG component", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: { compressor: "sensor.demo_compressor" },
      },
      hass({
        "sensor.demo_compressor": { state: "Betrieb", attributes: {} },
      }),
    );
    const events: CustomEvent<{ entityId: string }>[] = [];
    card.addEventListener("hass-more-info", (event) => {
      events.push(event as CustomEvent<{ entityId: string }>);
    });

    const compressor = card.shadowRoot?.querySelector<SVGGElement>("g.compressor");
    expect(compressor).not.toBeNull();
    compressor?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));

    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toEqual({ entityId: "sensor.demo_compressor" });
    expect(events[0]?.bubbles).toBe(true);
    expect(events[0]?.composed).toBe(true);
  });

  it("resolves a touch tap to the nearest part instead of the pipe under the finger", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          fan: "sensor.demo_fan",
          heat_pump_return_temperature: "sensor.demo_return",
        },
      },
      hass({
        "sensor.demo_fan": { state: "on", attributes: {} },
        "sensor.demo_return": { state: "31", attributes: { unit_of_measurement: "°C" } },
      }),
    );
    stubScreenMatrix(card);
    const events: CustomEvent<{ entityId: string }>[] = [];
    card.addEventListener("hass-more-info", (event) => {
      events.push(event as CustomEvent<{ entityId: string }>);
    });

    // The finger lands on the return pipe's hit band, one unit beside the fan.
    const pipe = card.shadowRoot?.querySelector('[data-segment="hp-return"] .pipe-hit');
    expect(pipe).not.toBeNull();
    touchTap(pipe as Element, 470, 122);

    expect(events.map((event) => event.detail.entityId)).toEqual(["sensor.demo_fan"]);
    expect(card.shadowRoot?.querySelector("g.fan")?.classList.contains("is-touch-hit")).toBe(true);
  });

  it("asks which part was meant when a touch is ambiguous", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          flow_rate: "sensor.demo_flow",
          heat_pump_supply_temperature: "sensor.demo_supply",
        },
      },
      hass({
        "sensor.demo_flow": { state: "12.9", attributes: { unit_of_measurement: "L/min" } },
        "sensor.demo_supply": { state: "36.4", attributes: { unit_of_measurement: "°C" } },
      }),
    );
    const svg = stubScreenMatrix(card);
    const listener = vi.fn();
    card.addEventListener("hass-more-info", listener);

    // Between the flow meter and the boiler/supply reading.
    touchTap(svg, 430, 345);
    await card.updateComplete;

    expect(listener).not.toHaveBeenCalled();
    const chooser = card.shadowRoot?.querySelector(".touch-chooser");
    expect(chooser?.getAttribute("role")).toBe("dialog");
    const options = Array.from(
      card.shadowRoot?.querySelectorAll<HTMLButtonElement>(".touch-chooser__option") ?? [],
    );
    expect(options.map((option) => option.dataset.choiceKey).sort()).toEqual([
      "flowRate",
      "heatPumpSupplyTemperature",
    ]);
    const flow = options.find((option) => option.dataset.choiceKey === "flowRate");
    expect(flow?.querySelector(".touch-chooser__value")?.textContent).toContain("12.9");

    flow?.click();
    await card.updateComplete;

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[0].detail).toEqual({ entityId: "sensor.demo_flow" });
    expect(card.shadowRoot?.querySelector(".touch-chooser")).toBeNull();

    touchTap(svg, 430, 345);
    await card.updateComplete;
    expect(card.shadowRoot?.querySelector(".touch-chooser")).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await card.updateComplete;
    expect(card.shadowRoot?.querySelector(".touch-chooser")).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("intercepts only touch clicks, by pointer type or a just-seen touch", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          fan: "sensor.demo_fan",
          heat_pump_return_temperature: "sensor.demo_return",
        },
      },
      hass({
        "sensor.demo_fan": { state: "on", attributes: {} },
        "sensor.demo_return": { state: "31", attributes: { unit_of_measurement: "°C" } },
      }),
    );
    stubScreenMatrix(card);
    const opened: string[] = [];
    card.addEventListener("hass-more-info", (event) => {
      opened.push((event as CustomEvent<{ entityId: string }>).detail.entityId);
    });
    const pipe = card.shadowRoot?.querySelector('[data-segment="hp-return"] .pipe-hit');
    if (!pipe) throw new Error("pipe missing");
    const init = { bubbles: true, composed: true, clientX: 470 * 0.4, clientY: 122 * 0.4 };
    const clickAs = (pointerType: string): void => {
      pipe.dispatchEvent(new PointerEvent("click", { ...init, pointerType }));
    };

    // Mouse, pen and non-pointer clicks keep the pipe's own handler.
    clickAs("mouse");
    clickAs("pen");
    pipe.dispatchEvent(new PointerEvent("pointerdown", { ...init, pointerType: "touch" }));
    clickAs("");
    expect(opened).toEqual(["sensor.demo_return", "sensor.demo_return", "sensor.demo_return"]);

    opened.length = 0;
    clickAs("touch");
    expect(opened).toEqual(["sensor.demo_fan"]);

    // Without a pointer type, only a click right after a touch counts as a tap.
    opened.length = 0;
    const down = new PointerEvent("pointerdown", { ...init, pointerType: "touch" });
    pipe.dispatchEvent(down);
    const late = new MouseEvent("click", init);
    Object.defineProperty(late, "timeStamp", { value: down.timeStamp + 1500 });
    pipe.dispatchEvent(late);
    expect(opened).toEqual(["sensor.demo_return"]);

    // The confirmation ring does not survive the card being detached.
    const fan = card.shadowRoot?.querySelector("g.fan");
    expect(fan?.classList.contains("is-touch-hit")).toBe(true);
    card.remove();
    expect(fan?.classList.contains("is-touch-hit")).toBe(false);
  });

  it("lets a touch that finds no part reach the element under the finger", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: { heating_return_temperature: "sensor.demo_heating_return" },
      },
      hass({ "sensor.demo_heating_return": { state: "unavailable", attributes: {} } }),
    );
    stubScreenMatrix(card);
    const listener = vi.fn();
    card.addEventListener("hass-more-info", listener);
    expect(
      card.shadowRoot?.querySelector('[data-value-key="heatingReturnTemperature"]'),
    ).toBeNull();

    const pipe = card.shadowRoot?.querySelector('[data-segment="heating-return"] .pipe-hit');
    if (!pipe) throw new Error("pipe missing");
    touchTap(pipe, 830, 470);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0]?.[0].detail).toEqual({
      entityId: "sensor.demo_heating_return",
    });
  });

  it("dismisses the chooser without opening a part and hands focus back", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          fan: "sensor.demo_fan",
          flow_rate: "sensor.demo_flow",
          heat_pump_supply_temperature: "sensor.demo_supply",
        },
      },
      hass({
        "sensor.demo_fan": { state: "on", attributes: {} },
        "sensor.demo_flow": { state: "12.9", attributes: { unit_of_measurement: "L/min" } },
        "sensor.demo_supply": { state: "36.4", attributes: { unit_of_measurement: "°C" } },
      }),
    );
    const svg = stubScreenMatrix(card);
    const root = card.shadowRoot;
    const listener = vi.fn();
    card.addEventListener("hass-more-info", listener);
    const openChooser = async (): Promise<void> => {
      touchTap(svg, 430, 345);
      await card.updateComplete;
      expect(root?.querySelector(".touch-chooser")).not.toBeNull();
    };

    await openChooser();
    expect(root?.activeElement).toBe(root?.querySelector(".touch-chooser__option"));

    // Tapping the fan only closes the chooser; the next tap opens the fan.
    touchTap(svg, 470, 122);
    await card.updateComplete;
    expect(root?.querySelector(".touch-chooser")).toBeNull();
    expect(listener).not.toHaveBeenCalled();
    touchTap(svg, 470, 122);
    expect(listener).toHaveBeenCalledTimes(1);

    // A touch elsewhere on the page closes it as well.
    await openChooser();
    document.body.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, composed: true, pointerType: "touch" }),
    );
    await card.updateComplete;
    expect(root?.querySelector(".touch-chooser")).toBeNull();

    // Escape returns focus to the closest candidate instead of the page.
    await openChooser();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await card.updateComplete;
    expect(root?.querySelector(".touch-chooser")).toBeNull();
    expect(["flowRate", "heatPumpSupplyTemperature"]).toContain(
      (root?.activeElement as Element | null | undefined)?.getAttribute("data-hit-key"),
    );
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("keeps the chooser inside a card too short to place it beside the finger", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          flow_rate: "sensor.demo_flow",
          heat_pump_supply_temperature: "sensor.demo_supply",
        },
      },
      hass({
        "sensor.demo_flow": { state: "12.9", attributes: { unit_of_measurement: "L/min" } },
        "sensor.demo_supply": { state: "36.4", attributes: { unit_of_measurement: "°C" } },
      }),
    );
    const svg = stubScreenMatrix(card);
    const shell = card.shadowRoot?.querySelector(".card-shell");
    if (!shell) throw new Error("shell missing");
    let height = 200;
    Object.defineProperty(shell, "getBoundingClientRect", {
      value: () => new DOMRect(0, 0, 360, height),
    });
    const chooserStyle = async (): Promise<string> => {
      touchTap(svg, 430, 345);
      await card.updateComplete;
      const style = card.shadowRoot?.querySelector(".touch-chooser")?.getAttribute("style") ?? "";
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      await card.updateComplete;
      return style;
    };

    // Two entries need 136 px; the tap at y=138 leaves too little room on
    // either side, so the chooser is pulled up until its bottom fits.
    const fitted = await chooserStyle();
    expect(fitted).toContain("top:56px;");
    expect(fitted).not.toContain("max-height");

    // A card shorter than the chooser gets a scrolling chooser.
    height = 120;
    const scrolling = await chooserStyle();
    expect(scrolling).toContain("top:8px;");
    expect(scrolling).toContain("max-height:104px;");
  });

  it("keeps small hydraulic parts above the readings that surround them", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          heat_pump_supply_temperature: "sensor.demo_supply",
          heating_supply_temperature: "sensor.demo_heating_supply",
        },
      },
      hass({
        "sensor.demo_supply": { state: "36.4", attributes: { unit_of_measurement: "°C" } },
        "sensor.demo_heating_supply": {
          state: "35.6",
          attributes: { unit_of_measurement: "°C" },
        },
      }),
    );
    const root = card.shadowRoot;
    const reading = root?.querySelector(
      '.sensor-reading[data-value-key="heatPumpSupplyTemperature"]',
    );
    const heatingReading = root?.querySelector(
      '.sensor-reading[data-value-key="heatingSupplyTemperature"]',
    );
    const follows = (a: Element | null | undefined, b: Element | null | undefined): boolean =>
      Boolean(a && b && a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

    expect(follows(reading, root?.querySelector("g.flow-meter"))).toBe(true);
    expect(follows(reading, root?.querySelector("g.valve"))).toBe(true);
    expect(follows(reading, root?.querySelector("g.heater"))).toBe(true);
    expect(follows(heatingReading, root?.querySelectorAll("g.pump")[1])).toBe(true);
    expect(follows(root?.querySelector(".hydraulic-pipes"), reading)).toBe(true);
  });

  it("sizes the diagram for touch screens and narrow cards", () => {
    const css = String(CardClass.styles);
    // Pipe taps are redundant with the readings and are disabled on touch.
    expect(css).toMatch(
      /@media \(pointer: coarse\) \{\s*\.pipe-segment\.is-clickable \.pipe-hit \{\s*pointer-events: none;/,
    );
    // Narrow rules follow the card width, not the viewport.
    expect(css).toContain("container: wolf-card / inline-size");
    expect(css).toMatch(/@container wolf-card \(max-width: 600px\)/);
    expect(css).toContain("contain-intrinsic-inline-size");
    expect(css).not.toMatch(/@media \(max-width: 520px\)/);
    // "both" keeps its codes in regular dashboard columns; only phones drop them.
    expect(css).toMatch(
      /@container wolf-card \(max-width: 420px\) \{\s*\.label-code:not\(\.label-code--only\) \{\s*display: none;/,
    );
    // No empty letterbox bands and no height cap on short touch (landscape) screens.
    expect(css).not.toMatch(/min-height: (260|300|360)px/);
    expect(css).toMatch(
      /@media \(min-height: 600px\), \(pointer: fine\) \{\s*\.flow-diagram \{\s*max-height/,
    );
    // Hover styling of the tiles only for real pointers; touch gets :active.
    expect(css).toMatch(/@media \(hover: hover\) and \(pointer: fine\) \{\s*button\.metric:hover/);
    expect(css).toContain("button.metric:active");
    expect(css).toMatch(/\.tank-coil,\s*\.flow-legend \{\s*pointer-events: none;/);
  });

  it("renders reversed arrows and tank-coil flow for negative hot-water flow", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          operation_mode: "sensor.demo_operation_mode",
          flow_rate: "sensor.demo_flow",
          primary_pump: "sensor.demo_primary_pump",
          three_way_valve: "sensor.demo_three_way_valve",
        },
      },
      hass({
        "sensor.demo_operation_mode": { state: "Warmwasser", attributes: {} },
        "sensor.demo_flow": { state: "-6.4", attributes: { unit_of_measurement: "L/min" } },
        "sensor.demo_primary_pump": { state: "Ein", attributes: {} },
        "sensor.demo_three_way_valve": { state: "Warmwasser", attributes: {} },
      }),
    );

    const root = card.shadowRoot;
    expect(root?.querySelectorAll(".pipe-segment.is-active.direction--reverse")).toHaveLength(4);
    expect(root?.querySelector(".tank-coil.is-active.direction--reverse")).not.toBeNull();
    expect(root?.querySelector(".valve-route-selected.is-flowing")?.getAttribute("d")).toBe(
      "M 430 389 V 410 H 408",
    );
    expect(
      root
        ?.querySelector(".pipe-segment.is-active.direction--reverse .pipe-direction-arrow")
        ?.getAttribute("transform"),
    ).toContain("rotate(270)");
  });

  it("derives a plausible instantaneous COP from compatible power units", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: {
          electrical_power: "sensor.demo_electrical_power",
          thermal_power: "sensor.demo_thermal_power",
        },
      },
      hass({
        "sensor.demo_electrical_power": {
          state: "1500",
          attributes: { unit_of_measurement: "W" },
        },
        "sensor.demo_thermal_power": {
          state: "6",
          attributes: { unit_of_measurement: "kW" },
        },
      }),
    );

    expect(card.shadowRoot?.textContent).toContain("COP*");
    expect(card.shadowRoot?.textContent).toContain("4.00");
  });

  it("does not dispatch more-info for an unconfigured component", async () => {
    const card = await mountCard({ type: WOLF_CARD_TYPE, entities: {} }, hass());
    const listener = vi.fn();
    card.addEventListener("hass-more-info", listener);

    card.shadowRoot
      ?.querySelector<SVGGElement>("g.fan")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));

    expect(listener).not.toHaveBeenCalled();
  });
});

describe("tap and hold actions", () => {
  const pumpConfig = (
    extra: Partial<WolfHeatPumpFlowCardConfig> = {},
  ): WolfHeatPumpFlowCardConfig => ({
    type: WOLF_CARD_TYPE,
    entities: { compressor: "sensor.demo_compressor", fan: "sensor.demo_fan" },
    ...extra,
  });
  const pumpStates = (): HomeAssistantLike =>
    hass({
      "sensor.demo_compressor": { state: "on", attributes: {} },
      "sensor.demo_fan": { state: "on", attributes: {} },
    });
  const record = (card: WolfHeatPumpFlowCard): { more: string[]; actions: unknown[] } => {
    const seen = { more: [] as string[], actions: [] as unknown[] };
    card.addEventListener("hass-more-info", (event) => {
      seen.more.push((event as CustomEvent<{ entityId: string }>).detail.entityId);
    });
    card.addEventListener("hass-action", (event) => {
      seen.actions.push((event as CustomEvent).detail);
    });
    return seen;
  };
  const press = (target: Element, init: PointerEventInit = {}): void => {
    target.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        composed: true,
        pointerType: "mouse",
        button: 0,
        pointerId: 1,
        ...init,
      }),
    );
  };

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps more-info as the default and hands other actions to Home Assistant", async () => {
    const card = await mountCard(
      pumpConfig({
        tap_action: { action: "navigate", navigation_path: "/energy" },
        actions: { fan: { tap_action: { action: "more-info" } } },
      }),
      pumpStates(),
    );
    const seen = record(card);
    const root = card.shadowRoot;

    root?.querySelector("g.compressor")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    root?.querySelector("g.fan")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(seen.actions).toEqual([
      {
        config: {
          entity: "sensor.demo_compressor",
          tap_action: { action: "navigate", navigation_path: "/energy" },
        },
        action: "tap",
      },
    ]);
    expect(seen.more).toEqual(["sensor.demo_fan"]);
  });

  it("never toggles read-only entities: taps fall back to more-info, holds to nothing", async () => {
    const card = await mountCard(
      pumpConfig({ tap_action: { action: "toggle" }, hold_action: { action: "toggle" } }),
      pumpStates(),
    );
    const seen = record(card);
    const compressor = card.shadowRoot?.querySelector("g.compressor");
    if (!compressor) throw new Error("compressor missing");
    vi.useFakeTimers();

    press(compressor);
    vi.advanceTimersByTime(1000);
    compressor.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, composed: true }));
    compressor.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));

    expect(seen.actions).toEqual([]);
    expect(seen.more).toEqual(["sensor.demo_compressor"]);
  });

  it("makes parts inert whose actions cannot do anything", async () => {
    const card = await mountCard(
      pumpConfig({
        actions: {
          fan: { tap_action: { action: "none" } },
          primary_pump: { tap_action: { action: "navigate", navigation_path: "/pumps" } },
        },
      }),
      pumpStates(),
    );
    const root = card.shadowRoot;
    expect(root?.querySelector("g.fan")?.getAttribute("role")).toBeNull();
    expect(root?.querySelector("g.compressor")?.getAttribute("role")).toBe("button");
    // No entity, but a navigation target: still worth a tap.
    expect(root?.querySelector('[data-hit-key="primaryPump"]')).not.toBeNull();
  });

  it("runs the hold action after a long press and skips the tap that follows", async () => {
    const hold = { action: "navigate", navigation_path: "/history" };
    const card = await mountCard(pumpConfig({ hold_action: hold }), pumpStates());
    const seen = record(card);
    const compressor = card.shadowRoot?.querySelector("g.compressor");
    if (!compressor) throw new Error("compressor missing");
    vi.useFakeTimers();

    press(compressor);
    vi.advanceTimersByTime(499);
    expect(seen.actions).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen.actions).toEqual([
      {
        config: { entity: "sensor.demo_compressor", hold_action: hold },
        action: "hold",
      },
    ]);
    compressor.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, composed: true }));
    compressor.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    expect(seen.more).toEqual([]);

    // A short press is an ordinary tap.
    press(compressor);
    vi.advanceTimersByTime(200);
    compressor.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, composed: true }));
    compressor.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    vi.advanceTimersByTime(1000);
    expect(seen.more).toEqual(["sensor.demo_compressor"]);
    expect(seen.actions).toHaveLength(1);

    // Moving the pointer (scrolling) cancels the hold.
    press(compressor, { clientX: 10, clientY: 10 });
    compressor.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        composed: true,
        pointerId: 1,
        clientX: 10,
        clientY: 40,
      }),
    );
    vi.advanceTimersByTime(1000);
    expect(seen.actions).toHaveLength(1);
  });

  it("resolves a touch hold to the nearest part and supports tiles", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        entities: { fan: "sensor.demo_fan", electrical_power: "sensor.demo_power" },
        hold_action: { action: "more-info", entity: "sensor.history" },
      },
      hass({
        "sensor.demo_fan": { state: "on", attributes: {} },
        "sensor.demo_power": { state: "1.2", attributes: { unit_of_measurement: "kW" } },
      }),
    );
    const svg = stubScreenMatrix(card);
    const seen = record(card);
    vi.useFakeTimers();

    press(svg, { pointerType: "touch", clientX: 470 * 0.4, clientY: 122 * 0.4 });
    vi.advanceTimersByTime(500);
    expect(seen.actions).toEqual([
      {
        config: {
          entity: "sensor.demo_fan",
          hold_action: { action: "more-info", entity: "sensor.history" },
        },
        action: "hold",
      },
    ]);
    expect(card.shadowRoot?.querySelector("g.fan")?.classList.contains("is-touch-hit")).toBe(true);

    const tile = card.shadowRoot?.querySelector(
      'button.metric[data-action-role="electrical_power"]',
    );
    if (!tile) throw new Error("tile missing");
    press(tile, { pointerType: "touch" });
    vi.advanceTimersByTime(500);
    expect(seen.actions).toHaveLength(2);
    expect((seen.actions[1] as { config: { entity: string } }).config.entity).toBe(
      "sensor.demo_power",
    );
  });
});

describe("energy-based performance factors", () => {
  it("shows today's COP and the seasonal factor from energy counters", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        language: "de",
        entities: {
          electrical_energy_today: "sensor.el_today",
          thermal_energy_today: "sensor.th_today",
          electrical_energy_year: "sensor.el_year",
          thermal_energy_year: "sensor.th_year",
        },
      },
      hass({
        "sensor.el_today": { state: "2500", attributes: { unit_of_measurement: "Wh" } },
        "sensor.th_today": { state: "9.5", attributes: { unit_of_measurement: "kWh" } },
        "sensor.el_year": { state: "1.25", attributes: { unit_of_measurement: "MWh" } },
        "sensor.th_year": { state: "5000", attributes: { unit_of_measurement: "kWh" } },
      }),
    );
    const tiles = Array.from(card.shadowRoot?.querySelectorAll(".metric") ?? []).map((tile) => ({
      label: tile.querySelector(".metric-label")?.textContent?.trim(),
      value: tile.querySelector(".metric-value")?.textContent?.trim(),
      title: tile.getAttribute("title"),
    }));
    expect(tiles).toEqual([
      { label: "COP heute", value: "3.80", title: "Wärme: 9.5 kWh · Strom: 2500 Wh" },
      { label: "JAZ", value: "4.00", title: "Wärme: 5000 kWh · Strom: 1.25 MWh" },
    ]);

    const listener = vi.fn();
    card.addEventListener("hass-more-info", listener);
    card.shadowRoot?.querySelector<HTMLButtonElement>("button.metric")?.click();
    expect(listener.mock.calls[0]?.[0].detail).toEqual({ entityId: "sensor.th_today" });
  });

  it("shows a lone counter as energy and a dash without electricity", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        language: "en",
        entities: {
          electrical_energy_today: "sensor.el_today",
          thermal_energy_today: "sensor.th_today",
          thermal_energy_year: "sensor.th_year",
        },
      },
      hass({
        "sensor.el_today": { state: "0", attributes: { unit_of_measurement: "kWh" } },
        "sensor.th_today": { state: "0", attributes: { unit_of_measurement: "kWh" } },
        "sensor.th_year": { state: "4200", attributes: { unit_of_measurement: "kWh" } },
      }),
    );
    const text = Array.from(card.shadowRoot?.querySelectorAll(".metric") ?? []).map((tile) =>
      tile.textContent?.replace(/\s+/g, " ").trim(),
    );
    expect(text).toEqual(["COP today —", "Heat this year 4200 kWh"]);
  });
});

describe("hidden tiles", () => {
  it("leaves out the tiles listed in hidden_metrics", async () => {
    const entities = {
      operation_mode: "sensor.mode",
      electrical_power: "sensor.el_power",
      thermal_power: "sensor.th_power",
      electrical_energy_today: "sensor.el_today",
      thermal_energy_today: "sensor.th_today",
      electrical_energy_year: "sensor.el_year",
      thermal_energy_year: "sensor.th_year",
    };
    const states = hass({
      "sensor.mode": { state: "Heizen", attributes: {} },
      "sensor.el_power": { state: "1", attributes: { unit_of_measurement: "kW" } },
      "sensor.th_power": { state: "4", attributes: { unit_of_measurement: "kW" } },
      "sensor.el_today": { state: "2", attributes: { unit_of_measurement: "kWh" } },
      "sensor.th_today": { state: "8", attributes: { unit_of_measurement: "kWh" } },
      "sensor.el_year": { state: "1000", attributes: { unit_of_measurement: "kWh" } },
      "sensor.th_year": { state: "4000", attributes: { unit_of_measurement: "kWh" } },
    });
    const labels = (card: WolfHeatPumpFlowCard): string[] =>
      Array.from(card.shadowRoot?.querySelectorAll(".metric-label") ?? []).map(
        (label) => label.textContent?.trim() ?? "",
      );

    const all = await mountCard({ type: WOLF_CARD_TYPE, language: "en", entities }, states);
    expect(labels(all)).toEqual([
      "Operating mode",
      "Electrical power",
      "Thermal power",
      "COP*",
      "COP today",
      "SPF",
    ]);

    const trimmed = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        language: "en",
        entities,
        hidden_metrics: ["operation_mode", "cop", "spf"],
      },
      states,
    );
    expect(labels(trimmed)).toEqual(["Electrical power", "Thermal power", "COP today"]);
  });
});

describe("fault banner", () => {
  it("names the fault code or message while a fault is active", async () => {
    const card = await mountCard(
      {
        type: WOLF_CARD_TYPE,
        language: "de",
        entities: { fault: "sensor.fault_code" },
      },
      hass({ "sensor.fault_code": { state: "42", attributes: {} } }),
    );
    const banner = (): Element | null | undefined =>
      card.shadowRoot?.querySelector(".fault-banner-region");
    expect(banner()?.getAttribute("role")).toBe("alert");
    expect(banner()?.textContent?.replace(/\s+/g, " ").trim()).toBe("Störung Code 42");

    card.setConfig({
      type: WOLF_CARD_TYPE,
      language: "de",
      entities: { fault: "sensor.fault_code", fault_message: "sensor.fault_text" },
    });
    card.hass = hass({
      "sensor.fault_code": { state: "42", attributes: {} },
      "sensor.fault_text": { state: "Hochdruckstörung", attributes: {} },
    });
    await card.updateComplete;
    expect(banner()?.textContent).toContain("Hochdruckstörung");
    const listener = vi.fn();
    card.addEventListener("hass-more-info", listener);
    banner()?.querySelector<HTMLButtonElement>("button.fault-banner")?.click();
    expect(listener.mock.calls[0]?.[0].detail).toEqual({ entityId: "sensor.fault_text" });

    card.hass = hass({
      "sensor.fault_code": { state: "0", attributes: {} },
      "sensor.fault_text": { state: "Keine Störung", attributes: {} },
    });
    await card.updateComplete;
    expect(banner()).toBeNull();
  });
});

describe("full-screen view", () => {
  const config = (extra: Partial<WolfHeatPumpFlowCardConfig> = {}): WolfHeatPumpFlowCardConfig => ({
    type: WOLF_CARD_TYPE,
    title: "Wolf",
    language: "en",
    entities: {
      fan: "sensor.demo_fan",
      flow_rate: "sensor.demo_flow",
      heat_pump_supply_temperature: "sensor.demo_supply",
    },
    ...extra,
  });
  const states = (): HomeAssistantLike =>
    hass({
      "sensor.demo_fan": { state: "on", attributes: {} },
      "sensor.demo_flow": { state: "12.9", attributes: { unit_of_measurement: "L/min" } },
      "sensor.demo_supply": { state: "36.4", attributes: { unit_of_measurement: "°C" } },
    });
  const open = async (card: WolfHeatPumpFlowCard): Promise<HTMLDialogElement> => {
    card.shadowRoot?.querySelector<HTMLButtonElement>(".fullscreen-button")?.click();
    await card.updateComplete;
    const dialog = card.shadowRoot?.querySelector<HTMLDialogElement>("dialog.fullscreen-dialog");
    if (!dialog) throw new Error("dialog missing");
    const viewport = dialog.querySelector(".fullscreen-viewport");
    if (viewport) {
      Object.defineProperty(viewport, "getBoundingClientRect", {
        value: () => new DOMRect(0, 0, 400, 300),
      });
    }
    return dialog;
  };
  const transform = (dialog: HTMLDialogElement): string =>
    dialog.querySelector<HTMLElement>(".fullscreen-content")?.style.transform ?? "";
  const pointer = (
    target: Element,
    type: string,
    pointerId: number,
    x: number,
    y: number,
    pointerType = "touch",
  ): void => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        composed: true,
        pointerId,
        pointerType,
        clientX: x,
        clientY: y,
      }),
    );
  };

  it("opens a modal copy of the diagram and closes it again", async () => {
    const card = await mountCard(config(), states());
    const button = card.shadowRoot?.querySelector(".fullscreen-button");
    expect(button?.getAttribute("aria-label")).toBe("Open full screen");
    // The button sits beside the diagram frame, so touch resolution ignores it.
    expect(button?.closest(".flow-diagram-frame")).toBeNull();

    const dialog = await open(card);
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector(".fullscreen-title")?.textContent).toBe("Wolf");
    expect(dialog.querySelector("svg.flow-diagram")).not.toBeNull();
    expect(transform(dialog)).toBe("translate(0px, 0px) scale(1)");

    dialog.querySelector<HTMLButtonElement>(".fullscreen-close")?.click();
    await card.updateComplete;
    expect(dialog.open).toBe(false);
    expect(dialog.querySelector("svg.flow-diagram")).toBeNull();
    expect(card.shadowRoot?.activeElement).toBe(button);
  });

  it("can drop the button", async () => {
    const card = await mountCard(config({ show_fullscreen_button: false }), states());
    expect(card.shadowRoot?.querySelector(".fullscreen-button")).toBeNull();
  });

  it("zooms with the toolbar, the wheel and two fingers", async () => {
    const card = await mountCard(config(), states());
    const dialog = await open(card);
    const viewport = dialog.querySelector(".fullscreen-viewport");
    if (!viewport) throw new Error("viewport missing");

    dialog.querySelector<HTMLButtonElement>('[data-zoom="in"]')?.click();
    expect(transform(dialog)).toBe("translate(-100px, -75px) scale(1.5)");
    dialog.querySelector<HTMLButtonElement>('[data-zoom="reset"]')?.click();
    expect(transform(dialog)).toBe("translate(0px, 0px) scale(1)");

    viewport.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: -500,
        clientX: 0,
        clientY: 0,
      }),
    );
    expect(transform(dialog)).toMatch(/^translate\(0px, 0px\) scale\(2\.71/);
    dialog.querySelector<HTMLButtonElement>('[data-zoom="reset"]')?.click();

    // Fingers 100 px apart move to 200 px apart around the same midpoint.
    pointer(viewport, "pointerdown", 1, 150, 150);
    pointer(viewport, "pointerdown", 2, 250, 150);
    pointer(viewport, "pointermove", 1, 100, 150);
    pointer(viewport, "pointermove", 2, 300, 150);
    expect(transform(dialog)).toBe("translate(-200px, -150px) scale(2)");
    pointer(viewport, "pointerup", 1, 100, 150);
    pointer(viewport, "pointerup", 2, 300, 150);

    // One finger pans the zoomed drawing; the click after a drag taps nothing.
    const listener = vi.fn();
    card.addEventListener("hass-more-info", listener);
    pointer(viewport, "pointerdown", 3, 200, 200);
    pointer(viewport, "pointermove", 3, 250, 220);
    pointer(viewport, "pointerup", 3, 250, 220);
    expect(transform(dialog)).toBe("translate(-150px, -130px) scale(2)");
    const fan = dialog.querySelector("g.fan");
    if (!fan) throw new Error("fan missing");
    fan.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    expect(listener).not.toHaveBeenCalled();

    // A press that stays put is an ordinary tap again.
    pointer(fan, "pointerdown", 4, 300, 100, "mouse");
    pointer(fan, "pointerup", 4, 300, 100, "mouse");
    fan.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("resolves taps in the full-screen diagram and shows its chooser there", async () => {
    const card = await mountCard(config(), states());
    const dialog = await open(card);
    const svg = dialog.querySelector<SVGSVGElement>("svg.flow-diagram");
    if (!svg) throw new Error("diagram missing");
    Object.defineProperty(svg, "getScreenCTM", {
      configurable: true,
      value: () => ({ a: 0.4, b: 0, c: 0, d: 0.4, e: 0, f: 0 }),
    });
    const listener = vi.fn();
    card.addEventListener("hass-more-info", listener);

    touchTap(svg, 470, 122);
    expect(listener.mock.calls[0]?.[0].detail).toEqual({ entityId: "sensor.demo_fan" });

    touchTap(svg, 430, 345);
    await card.updateComplete;
    expect(dialog.querySelector(".touch-chooser")).not.toBeNull();
    expect(card.shadowRoot?.querySelector(".card-shell .touch-chooser")).toBeNull();

    // Escape closes the chooser but keeps the full-screen view.
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    const cancel = new Event("cancel", { cancelable: true });
    dialog.dispatchEvent(cancel);
    await card.updateComplete;
    expect(cancel.defaultPrevented).toBe(true);
    expect(dialog.querySelector(".touch-chooser")).toBeNull();
    expect(dialog.open).toBe(true);
  });
});
