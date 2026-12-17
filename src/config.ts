import {
  ENTITY_KEYS,
  METRIC_IDS,
  WOLF_CARD_TYPE,
  type BinaryStateMapping,
  type CardActionConfig,
  type EntityKey,
  type HeatingCoolingValveMapping,
  type MetricId,
  type OperationModeMapping,
  type PartActionsConfig,
  type PartialMapping,
  type ResolvedStateMappings,
  type SystemPressureLimits,
  type SystemPressureStatus,
  type ResolvedWolfHeatPumpFlowCardConfig,
  type ThreeWayValveMapping,
  type WolfHeatPumpEntities,
  type WolfHeatPumpFlowCardConfig,
} from "./types";
import { currentLanguage, localize } from "./localize";

export const DEFAULT_STATE_MAPPING: BinaryStateMapping = {
  active: ["on", "running", "active", "ein", "1", "true", "betrieb", "läuft"],
  inactive: [
    "off",
    "idle",
    "inactive",
    "aus",
    "0",
    "false",
    "standby",
    "sperrzeit",
    "vorspülen",
    "bereit_keine_ladung",
    "deaktiviert",
  ],
};

export const DEFAULT_OPERATION_MODE_MAPPING: OperationModeMapping = {
  heating: ["heating", "heat", "heizen", "heizbetrieb"],
  dhw: ["dhw", "hot_water", "hot water", "warmwasser", "ww", "ww-nachlauf", "warmwasserpriorität"],
  cooling: ["cooling", "cool", "kühlen", "kuehlen", "kühlbetrieb"],
  defrost: ["defrost", "defrosting", "abtauen", "abtauung"],
  fault: ["fault", "error", "alarm", "störung", "stoerung", "fehler"],
  idle: ["idle", "off", "standby", "aus", "sperrzeit", "bereit_keine_ladung"],
};

export const DEFAULT_THREE_WAY_VALVE_MAPPING: ThreeWayValveMapping = {
  heating: ["heating", "heat", "heizen", "heizung", "hz"],
  dhw: ["dhw", "hot_water", "hot water", "warmwasser", "ww"],
};

export const DEFAULT_HEATING_COOLING_VALVE_MAPPING: HeatingCoolingValveMapping = {
  heating: ["heating", "heat", "heizen", "heizung"],
  cooling: ["cooling", "cool", "kühlen", "kuehlen", "kühlung"],
};

export const DEFAULT_MAPPINGS: ResolvedStateMappings = {
  binary: DEFAULT_STATE_MAPPING,
  operationMode: DEFAULT_OPERATION_MODE_MAPPING,
  threeWayValve: DEFAULT_THREE_WAY_VALVE_MAPPING,
  heatingCoolingValve: DEFAULT_HEATING_COOLING_VALVE_MAPPING,
};

/** Entity assignments are intentionally empty and must be selected per installation. */
export const WOLF_DEFAULT_ENTITIES: WolfHeatPumpEntities = {};

export const DEFAULT_CONFIG: WolfHeatPumpFlowCardConfig = {
  type: WOLF_CARD_TYPE,
  title: "WOLF Wärmepumpe",
  entities: {},
  animations: true,
  temperature_coloring: false,
  show_legend: true,
  label_mode: "friendly",
  layout: "auto",
  flow_rate_threshold: 0.1,
};

