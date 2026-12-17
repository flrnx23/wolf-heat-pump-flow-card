import { LitElement, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { property, state } from "lit/decorators.js";

import { createWolfDefaultConfig, normalizeConfig, resolveSystemPressureStatus } from "./config";
import { createConfigForm } from "./config-form";
import { renderFlowDiagram } from "./flow-diagram";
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
  type EntityKey,
  type HomeAssistantLike,
  type NumericValueKey,
  type ResolvedCardState,
  type SystemPressureStatus,
  type WolfHeatPumpFlowCardConfig,
} from "./types";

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
  entityKey: EntityKey;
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

  private visibilityObserver?: IntersectionObserver;
  private contextUnsubscribe?: () => void;
  private lastPointer?: { type: string; time: number };
  private touchHitTimer?: ReturnType<typeof setTimeout>;
  private chooserListenersActive = false;
  /** The pointerdown that closed the chooser; its click must not open a part. */
  private dismissPointer?: Event;
  private suppressNextDiagramClick = false;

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
      this.handleDiagramClick(event);
    },
  };

  private readonly handleOutsidePointer = (event: Event): void => {
    const chooser = this.renderRoot.querySelector(".touch-chooser");
    if (chooser && event.composedPath().includes(chooser)) return;
    this.dismissPointer = event;
    this.touchChooser = undefined;
  };

  private readonly handleChooserKeydown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || !this.touchChooser) return;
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
    this.dismissPointer = undefined;
    this.suppressNextDiagramClick = false;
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

  private moreInfoForKey = (clickKey: string): void => {
    if (!this.config) return;
    const entityKey = CLICK_KEY_TO_ENTITY[clickKey];
    if (!entityKey) return;
    const entityId = normalizeConfig(this.config).entities[entityKey];
    if (!entityId) return;
    this.dispatchEvent(
      new CustomEvent("hass-more-info", {
        bubbles: true,
        composed: true,
        detail: { entityId },
      }),
    );
  };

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
  private handleDiagramClick(event: MouseEvent): void {
    if (!this.isTouchClick(event)) return;
    const svg = this.renderRoot.querySelector<SVGSVGElement>("svg.flow-diagram");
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
      this.moreInfoForKey(result.target.key);
    } else {
      this.openTouchChooser(event, result.candidates);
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

  private openTouchChooser(event: MouseEvent, candidates: DiagramHitTarget[]): void {
    const shell = this.renderRoot.querySelector<HTMLElement>(".card-shell");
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
    };
  }

  private chooseTouchEntry(key: string): void {
    this.touchChooser = undefined;
    this.moreInfoForKey(key);
  }

  private renderTouchChooser(): TemplateResult | typeof nothing {
    const chooser = this.touchChooser;
    if (!chooser) return nothing;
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

  private isEntityClickable = (clickKey: string): boolean => {
    if (!this.config) return false;
    const entityKey = CLICK_KEY_TO_ENTITY[clickKey];
    return entityKey !== undefined && Boolean(normalizeConfig(this.config).entities[entityKey]);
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

  private renderMetric(
    label: string,
    value: string,
    entityKey: EntityKey,
    title?: string,
    status?: SystemPressureStatus,
  ): TemplateResult {
    const entityId = this.config ? normalizeConfig(this.config).entities[entityKey] : undefined;
    const content = html`
      <div class="metric-label">${label}</div>
      <div class="metric-value">${value}</div>
    `;

    return entityId
      ? html`
          <button
            class=${`metric${status ? ` metric--${status}` : ""}`}
            type="button"
            title=${title ?? `${label}: ${value}`}
            @click=${(): void =>
              this.moreInfoForKey(
                Object.entries(CLICK_KEY_TO_ENTITY).find(([, key]) => key === entityKey)?.[0] ?? "",
              )}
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

  private renderMetrics(state: ResolvedCardState): TemplateResult | typeof nothing {
    if (!this.config) return nothing;
    const normalized = normalizeConfig(this.config);
    const rendered: TemplateResult[] = [];

    if (normalized.entities.operation_mode && state.rawMode) {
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
      if (!normalized.entities[metric.entityKey]) continue;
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

    const calculatedCop = this.derivedCop(state);
    if (!normalized.entities.cop && calculatedCop) {
      rendered.splice(
        Math.min(3, rendered.length),
        0,
        this.renderMetric(
          `${localize("metric.cop", this.language)}*`,
          calculatedCop,
          "thermal_power",
          localize("metric.cop_calculated_hint", this.language),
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

    const normalized = normalizeConfig(this.config);
    const title = this.localizedTitle(normalized.title);
    const resolvedState = resolveCardState(stateSource, this.config);
    const animationsPaused = !normalized.animations || this.outsideViewport || this.documentHidden;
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
          <div class="flow-card-content">
            <div
              class="flow-diagram-frame"
              @pointerdown=${this.diagramPointerDown}
              @click=${this.diagramClick}
            >
              ${renderFlowDiagram({
                state: resolvedState,
                locale: this.language,
                onEntityClick: this.moreInfoForKey,
                isEntityClickable: this.isEntityClickable,
                animationsPaused,
                labelMode: normalized.label_mode,
                temperatureColoring: normalized.temperature_coloring,
                systemPressureLimits: normalized.system_pressure_limits,
                showLegend: normalized.show_legend,
              })}
            </div>
            ${this.renderMetrics(resolvedState)}
          </div>
          ${this.renderTouchChooser()}
        </article>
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
