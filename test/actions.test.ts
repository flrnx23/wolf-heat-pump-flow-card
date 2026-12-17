import { describe, expect, it } from "vitest";

import { isActionUsable, resolveEffectiveAction, resolvePartAction } from "../src/actions";
import { normalizeConfig } from "../src/config";
import { resolveCardState } from "../src/state-resolver";
import { WOLF_CARD_TYPE } from "../src/types";

describe("part actions", () => {
  it("prefers a part's own action over the card-wide one and the default", () => {
    const config = normalizeConfig({
      type: WOLF_CARD_TYPE,
      tap_action: { action: "navigate", navigation_path: "/energy" },
      actions: {
        fan: { tap_action: { action: "toggle" } },
        compressor: { hold_action: { action: "more-info" } },
      },
    });
    expect(resolvePartAction(config, "fan", "tap")).toEqual({ action: "toggle" });
    expect(resolvePartAction(config, "compressor", "tap")).toEqual({
      action: "navigate",
      navigation_path: "/energy",
    });
    expect(resolvePartAction(config, "compressor", "hold")).toEqual({ action: "more-info" });
    expect(resolvePartAction(config, "fan", "hold")).toEqual({ action: "none" });
    expect(resolvePartAction(normalizeConfig({ type: WOLF_CARD_TYPE }), "fan", "tap")).toEqual({
      action: "more-info",
    });
  });

  it("drops malformed actions and unknown roles", () => {
    const config = normalizeConfig({
      type: WOLF_CARD_TYPE,
      tap_action: { action: "  " } as never,
      hold_action: "toggle" as never,
      actions: {
        fan: { tap_action: { action: " toggle " } },
        boiler: { tap_action: { action: "toggle" } },
        compressor: "toggle",
      } as never,
    });
    expect(config.tap_action).toBeUndefined();
    expect(config.hold_action).toBeUndefined();
    expect(config.actions).toEqual({ fan: { tap_action: { action: "toggle" } } });
  });

  it("replaces toggles of read-only entities by the default action", () => {
    const config = normalizeConfig({
      type: WOLF_CARD_TYPE,
      entities: { compressor: "sensor.compressor", fan: "switch.fan" },
      tap_action: { action: "toggle" },
      hold_action: { action: "toggle" },
      actions: { primary_pump: { tap_action: { action: "toggle", entity: "switch.pump" } } },
    });
    expect(resolveEffectiveAction(config, "compressor", "tap")).toEqual({ action: "more-info" });
    expect(resolveEffectiveAction(config, "compressor", "hold")).toEqual({ action: "none" });
    expect(resolveEffectiveAction(config, "fan", "tap")).toEqual({ action: "toggle" });
    expect(resolveEffectiveAction(config, "primary_pump", "tap")).toEqual({
      action: "toggle",
      entity: "switch.pump",
    });
  });

  it("only treats actions as usable when they have something to act on", () => {
    expect(isActionUsable({ action: "none" }, "sensor.a")).toBe(false);
    expect(isActionUsable({ action: "more-info" }, undefined)).toBe(false);
    expect(isActionUsable({ action: "more-info", entity: "sensor.b" }, undefined)).toBe(true);
    expect(isActionUsable({ action: "toggle" }, "switch.a")).toBe(true);
    expect(isActionUsable({ action: "navigate" }, "sensor.a")).toBe(false);
    expect(isActionUsable({ action: "navigate", navigation_path: "/x" }, undefined)).toBe(true);
    expect(isActionUsable({ action: "url", url_path: "https://example.org" }, undefined)).toBe(
      true,
    );
    expect(isActionUsable({ action: "perform-action" }, undefined)).toBe(false);
    expect(
      isActionUsable({ action: "perform-action", perform_action: "light.turn_on" }, undefined),
    ).toBe(true);
    expect(isActionUsable({ action: "call-service", service: "light.turn_on" }, undefined)).toBe(
      true,
    );
    expect(isActionUsable({ action: "assist" }, undefined)).toBe(true);
  });
});

describe("fault details", () => {
  const state = (fault: string, message?: string) =>
    resolveCardState(
      {
        states: {
          "sensor.fault": { state: fault, attributes: {} },
          ...(message ? { "sensor.message": { state: message, attributes: {} } } : {}),
        },
      },
      {
        type: WOLF_CARD_TYPE,
        entities: { fault: "sensor.fault", fault_message: "sensor.message" },
      },
    );

  it("reports a numeric code and the message text", () => {
    expect(state("42", "Hochdruck")).toMatchObject({
      faultActive: true,
      faultCode: "42",
      faultMessage: "Hochdruck",
    });
  });

  it("has no code for plain on/off faults or a cleared code", () => {
    expect(state("on").faultCode).toBeUndefined();
    expect(state("on").faultActive).toBe(true);
    expect(state("0")).toMatchObject({ faultActive: false });
    expect(state("0").faultCode).toBeUndefined();
    expect(state("off", "unavailable").faultMessage).toBeUndefined();
  });
});
