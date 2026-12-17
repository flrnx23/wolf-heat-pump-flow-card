import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";

import { isActionUsable, resolveEffectiveAction } from "./actions";
import { createWolfDefaultConfig, normalizeConfig, resolveSystemPressureStatus } from "./config";
import { createConfigForm } from "./config-form";
import { renderFlowDiagram, type FlowDiagramArgs } from "./flow-diagram";
import {
  localize,
  normalizeLanguage,
  type SupportedLanguage,
  type TranslationKey,
} from "./localize";
import { resolveCardState } from "./state-resolver";
import { cardStyles } from "./styles";
import {
  clientToDiagram,
  collectDiagramHitTargets,
  pixelsPerUnit,
  resolveTouchTarget,
  type DiagramHitTarget,
} from "./touch-targeting";
import {
  WOLF_CARD_TAG,
  WOLF_CARD_TYPE,
  type ActionKind,
  type EntityKey,
  type HomeAssistantLike,
  type MetricId,
  type NumericValueKey,
  type ResolvedCardState,
  type ResolvedNumericValue,
  type ResolvedWolfHeatPumpFlowCardConfig,
  type SystemPressureStatus,
  type WolfHeatPumpFlowCardConfig,
} from "./types";
import { IDENTITY_ZOOM, panBy, zoomAt, zoomTransform, type Size, type ZoomState } from "./zoom";

const DEFAULT_CARD_TITLES = new Set([
  "WOLF Wärmepumpe",
  localize("card.title", "de"),
  localize("card.title", "en"),
]);

const CLICK_KEY_TO_ENTITY: Record<string, EntityKey> = {
  outdoorTemperature: "outdoor_temperature",
  heatPumpSupplyTemperature: "heat_pump_supply_temperature",
  heatPumpReturnTemperature: "heat_pump_return_temperature",
  systemTemperature: "system_temperature",
  flowRate: "flow_rate",
  systemPressure: "system_pressure",
  dhwTemperature: "dhw_temperature",
  dhwTargetTemperature: "dhw_target_temperature",
  heatingSupplyTemperature: "heating_supply_temperature",
  heatingReturnTemperature: "heating_return_temperature",
  heatingTargetTemperature: "heating_target_temperature",
  fanSpeed: "fan_speed",
  electricalPower: "electrical_power",
  thermalPower: "thermal_power",
  cop: "cop",
  compressorModulation: "compressor_modulation",
  compressorFrequency: "compressor_frequency",
  operationMode: "operation_mode",
  fan: "fan",
  compressor: "compressor",
  auxiliaryHeater: "auxiliary_heater",
  primaryPump: "primary_pump",
  heatingCircuitPump: "heating_circuit_pump",
  diverterValve: "three_way_valve",
};

const METRICS: ReadonlyArray<{
  valueKey: NumericValueKey;
  entityKey: EntityKey & MetricId;
  label: TranslationKey;
}> = [
  {
    valueKey: "electricalPower",
    entityKey: "electrical_power",
    label: "metric.electrical_power",
  },
  {
    valueKey: "thermalPower",
    entityKey: "thermal_power",
    label: "metric.thermal_power",
  },
  { valueKey: "cop", entityKey: "cop", label: "metric.cop" },
  { valueKey: "flowRate", entityKey: "flow_rate", label: "metric.flow_rate" },
  {
    valueKey: "systemPressure",
    entityKey: "system_pressure",
    label: "metric.system_pressure",
  },
  {
    valueKey: "heatingTargetTemperature",
    entityKey: "heating_target_temperature",
    label: "metric.heating_target_temperature",
  },
  {
    valueKey: "compressorModulation",
    entityKey: "compressor_modulation",
    label: "metric.compressor_modulation",
  },
  {
    valueKey: "compressorFrequency",
    entityKey: "compressor_frequency",
    label: "metric.compressor_frequency",
  },
  { valueKey: "fanSpeed", entityKey: "fan_speed", label: "metric.fan_speed" },
  {
    valueKey: "outdoorTemperature",
    entityKey: "outdoor_temperature",
    label: "metric.outdoor_temperature",
  },
];

/** Energy counters paired into a performance factor tile. */
const ENERGY_PAIRS: ReadonlyArray<{
  id: MetricId;
  electrical: NumericValueKey;
  thermal: NumericValueKey;
  electricalRole: EntityKey;
  thermalRole: EntityKey;
  ratioLabel: TranslationKey;
  electricalLabel: TranslationKey;
  thermalLabel: TranslationKey;
}> = [
  {
    id: "cop_today",
    electrical: "electricalEnergyToday",
    thermal: "thermalEnergyToday",
    electricalRole: "electrical_energy_today",
    thermalRole: "thermal_energy_today",
    ratioLabel: "metric.cop_today",
    electricalLabel: "metric.electrical_energy_today",
    thermalLabel: "metric.thermal_energy_today",
  },
  {
    id: "spf",
    electrical: "electricalEnergyYear",
    thermal: "thermalEnergyYear",
    electricalRole: "electrical_energy_year",
    thermalRole: "thermal_energy_year",
    ratioLabel: "metric.spf",
    electricalLabel: "metric.electrical_energy_year",
    thermalLabel: "metric.thermal_energy_year",
  },
];

const ENERGY_TO_KWH: Readonly<Record<string, number>> = {
  wh: 0.001,
  kwh: 1,
  mwh: 1000,
  gwh: 1_000_000,
  mj: 1 / 3.6,
  gj: 1000 / 3.6,
};

/** Energy in kWh; a counter without a unit is taken as kWh. */
function energyInKwh(value: ResolvedNumericValue | undefined): number | undefined {
  if (!value || !Number.isFinite(value.value)) return undefined;
  const factor = value.unit ? ENERGY_TO_KWH[value.unit.trim().toLowerCase()] : 1;
  return factor === undefined ? undefined : value.value * factor;
}

