import type {
  ActionKind,
  CardActionConfig,
  EntityKey,
  ResolvedWolfHeatPumpFlowCardConfig,
} from "./types";

const DEFAULT_ACTIONS: Readonly<Record<ActionKind, CardActionConfig>> = {
  tap: { action: "more-info" },
  hold: { action: "none" },
};

/** A part's own action wins over the card-wide one, which wins over the default. */
export function resolvePartAction(
  config: Pick<ResolvedWolfHeatPumpFlowCardConfig, "actions" | "tap_action" | "hold_action">,
  role: EntityKey,
  kind: ActionKind,
): CardActionConfig {
  const own = kind === "tap" ? config.actions[role]?.tap_action : config.actions[role]?.hold_action;
  const cardWide = kind === "tap" ? config.tap_action : config.hold_action;
  return own ?? cardWide ?? DEFAULT_ACTIONS[kind];
}

const isText = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0;

/**
 * Domains that only report values. Home Assistant cannot toggle them; asking
 * it to would only show an error, so such toggles fall back to the default.
 */
const READ_ONLY_DOMAINS = new Set([
  "sensor",
  "binary_sensor",
  "number",
  "input_number",
  "select",
  "input_select",
  "text",
  "input_text",
  "event",
  "weather",
]);

function isReadOnlyEntity(entityId: string | undefined): boolean {
  const domain = entityId?.split(".")[0]?.trim().toLowerCase();
  return domain !== undefined && READ_ONLY_DOMAINS.has(domain);
}

/**
 * The action that actually runs: like resolvePartAction, but a toggle aimed at
 * a read-only entity is replaced by the default (more-info on tap, nothing on
 * hold), so a read-only integration never ends in an error.
 */
export function resolveEffectiveAction(
  config: Pick<
    ResolvedWolfHeatPumpFlowCardConfig,
    "actions" | "tap_action" | "hold_action" | "entities"
  >,
  role: EntityKey,
  kind: ActionKind,
): CardActionConfig {
  const action = resolvePartAction(config, role, kind);
  if (action.action !== "toggle") return action;
  const target = isText(action.entity) ? (action.entity as string) : config.entities[role];
  return isReadOnlyEntity(target) ? DEFAULT_ACTIONS[kind] : action;
}

/**
 * Whether running the action can do anything. Parts whose actions are all
 * unusable are drawn as plain, non-interactive shapes.
 */
export function isActionUsable(action: CardActionConfig, entityId: string | undefined): boolean {
  switch (action.action) {
    case "none":
      return false;
    case "more-info":
    case "toggle":
      return isText(action.entity) || isText(entityId);
    case "navigate":
      return isText(action.navigation_path);
    case "url":
      return isText(action.url_path);
    case "perform-action":
      return isText(action.perform_action);
    case "call-service":
      return isText(action.service);
    default:
      // assist, fire-dom-event and anything newer: Home Assistant decides.
      return true;
  }
}