function optionalNonNegative(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function resolveSystemPressureStatus(
  value: number,
  limits: SystemPressureLimits,
): SystemPressureStatus {
  if (
    (limits.criticalLow !== undefined && value <= limits.criticalLow) ||
    (limits.criticalHigh !== undefined && value >= limits.criticalHigh)
  ) {
    return "critical";
  }
  if (
    (limits.warningLow !== undefined && value <= limits.warningLow) ||
    (limits.warningHigh !== undefined && value >= limits.warningHigh)
  ) {
    return "warning";
  }
  return "normal";
}

function mergeMapping<T extends Record<keyof T, readonly string[]>>(
  defaults: T,
  custom?: PartialMapping<T>,
): T {
  const merged = { ...defaults } as T;
  for (const key of Object.keys(defaults) as Array<keyof T>) {
    const candidate = custom?.[key];
    if (Array.isArray(candidate)) {
      merged[key] = [...candidate] as unknown as T[keyof T];
    }
  }
  return merged;
}

function sanitizeEntities(entities: WolfHeatPumpEntities | undefined): WolfHeatPumpEntities {
  const result: WolfHeatPumpEntities = {};
  for (const key of ENTITY_KEYS) {
    const value = entities?.[key];
    if (typeof value === "string" && value.trim().length > 0) {
      result[key] = value.trim();
    }
  }
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keep an action only if it names one; everything else is Home Assistant's business. */
export function sanitizeAction(value: unknown): CardActionConfig | undefined {
  if (!isRecord(value) || typeof value.action !== "string" || !value.action.trim()) {
    return undefined;
  }
  return { ...value, action: value.action.trim() };
}

function sanitizePartActions(value: unknown): Partial<Record<EntityKey, PartActionsConfig>> {
  const result: Partial<Record<EntityKey, PartActionsConfig>> = {};
  if (!isRecord(value)) return result;
  for (const key of ENTITY_KEYS) {
    const entry = value[key];
    if (!isRecord(entry)) continue;
    const tap = sanitizeAction(entry.tap_action);
    const hold = sanitizeAction(entry.hold_action);
    if (tap || hold) {
      result[key] = { ...(tap ? { tap_action: tap } : {}), ...(hold ? { hold_action: hold } : {}) };
    }
  }
  return result;
}

function sanitizeHiddenMetrics(value: unknown): MetricId[] {
  if (!Array.isArray(value)) return [];
  return METRIC_IDS.filter((id) => value.includes(id));
}

export function resolveMappings(
  config: Pick<
    WolfHeatPumpFlowCardConfig,
    | "state_mapping"
    | "operation_mode_mapping"
    | "valve_mapping"
    | "three_way_valve_mapping"
    | "heating_cooling_valve_mapping"
  >,
): ResolvedStateMappings {
  const valveOverrides = {
    ...config.valve_mapping,
    ...config.three_way_valve_mapping,
  };
  return {
    binary: mergeMapping(DEFAULT_STATE_MAPPING, config.state_mapping),
    operationMode: mergeMapping(DEFAULT_OPERATION_MODE_MAPPING, config.operation_mode_mapping),
    threeWayValve: mergeMapping(DEFAULT_THREE_WAY_VALVE_MAPPING, valveOverrides),
    heatingCoolingValve: mergeMapping(
      DEFAULT_HEATING_COOLING_VALVE_MAPPING,
      config.heating_cooling_valve_mapping,
    ),
  };
}

/**
 * Applies presentation defaults but does not inject WOLF entity IDs. This keeps
 * every entity genuinely optional and avoids assumptions about installation-specific IDs.
 */
export function normalizeConfig(
  config: WolfHeatPumpFlowCardConfig,
): ResolvedWolfHeatPumpFlowCardConfig {
  const threshold = config.flow_rate_threshold;
  const tapAction = sanitizeAction(config.tap_action);
  const holdAction = sanitizeAction(config.hold_action);
  return {
    type: WOLF_CARD_TYPE,
    ...(typeof config.title === "string" ? { title: config.title } : {}),
    ...(config.language === "de" || config.language === "en" ? { language: config.language } : {}),
    entities: sanitizeEntities(config.entities),
    mappings: resolveMappings(config),
    label_mode: config.label_mode ?? "friendly",
    // Older releases exposed `compact`; keep those dashboards working by
    // treating every non-wide value as the responsive wide diagram.
    layout: config.layout === "wide" ? "wide" : "auto",
    animations: config.animations ?? true,
    temperature_coloring: config.temperature_coloring ?? false,
    show_legend: config.show_legend ?? true,
    show_fullscreen_button: config.show_fullscreen_button ?? true,
    flow_rate_threshold:
      typeof threshold === "number" && Number.isFinite(threshold) && threshold >= 0
        ? threshold
        : 0.1,
    system_pressure_limits: {
      criticalLow: optionalNonNegative(config.system_pressure_critical_low),
      warningLow: optionalNonNegative(config.system_pressure_warning_low),
      warningHigh: optionalNonNegative(config.system_pressure_warning_high),
      criticalHigh: optionalNonNegative(config.system_pressure_critical_high),
    },
    ...(tapAction ? { tap_action: tapAction } : {}),
    ...(holdAction ? { hold_action: holdAction } : {}),
    actions: sanitizePartActions(config.actions),
    hidden_metrics: sanitizeHiddenMetrics(config.hidden_metrics),
  };
}

export function createWolfDefaultConfig(language = currentLanguage()): WolfHeatPumpFlowCardConfig {
  return {
    ...DEFAULT_CONFIG,
    title: localize("card.title", language),
    entities: {},
  };
}

export function isEntityKey(value: string): value is EntityKey {
  return (ENTITY_KEYS as readonly string[]).includes(value);
}