/** Heat divided by electricity, or a dash while no plausible ratio exists. */
function performanceFactor(
  electrical: ResolvedNumericValue,
  thermal: ResolvedNumericValue,
): string {
  const used = energyInKwh(electrical);
  const produced = energyInKwh(thermal);
  if (used === undefined || produced === undefined || used <= 0 || produced < 0) return "—";
  const factor = produced / used;
  return Number.isFinite(factor) && factor <= 20 ? factor.toFixed(2) : "—";
}

/** Zoom step of the full-screen toolbar buttons. */
const ZOOM_STEP = 1.5;
/** A pointer that travels further than this pans instead of tapping. */
const PAN_SLOP_PX = 6;

const ICON_FULLSCREEN =
  "M5,5H10V7H7V10H5V5M14,5H19V10H17V7H14V5M17,14H19V19H14V17H17V14M10,17V19H5V14H7V17H10Z";
const ICON_CLOSE =
  "M19,6.41L17.59,5L12,10.59L6.41,5L5,6.41L10.59,12L5,17.59L6.41,19L12,13.41L17.59,19L19,17.59L13.41,12L19,6.41Z";
const ICON_PLUS = "M19,13H13V19H11V13H5V11H11V5H13V11H19V13Z";
const ICON_MINUS = "M19,13H5V11H19V13Z";
const ICON_FIT =
  "M9,9V3H7V7H3V9H9M15,9H21V7H17V3H15V9M9,15H3V17H7V21H9V15M15,15V21H17V17H21V15H15Z";

function icon(path: string): TemplateResult {
  return html`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">
    <path d=${path}></path>
  </svg>`;
}

/** A press held this long runs the hold action. */
const HOLD_MS = 500;
/** Moving further than this while pressing cancels the hold (scrolling). */
const HOLD_MOVE_TOLERANCE_PX = 10;

/** A click that follows a touch pointerdown within this window counts as a tap. */
const TOUCH_CLICK_WINDOW_MS = 1000;
/** How long the resolved part keeps its confirmation ring after a tap. */
const TOUCH_HIT_FLASH_MS = 450;
/** Rough chooser height per entry plus its title, used to place it above or below. */
const CHOOSER_TITLE_HEIGHT = 40;
const CHOOSER_ENTRY_HEIGHT = 48;
const CHOOSER_MAX_WIDTH = 280;
const CHOOSER_EDGE = 8;
const CHOOSER_GAP = 12;

interface TouchChooserEntry {
  key: string;
  name: string;
  value?: string;
}

interface TouchChooserState {
  left: number;
  width: number;
  top?: number;
  bottom?: number;
  /** Set when the card is too short for the chooser; it then scrolls. */
  maxHeight?: number;
  entries: TouchChooserEntry[];
  /** The closest part, which gets focus back when Escape closes the chooser. */
  returnFocus?: Element;
  /** Opened from the full-screen view, so it is drawn inside that dialog. */
  inFullscreen: boolean;
}

/** Split an accessible label such as `Durchfluss: 12.9 L/min; normal`. */
function chooserEntry(target: DiagramHitTarget): TouchChooserEntry {
  const separator = target.label.indexOf(": ");
  if (separator < 0) return { key: target.key, name: target.label };
  const value = target.label
    .slice(separator + 2)
    .split(";")[0]
    ?.trim();
  return {
    key: target.key,
    name: target.label.slice(0, separator),
    ...(value ? { value } : {}),
  };
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

type HassWithLocale = HomeAssistantLike & {
  language?: string;
  locale?: { language?: string };
};

type StatesContextRequestEvent = CustomEvent & {
  context: "states";
  subscribe: true;
  callback: (states: HomeAssistantLike["states"], unsubscribe?: () => void) => void;
};

export class WolfHeatPumpFlowCard extends LitElement {
  public static override styles = cardStyles;

  @property({ attribute: false })
  public hass?: HassWithLocale;

  @state()
  private config?: WolfHeatPumpFlowCardConfig;

  @state()
  private outsideViewport = false;

  @state()
  private documentHidden = typeof document === "undefined" ? false : document.hidden;

  @state()
  private contextStates?: HomeAssistantLike["states"];

  @state()
  private touchChooser?: TouchChooserState;

  @state()
  private fullscreen = false;

  private zoomState: ZoomState = IDENTITY_ZOOM;
  private readonly zoomPointers = new Map<number, { x: number; y: number }>();
  private pinch?: { distance: number; midX: number; midY: number };
  private zoomTravel = 0;
  /** The current press panned or pinched; its click must not tap a part. */
  private zoomMoved = false;
  /** Escape closed the chooser; the dialog must stay open. */
  private escapeClosedChooser = false;

  private visibilityObserver?: IntersectionObserver;
  private contextUnsubscribe?: () => void;
  private lastPointer?: { type: string; time: number };
  private touchHitTimer?: ReturnType<typeof setTimeout>;
  private chooserListenersActive = false;
  /** The pointerdown that closed the chooser; its click must not open a part. */
  private dismissPointer?: Event;
  private suppressNextDiagramClick = false;
  private pendingHold?: {
    timer: ReturnType<typeof setTimeout>;
    pointerId: number;
    x: number;
    y: number;
  };
  /** The current press already ran its hold action; its click must not tap. */
  private holdFired = false;
  private normalizedCache?: {
    source: WolfHeatPumpFlowCardConfig;
    value: ResolvedWolfHeatPumpFlowCardConfig;
  };

  /**
   * Hold detection for diagram parts and tiles. These listeners sit on the
   * content wrapper, in the capture phase, so they run before the diagram's
   * own touch handling and before any part's click handler.
   */
  private readonly contentPointerDown = {
    capture: true,
    handleEvent: (event: PointerEvent): void => {
      this.cancelHold();
      this.holdFired = false;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const target = this.holdTargetAt(event);
      if (!target) return;
      const timer = setTimeout(() => {
        this.pendingHold = undefined;
        this.holdFired = true;
        if (target.element) this.flashTouchHit(target.element);
        this.runRoleAction(target.role, "hold");
      }, HOLD_MS);
      this.pendingHold = { timer, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    },
  };

  private readonly contentPointerMove = (event: PointerEvent): void => {
    const hold = this.pendingHold;
    if (!hold || hold.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - hold.x, event.clientY - hold.y) > HOLD_MOVE_TOLERANCE_PX) {
      this.cancelHold();
    }
  };

  private readonly contentPointerEnd = (): void => {
    this.cancelHold();
  };

  private readonly contentClick = {
    capture: true,
    handleEvent: (event: MouseEvent): void => {
      if (!this.holdFired) return;
      this.holdFired = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };

  private readonly contentContextMenu = (event: Event): void => {
    // A long press would otherwise also open the browser's context menu.
    if (this.pendingHold || this.holdFired) event.preventDefault();
  };

  /**
   * Both listeners run in the capture phase on the diagram frame, so a touch tap
   * is resolved before any SVG part's own click handler sees it.
   */
  private readonly diagramPointerDown = {
    capture: true,
    handleEvent: (event: PointerEvent): void => {
      this.lastPointer = { type: event.pointerType, time: event.timeStamp };
      this.suppressNextDiagramClick = event === this.dismissPointer;
      this.dismissPointer = undefined;
    },
  };

  private readonly diagramClick = {
    capture: true,
    handleEvent: (event: MouseEvent): void => {
      if (this.suppressNextDiagramClick) {
        // This tap only closed the chooser.
        this.suppressNextDiagramClick = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.currentTarget instanceof HTMLElement) {
        this.handleDiagramClick(event, event.currentTarget);
      }
    },
  };

  /*
   * Full-screen view: one finger pans a zoomed diagram, two fingers pinch,
   * the wheel zooms. Presses that stay put behave exactly like on the card:
   * taps go to the nearest part and holds run the hold action.
   */
  private readonly viewportPointerDown = {
    capture: true,
    handleEvent: (event: PointerEvent): void => {
      if (this.zoomPointers.size === 0) {
        this.zoomMoved = false;
        this.zoomTravel = 0;
      }
      this.zoomPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.zoomPointers.size >= 2) {
        this.pinch = this.currentPinch();
        this.zoomMoved = true;
        this.cancelHold();
        return;
      }
      this.contentPointerDown.handleEvent(event);
    },
  };

  private readonly viewportPointerMove = (event: PointerEvent): void => {
    const previous = this.zoomPointers.get(event.pointerId);
    if (!previous) return;
    this.zoomPointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const viewport = this.zoomViewport();
    if (!viewport) return;
    const bounds = viewport.getBoundingClientRect();
    const size: Size = { width: bounds.width, height: bounds.height };

    if (this.zoomPointers.size >= 2) {
      const pinch = this.currentPinch();
      if (this.pinch && pinch && this.pinch.distance > 0) {
        // Scale around where the fingers were, then follow them: the drawing
        // point between the fingers stays between the fingers.
        const zoomed = zoomAt(
          this.zoomState,
          pinch.distance / this.pinch.distance,
          this.pinch.midX - bounds.left,
          this.pinch.midY - bounds.top,
          size,
        );
        this.setZoom(
          panBy(zoomed, pinch.midX - this.pinch.midX, pinch.midY - this.pinch.midY, size),
        );
      }
      this.pinch = pinch;
      return;
    }

    const dx = event.clientX - previous.x;
    const dy = event.clientY - previous.y;
    this.zoomTravel += Math.hypot(dx, dy);
    if (this.zoomTravel > PAN_SLOP_PX) this.zoomMoved = true;
    if (this.zoomMoved && this.zoomState.scale > 1) {
      this.setZoom(panBy(this.zoomState, dx, dy, size));
    }
    this.contentPointerMove(event);
  };

  private readonly viewportPointerEnd = (event: PointerEvent): void => {
    this.zoomPointers.delete(event.pointerId);
    if (this.zoomPointers.size < 2) this.pinch = undefined;
    this.contentPointerEnd();
  };

  private readonly viewportClick = {
    capture: true,
    handleEvent: (event: MouseEvent): void => {
      if (this.zoomMoved) {
        this.zoomMoved = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      this.contentClick.handleEvent(event);
    },
  };

  private readonly viewportWheel = {
    passive: false,
    handleEvent: (event: WheelEvent): void => {
      const viewport = this.zoomViewport();
      if (!viewport) return;
      event.preventDefault();
      const bounds = viewport.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.002));
      this.setZoom(
        zoomAt(this.zoomState, factor, event.clientX - bounds.left, event.clientY - bounds.top, {
          width: bounds.width,
          height: bounds.height,
        }),
      );
    },
  };

  private readonly handleFullscreenCancel = (event: Event): void => {
    // Escape that only closed the chooser leaves the full-screen view open.
    if (this.escapeClosedChooser) event.preventDefault();
    this.escapeClosedChooser = false;
  };

  private readonly handleFullscreenClose = (): void => {
    if (!this.fullscreen) return;
    this.fullscreen = false;
    this.touchChooser = undefined;
    this.renderRoot.querySelector<HTMLButtonElement>(".fullscreen-button")?.focus({
      preventScroll: true,
    });
  };

  private readonly openFullscreen = (): void => {
    this.touchChooser = undefined;
    this.zoomState = IDENTITY_ZOOM;
    this.fullscreen = true;
  };

  private readonly closeFullscreen = (): void => {
    this.renderRoot.querySelector<HTMLDialogElement>("dialog.fullscreen-dialog")?.close();
    this.handleFullscreenClose();
  };

  private readonly handleOutsidePointer = (event: Event): void => {
    const chooser = this.renderRoot.querySelector(".touch-chooser");
    if (chooser && event.composedPath().includes(chooser)) return;
    this.dismissPointer = event;
    this.touchChooser = undefined;
  };

  private readonly handleChooserKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !this.touchChooser) return;
    this.escapeClosedChooser = this.touchChooser.inFullscreen;
    const returnFocus = this.touchChooser.returnFocus;
    this.touchChooser = undefined;
    if (returnFocus instanceof HTMLElement || returnFocus instanceof SVGElement) {
      returnFocus.focus({ preventScroll: true });
    }
  };

  private readonly handleChooserFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget;
    const chooser = event.currentTarget;
    if (!(next instanceof Node) || !(chooser instanceof Node)) return;
    if (!chooser.contains(next)) this.touchChooser = undefined;
  };

  private readonly handleVisibilityChange = (): void => {
    this.documentHidden = document.hidden;
  };

  private readonly handleStatesContext = (
    states: HomeAssistantLike["states"],
    unsubscribe?: () => void,
  ): void => {
    if (unsubscribe && unsubscribe !== this.contextUnsubscribe) {
      this.contextUnsubscribe?.();
      this.contextUnsubscribe = unsubscribe;
    }
    this.contextStates = states;
  };

  public static getConfigForm(): ReturnType<typeof createConfigForm> {
    return createConfigForm();
  }

  /** Home Assistant expects a stub without the `type` key. */
  public static getStubConfig(): Omit<WolfHeatPumpFlowCardConfig, "type"> {
    const { type, ...stub } = createWolfDefaultConfig();
    if (type !== WOLF_CARD_TYPE) throw new Error("Invalid built-in card preset.");
    return stub;
  }

  public setConfig(config: WolfHeatPumpFlowCardConfig): void {
    if (!config || typeof config !== "object") {
      throw new Error("Invalid WOLF Heat Pump Flow Card configuration.");
    }
    if (config.type !== undefined && config.type !== WOLF_CARD_TYPE) {
      throw new Error(`Card type must be ${WOLF_CARD_TYPE}.`);
    }

    this.touchChooser = undefined;
    this.fullscreen = false;

    // Home Assistant freezes Lovelace config objects. Keep an immutable copy and
    // never write into the object owned by the dashboard editor.
    this.config = {
      ...config,
      type: WOLF_CARD_TYPE,
      entities: { ...config.entities },
      state_mapping: config.state_mapping
        ? {
            active: config.state_mapping.active ? [...config.state_mapping.active] : undefined,
            inactive: config.state_mapping.inactive
              ? [...config.state_mapping.inactive]
              : undefined,
          }
        : undefined,
    };
  }

  public getCardSize(): number {
    return 12;
  }

  public getGridOptions(): {
    columns: number;
    min_columns: number;
  } {
    // Height follows the responsive SVG and the number of configured metrics;
    // omitting rows lets Sections use the card's natural height.
    return { columns: 12, min_columns: 6 };
  }

  public override connectedCallback(): void {
    super.connectedCallback();
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    if (!this.hass) {
      const request = new CustomEvent("context-request", {
        bubbles: true,
        composed: true,
        cancelable: true,
      }) as StatesContextRequestEvent;
      request.context = "states";
      request.subscribe = true;
      request.callback = this.handleStatesContext;
      this.dispatchEvent(request);
    }
  }

  protected override firstUpdated(): void {
    if (typeof IntersectionObserver !== "undefined") {
      this.visibilityObserver = new IntersectionObserver(
        ([entry]) => {
          this.outsideViewport = entry ? !entry.isIntersecting : false;
        },
        { rootMargin: "80px" },
      );
      this.visibilityObserver.observe(this);
    }
  }

  protected override updated(changedProperties: PropertyValues): void {
    if (changedProperties.has("fullscreen")) this.syncFullscreenDialog();
    if (!changedProperties.has("touchChooser")) return;
    this.syncChooserListeners(Boolean(this.touchChooser));
    if (this.touchChooser && !changedProperties.get("touchChooser")) {
      this.renderRoot
        .querySelector<HTMLButtonElement>(".touch-chooser__option")
        ?.focus({ preventScroll: true });
    }
  }

  public override disconnectedCallback(): void {
    this.syncChooserListeners(false);
    this.touchChooser = undefined;
    this.fullscreen = false;
    this.zoomPointers.clear();
    this.dismissPointer = undefined;
    this.suppressNextDiagramClick = false;
    this.cancelHold();
    this.holdFired = false;
    this.clearTouchHit();
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.visibilityObserver?.disconnect();
    this.visibilityObserver = undefined;
    this.contextUnsubscribe?.();
    this.contextUnsubscribe = undefined;
    super.disconnectedCallback();
  }

  protected override shouldUpdate(changedProperties: PropertyValues<this>): boolean {
    if (changedProperties.has("hass") && !this.config) return false;
    return true;
  }

  private get language(): SupportedLanguage {
    const configuredLanguage = this.config?.language;
    if (configuredLanguage === "de" || configuredLanguage === "en") {
      return configuredLanguage;
    }

    const automaticLanguage =
      this.hass?.locale?.language ??
      this.hass?.language ??
      (typeof navigator === "undefined" ? "de" : navigator.language);
    return normalizeLanguage(automaticLanguage);
  }

  private localizedTitle(title: string | undefined): string | undefined {
    return title && DEFAULT_CARD_TITLES.has(title) ? localize("card.title", this.language) : title;
  }

  private get normalized(): ResolvedWolfHeatPumpFlowCardConfig | undefined {
    const source = this.config;
    if (!source) return undefined;
    if (this.normalizedCache?.source !== source) {
      this.normalizedCache = { source, value: normalizeConfig(source) };
    }
    return this.normalizedCache.value;
  }

  /** Run the tap action of a diagram part, identified by its click key. */
  private tapClickKey = (clickKey: string): void => {
    const role = CLICK_KEY_TO_ENTITY[clickKey];
    if (role) this.runRoleAction(role, "tap");
  };

  /**
   * Plain more-info keeps using Home Assistant's long-standing more-info event;
   * every other action goes through the frontend's generic `hass-action`
   * handler, which also takes care of confirmations.
   */
  private runRoleAction(role: EntityKey, kind: ActionKind): void {
    const normalized = this.normalized;
    if (!normalized) return;
    const entityId = normalized.entities[role];
    const action = resolveEffectiveAction(normalized, role, kind);
    if (!isActionUsable(action, entityId)) return;

    if (action.action === "more-info" && !action.entity) {
      this.dispatchEvent(
        new CustomEvent("hass-more-info", {
          bubbles: true,
          composed: true,
          detail: { entityId },
        }),
      );
      return;
    }
    this.dispatchEvent(
      new CustomEvent("hass-action", {
        bubbles: true,
        composed: true,
        detail: {
          config: {
            ...(entityId ? { entity: entityId } : {}),
            [kind === "tap" ? "tap_action" : "hold_action"]: action,
          },
          action: kind,
        },
      }),
    );
  }

  private isRoleInteractive(role: EntityKey): boolean {
    const normalized = this.normalized;
    if (!normalized) return false;
    const entityId = normalized.entities[role];
    return (["tap", "hold"] as const).some((kind) =>
      isActionUsable(resolveEffectiveAction(normalized, role, kind), entityId),
    );
  }

  private hasHoldAction(role: EntityKey): boolean {
    const normalized = this.normalized;
    return Boolean(
      normalized &&
      isActionUsable(resolveEffectiveAction(normalized, role, "hold"), normalized.entities[role]),
    );
  }

  /** The part or tile a press starts on, if it has a hold action. */
  private holdTargetAt(event: PointerEvent): { role: EntityKey; element?: Element } | undefined {
    const path = event.composedPath();
    const tile = path.find(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && Boolean(node.dataset.actionRole),
    );
    if (tile) {
      const role = tile.dataset.actionRole as EntityKey;
      return this.hasHoldAction(role) ? { role } : undefined;
    }

    const frame = path.find(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && node.classList.contains("flow-diagram-frame"),
    );
    if (!frame) return undefined;
    let clickKey: string | undefined;
    let element: Element | undefined;
    if (event.pointerType === "touch") {
      const svg = frame.querySelector<SVGSVGElement>("svg.flow-diagram");
      const matrix = svg && typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
      if (!svg || !matrix) return undefined;
      const result = resolveTouchTarget(
        clientToDiagram(matrix, event.clientX, event.clientY),
        collectDiagramHitTargets(svg),
        pixelsPerUnit(matrix),
      );
      if (result.kind !== "target") return undefined;
      clickKey = result.target.key;
      element = result.target.element;
    } else {
      element = path.find(
        (node): node is Element =>
          node instanceof Element &&
          (node.hasAttribute("data-hit-key") || node.hasAttribute("data-action-key")),
      );
      clickKey =
        element?.getAttribute("data-hit-key") ?? element?.getAttribute("data-action-key") ?? "";
    }
    const role = clickKey ? CLICK_KEY_TO_ENTITY[clickKey] : undefined;
    if (!role || !this.hasHoldAction(role)) return undefined;
    return { role, ...(event.pointerType === "touch" && element ? { element } : {}) };
  }

  private cancelHold(): void {
    if (this.pendingHold) clearTimeout(this.pendingHold.timer);
    this.pendingHold = undefined;
  }

  private syncChooserListeners(active: boolean): void {
    if (active === this.chooserListenersActive) return;
    this.chooserListenersActive = active;
    if (active) {
      document.addEventListener("pointerdown", this.handleOutsidePointer, true);
      document.addEventListener("keydown", this.handleChooserKeydown);
    } else {
      document.removeEventListener("pointerdown", this.handleOutsidePointer, true);
      document.removeEventListener("keydown", this.handleChooserKeydown);
    }
  }

  private isTouchClick(event: MouseEvent): boolean {
    const pointerType = (event as Partial<PointerEvent>).pointerType;
    // An empty pointerType marks a click no pointer produced (keyboard,
    // assistive technology); only a missing one falls back to the pointerdown.
    if (pointerType !== undefined) return pointerType === "touch";
    const last = this.lastPointer;
    return last?.type === "touch" && event.timeStamp - last.time < TOUCH_CLICK_WINDOW_MS;
  }

  /**
   * Resolve a touch tap on the scaled diagram by distance instead of the exact
   * element under the finger; see touch-targeting.ts. Mouse clicks and keyboard
   * activation keep the regular per-element handlers.
   */
  private handleDiagramClick(event: MouseEvent, frame: HTMLElement): void {
    if (!this.isTouchClick(event)) return;
    const svg = frame.querySelector<SVGSVGElement>("svg.flow-diagram");
    const matrix = svg && typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
    if (!svg || !matrix) return;

    const point = clientToDiagram(matrix, event.clientX, event.clientY);
    const result = resolveTouchTarget(point, collectDiagramHitTargets(svg), pixelsPerUnit(matrix));
    if (result.kind === "none") {
      // Nothing nearby: let the element under the finger handle the tap.
      this.touchChooser = undefined;
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (result.kind === "target") {
      this.touchChooser = undefined;
      this.flashTouchHit(result.target.element);
      this.tapClickKey(result.target.key);
    } else {
      this.openTouchChooser(event, result.candidates, frame);
    }
  }

  private flashTouchHit(element: Element): void {
    this.clearTouchHit();
    element.classList.add("is-touch-hit");
    this.touchHitTimer = setTimeout(() => {
      element.classList.remove("is-touch-hit");
      this.touchHitTimer = undefined;
    }, TOUCH_HIT_FLASH_MS);
  }

  private clearTouchHit(): void {
    if (this.touchHitTimer !== undefined) clearTimeout(this.touchHitTimer);
    this.touchHitTimer = undefined;
    for (const previous of Array.from(this.renderRoot.querySelectorAll(".is-touch-hit"))) {
      previous.classList.remove("is-touch-hit");
    }
  }

  private openTouchChooser(
    event: MouseEvent,
    candidates: DiagramHitTarget[],
    frame: HTMLElement,
  ): void {
    const dialog = frame.closest<HTMLElement>(".fullscreen-dialog");
    const shell = dialog ?? this.renderRoot.querySelector<HTMLElement>(".card-shell");
    if (!shell) return;
    const bounds = shell.getBoundingClientRect();
    const x = event.clientX - bounds.left;
    const y = event.clientY - bounds.top;
    const width = Math.max(0, Math.min(CHOOSER_MAX_WIDTH, bounds.width - 2 * CHOOSER_EDGE));
    const left = clampNumber(
      x - width / 2,
      CHOOSER_EDGE,
      Math.max(CHOOSER_EDGE, bounds.width - width - CHOOSER_EDGE),
    );
    const height = CHOOSER_TITLE_HEIGHT + candidates.length * CHOOSER_ENTRY_HEIGHT;
    const room = Math.max(0, bounds.height - 2 * CHOOSER_EDGE);
    let vertical: Pick<TouchChooserState, "top" | "bottom" | "maxHeight">;
    if (bounds.height - y - CHOOSER_GAP >= height) {
      vertical = { top: y + CHOOSER_GAP };
    } else if (y - CHOOSER_GAP >= height) {
      vertical = { bottom: bounds.height - y + CHOOSER_GAP };
    } else if (room >= height) {
      // Fits neither beside the finger: keep it inside the card, which clips
      // anything that overflows, and accept that it covers the tapped spot.
      vertical = {
        top: clampNumber(y - height / 2, CHOOSER_EDGE, bounds.height - height - CHOOSER_EDGE),
      };
    } else {
      vertical = { top: CHOOSER_EDGE, maxHeight: room };
    }
    this.touchChooser = {
      left,
      width,
      ...vertical,
      entries: candidates.map(chooserEntry),
      ...(candidates[0] ? { returnFocus: candidates[0].element } : {}),
      inFullscreen: dialog !== null,
    };
  }

  private chooseTouchEntry(key: string): void {
    this.touchChooser = undefined;
    this.tapClickKey(key);
  }

  private renderTouchChooser(inFullscreen: boolean): TemplateResult | typeof nothing {
    const chooser = this.touchChooser;
    if (!chooser || chooser.inFullscreen !== inFullscreen) return nothing;
    const title = localize("touch.chooser_title", this.language);
    const vertical =
      chooser.top !== undefined ? `top:${chooser.top}px;` : `bottom:${chooser.bottom ?? 0}px;`;
    const maxHeight =
      chooser.maxHeight !== undefined ? `max-height:${chooser.maxHeight}px;overflow-y:auto;` : "";
    return html`
      <div
        class="touch-chooser"
        role="dialog"
        aria-label=${title}
        style=${`left:${chooser.left}px;width:${chooser.width}px;${vertical}${maxHeight}`}
        @focusout=${this.handleChooserFocusOut}
      >
        <div class="touch-chooser__title">${title}</div>
        ${chooser.entries.map(
          (entry) => html`
            <button
              class="touch-chooser__option"
              type="button"
              data-choice-key=${entry.key}
              @click=${(): void => this.chooseTouchEntry(entry.key)}
            >
              <span class="touch-chooser__name">${entry.name}</span>
              ${
                entry.value
                  ? html`<span class="touch-chooser__value">${entry.value}</span>`
                  : nothing
              }
            </button>
          `,
        )}
      </div>
    `;
  }

  private zoomViewport(): HTMLElement | null {
    return this.renderRoot.querySelector<HTMLElement>(".fullscreen-viewport");
  }

  private currentPinch(): { distance: number; midX: number; midY: number } | undefined {
    const [first, second] = Array.from(this.zoomPointers.values());
    if (!first || !second) return undefined;
    return {
      distance: Math.hypot(second.x - first.x, second.y - first.y),
      midX: (first.x + second.x) / 2,
      midY: (first.y + second.y) / 2,
    };
  }

  private setZoom(state: ZoomState): void {
    this.zoomState = state;
    const content = this.renderRoot.querySelector<HTMLElement>(".fullscreen-content");
    if (content) content.style.transform = zoomTransform(state);
  }

  private zoomBy(factor: number): void {
    const viewport = this.zoomViewport();
    if (!viewport) return;
    const { width, height } = viewport.getBoundingClientRect();
    this.setZoom(zoomAt(this.zoomState, factor, width / 2, height / 2, { width, height }));
  }

  private syncFullscreenDialog(): void {
    const dialog = this.renderRoot.querySelector<HTMLDialogElement>("dialog.fullscreen-dialog");
    if (!dialog) return;
    if (this.fullscreen && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      this.setZoom(IDENTITY_ZOOM);
    } else if (!this.fullscreen && dialog.open) {
      dialog.close();
    }
  }

  private renderFullscreen(title: string, diagram: FlowDiagramArgs): TemplateResult {
    const t = (key: TranslationKey): string => localize(key, this.language);
    return html`
      <dialog
        class="fullscreen-dialog"
        aria-label=${title}
        @cancel=${this.handleFullscreenCancel}
        @close=${this.handleFullscreenClose}
      >
        ${
          this.fullscreen
            ? html`
                <div class="fullscreen-toolbar">
                  <div class="fullscreen-title">${title}</div>
                  <button
                    class="icon-button"
                    type="button"
                    data-zoom="out"
                    aria-label=${t("fullscreen.zoom_out")}
                    title=${t("fullscreen.zoom_out")}
                    @click=${(): void => this.zoomBy(1 / ZOOM_STEP)}
                  >
                    ${icon(ICON_MINUS)}
                  </button>
                  <button
                    class="icon-button"
                    type="button"
                    data-zoom="in"
                    aria-label=${t("fullscreen.zoom_in")}
                    title=${t("fullscreen.zoom_in")}
                    @click=${(): void => this.zoomBy(ZOOM_STEP)}
                  >
                    ${icon(ICON_PLUS)}
                  </button>
                  <button
                    class="icon-button"
                    type="button"
                    data-zoom="reset"
                    aria-label=${t("fullscreen.reset")}
                    title=${t("fullscreen.reset")}
                    @click=${(): void => this.setZoom(IDENTITY_ZOOM)}
                  >
                    ${icon(ICON_FIT)}
                  </button>
                  <button
                    class="icon-button fullscreen-close"
                    type="button"
                    autofocus
                    aria-label=${t("fullscreen.close")}
                    title=${t("fullscreen.close")}
                    @click=${this.closeFullscreen}
                  >
                    ${icon(ICON_CLOSE)}
                  </button>
                </div>
                <div
                  class="fullscreen-viewport"
                  @pointerdown=${this.viewportPointerDown}
                  @pointermove=${this.viewportPointerMove}
                  @pointerup=${this.viewportPointerEnd}
                  @pointercancel=${this.viewportPointerEnd}
                  @click=${this.viewportClick}
                  @wheel=${this.viewportWheel}
                  @contextmenu=${this.contentContextMenu}
                >
                  <div class="fullscreen-content">
                    <div
                      class="flow-diagram-frame"
                      @pointerdown=${this.diagramPointerDown}
                      @click=${this.diagramClick}
                    >
                      ${renderFlowDiagram(diagram)}
                    </div>
                  </div>
                </div>
                ${this.renderTouchChooser(true)}
              `
            : nothing
        }
      </dialog>
    `;
  }

  private isEntityClickable = (clickKey: string): boolean => {
    const role = CLICK_KEY_TO_ENTITY[clickKey];
    return role !== undefined && this.isRoleInteractive(role);
  };

  private modeLabel(state: ResolvedCardState): string {
    return localize(`mode.${state.mode}` as TranslationKey, this.language);
  }

  private powerInKw(value: ResolvedCardState["values"]["electricalPower"]): number | undefined {
    if (!value || !Number.isFinite(value.value)) return undefined;
    const unit = value.unit?.trim();
    if (!unit || unit === "kW" || unit === "kw" || unit === "KW") return value.value;
    if (unit === "W" || unit === "w") return value.value / 1000;
    if (unit === "MW") return value.value * 1000;
    if (unit === "mW") return value.value / 1_000_000;
    return undefined;
  }

  private derivedCop(state: ResolvedCardState): string | undefined {
    if (state.values.cop) return undefined;
    const electrical = this.powerInKw(state.values.electricalPower);
    const thermal = this.powerInKw(state.values.thermalPower);
    if (electrical === undefined || thermal === undefined || electrical <= 0 || thermal <= 0) {
      return undefined;
    }
    const cop = thermal / electrical;
    return Number.isFinite(cop) && cop >= 0 && cop <= 20 ? cop.toFixed(2) : undefined;
  }

  /** The instantaneous COP (measured or calculated), then the energy-based factors. */
  private pushCopMetrics(rendered: TemplateResult[], state: ResolvedCardState): void {
    const cop = state.values.cop;
    const showCop = !this.isMetricHidden("cop");
    if (showCop && this.normalized?.entities.cop) {
      if (cop)
        rendered.push(this.renderMetric(localize("metric.cop", this.language), cop.display, "cop"));
    } else if (showCop) {
      const calculatedCop = this.derivedCop(state);
      if (calculatedCop) {
        rendered.push(
          this.renderMetric(
            `${localize("metric.cop", this.language)}*`,
            calculatedCop,
            "thermal_power",
            localize("metric.cop_calculated_hint", this.language),
          ),
        );
      }
    }
    rendered.push(...this.renderEnergyMetrics(state));
  }

  private isMetricHidden(id: MetricId): boolean {
    return this.normalized?.hidden_metrics.includes(id) ?? false;
  }

  private renderMetric(
    label: string,
    value: string,
    role: EntityKey,
    title?: string,
    status?: SystemPressureStatus,
  ): TemplateResult {
    const content = html`
      <div class="metric-label">${label}</div>
      <div class="metric-value">${value}</div>
    `;

    return this.isRoleInteractive(role)
      ? html`
          <button
            class=${`metric${status ? ` metric--${status}` : ""}`}
            type="button"
            data-action-role=${role}
            title=${title ?? `${label}: ${value}`}
            @click=${(): void => this.runRoleAction(role, "tap")}
          >
            ${content}
          </button>
        `
      : html`<div
          class=${`metric${status ? ` metric--${status}` : ""}`}
          title=${title ?? `${label}: ${value}`}
        >
          ${content}
        </div>`;
  }

  /** Performance factor tiles from energy counters, or the counters alone. */
  private renderEnergyMetrics(state: ResolvedCardState): TemplateResult[] {
    const t = (key: TranslationKey): string => localize(key, this.language);
    const rendered: TemplateResult[] = [];
    for (const pair of ENERGY_PAIRS) {
      if (this.isMetricHidden(pair.id)) continue;
      const electrical = state.values[pair.electrical];
      const thermal = state.values[pair.thermal];
      if (electrical && thermal) {
        rendered.push(
          this.renderMetric(
            t(pair.ratioLabel),
            performanceFactor(electrical, thermal),
            pair.thermalRole,
            `${t("metric.heat")}: ${thermal.display} · ${t("metric.electricity")}: ${electrical.display}`,
          ),
        );
      } else if (electrical) {
        rendered.push(
          this.renderMetric(t(pair.electricalLabel), electrical.display, pair.electricalRole),
        );
      } else if (thermal) {
        rendered.push(this.renderMetric(t(pair.thermalLabel), thermal.display, pair.thermalRole));
      }
    }
    return rendered;
  }

  /** Shown while a fault is active, with the code or message when known. */
  private renderFaultBanner(state: ResolvedCardState): TemplateResult | typeof nothing {
    if (state.faultActive !== true) return nothing;
    const title = localize("fault.title", this.language);
    const detail =
      state.faultMessage ??
      (state.faultCode ? `${localize("fault.code", this.language)} ${state.faultCode}` : undefined);
    const role = (["fault_message", "fault", "operation_mode"] as const).find(
      (candidate) => this.normalized?.entities[candidate] && this.isRoleInteractive(candidate),
    );
    const content = html`
      <svg class="fault-banner__icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 2 1 21h22L12 2Zm1 14h-2v2h2v-2Zm0-7h-2v5h2V9Z"></path>
      </svg>
      <span class="fault-banner__title">${title}</span>
      ${detail ? html`<span class="fault-banner__detail">${detail}</span>` : nothing}
    `;
    return html`
      <div class="fault-banner-region" role="alert">
        ${
          role
            ? html`<button
                class="fault-banner"
                type="button"
                data-action-role=${role}
                @click=${(): void => this.runRoleAction(role, "tap")}
              >
                ${content}
              </button>`
            : html`<div class="fault-banner">${content}</div>`
        }
      </div>
    `;
  }

  private renderMetrics(state: ResolvedCardState): TemplateResult | typeof nothing {
    const normalized = this.normalized;
    if (!normalized) return nothing;
    const rendered: TemplateResult[] = [];

    if (
      normalized.entities.operation_mode &&
      state.rawMode &&
      !this.isMetricHidden("operation_mode")
    ) {
      rendered.push(
        this.renderMetric(
          localize("metric.operation_mode", this.language),
          this.modeLabel(state),
          "operation_mode",
          state.rawMode,
        ),
      );
    }

    for (const metric of METRICS) {
      if (metric.valueKey === "cop") {
        this.pushCopMetrics(rendered, state);
        continue;
      }
      if (!normalized.entities[metric.entityKey] || this.isMetricHidden(metric.entityKey)) continue;
      const value = state.values[metric.valueKey];
      if (!value) continue;
      const pressureStatus =
        metric.entityKey === "system_pressure"
          ? resolveSystemPressureStatus(value.value, normalized.system_pressure_limits)
          : undefined;
      rendered.push(
        this.renderMetric(
          localize(metric.label, this.language),
          value.display,
          metric.entityKey,
          undefined,
          pressureStatus,
        ),
      );
    }

    return rendered.length ? html`<div class="metrics-grid">${rendered}</div>` : nothing;
  }

  protected override render(): TemplateResult {
    const stateSource: HomeAssistantLike | undefined =
      this.hass ?? (this.contextStates ? { states: this.contextStates } : undefined);
    if (!this.config || !stateSource) {
      return html`<ha-card
        ><div class="configuration-hint">WOLF Heat Pump Flow Card</div></ha-card
      >`;
    }

    const normalized = this.normalized ?? normalizeConfig(this.config);
    const title = this.localizedTitle(normalized.title);
    const resolvedState = resolveCardState(stateSource, this.config);
    const animationsPaused = !normalized.animations || this.outsideViewport || this.documentHidden;
    const cardTitle = title ?? localize("card.title", this.language);
    const diagram: FlowDiagramArgs = {
      state: resolvedState,
      locale: this.language,
      onEntityClick: this.tapClickKey,
      isEntityClickable: this.isEntityClickable,
      animationsPaused,
      labelMode: normalized.label_mode,
      temperatureColoring: normalized.temperature_coloring,
      systemPressureLimits: normalized.system_pressure_limits,
      showLegend: normalized.show_legend,
    };
    return html`
      <ha-card>
        <article
          class=${`card-shell layout--${normalized.layout}`}
          aria-label=${title ?? localize("card.title", this.language)}
        >
          ${
            title
              ? html`
                  <header class="card-header-row">
                    <div class="card-title">${title}</div>
                  </header>
                `
              : nothing
          }
          <div
            class="flow-card-content"
            @pointerdown=${this.contentPointerDown}
            @pointermove=${this.contentPointerMove}
            @pointerup=${this.contentPointerEnd}
            @pointercancel=${this.contentPointerEnd}
            @click=${this.contentClick}
            @contextmenu=${this.contentContextMenu}
          >
            ${this.renderFaultBanner(resolvedState)}
            <div class="diagram-stage">
              <div
                class="flow-diagram-frame"
                @pointerdown=${this.diagramPointerDown}
                @click=${this.diagramClick}
              >
                ${renderFlowDiagram(diagram)}
              </div>
              ${
                normalized.show_fullscreen_button
                  ? html`<button
                      class="icon-button fullscreen-button"
                      type="button"
                      aria-label=${localize("fullscreen.open", this.language)}
                      title=${localize("fullscreen.open", this.language)}
                      @click=${this.openFullscreen}
                    >
                      ${icon(ICON_FULLSCREEN)}
                    </button>`
                  : nothing
              }
            </div>
            ${this.renderMetrics(resolvedState)}
          </div>
          ${this.renderTouchChooser(false)}
        </article>
        ${this.renderFullscreen(cardTitle, {
          ...diagram,
          // The card may be scrolled away underneath; the dialog is what is seen.
          animationsPaused: !normalized.animations || this.documentHidden,
        })}
      </ha-card>
    `;
  }
}

if (!customElements.get(WOLF_CARD_TAG)) {
  customElements.define(WOLF_CARD_TAG, WolfHeatPumpFlowCard);
}

window.customCards = window.customCards ?? [];
if (!window.customCards.some(({ type }) => type === WOLF_CARD_TAG)) {
  window.customCards.push({
    type: WOLF_CARD_TAG,
    name: "WOLF Heat Pump Flow Card",
    description: "Animated WOLF heat-pump hydraulic flow visualization.",
    preview: true,
  });
}

console.info(
  `%c WOLF-HEAT-PUMP-FLOW-CARD %c v${__CARD_VERSION__}`,
  "color:#fff;background:#d51f2b;font-weight:700;padding:2px 6px;border-radius:3px 0 0 3px",
  "color:#fff;background:#30343b;font-weight:700;padding:2px 6px;border-radius:0 3px 3px 0",
);
