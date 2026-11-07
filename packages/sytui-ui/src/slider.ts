import type { UnicodeProfileId } from "@sytui/core";
import {
  View as NativeView,
  type UIChild,
  type UICommonProps,
  type UIElement,
  type UIStyle,
} from "@sytui/jsx";
import { createActionBinding } from "./actions.ts";
import {
  cells,
  disableBindings,
  fraction,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRole,
} from "./component-helpers.ts";
import { applyPartStyle, boundedComponentId, cleanProps } from "./component-utils.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { boundedText, formatNumber } from "./catalogue-phase2-shared.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";
import { Text } from "./controls.ts";

export const DEFAULT_SLIDER_WIDTH = 24;
export const MAX_SLIDER_WIDTH = 128;
export const MAX_SLIDER_LABEL_LENGTH = 4_096;
export const MAX_SLIDER_ERROR_LENGTH = 4_096;

export type SliderPartStyles = UIPartStyles<"root" | "track" | "fill" | "thumb" | "value">;

export interface SliderProps extends UICommonProps {
  /** Controlled value. The nearest step inside min/max is rendered. */
  readonly value?: number;
  /** Initial value projection used when value is omitted. */
  readonly defaultValue?: number;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly label?: string;
  readonly disabled?: boolean;
  /** Loading sliders retain their value but do not emit actions. */
  readonly loading?: boolean;
  /** Bounded validation text included in the accessible description. */
  readonly error?: string;
  /** Keep the track, thumb, and state readable without colour. */
  readonly noColor?: boolean;
  /** Terminal columns supplied to the responsive layout boundary. */
  readonly columns?: number;
  /** Maximum cells used by the track before the value suffix. */
  readonly width?: number;
  readonly showValue?: boolean;
  readonly unicodeProfile?: UnicodeProfileId;
  /** Alias for the pointer activation command on the track. */
  readonly commandId?: string;
  readonly decreaseCommandId?: string;
  readonly increaseCommandId?: string;
  readonly minCommandId?: string;
  readonly maxCommandId?: string;
  readonly setCommandId?: string;
  readonly trackCommandId?: string;
  readonly dragCommandId?: string;
  readonly partStyles?: SliderPartStyles;
}

interface SliderModel {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly value: number;
  readonly ratio: number;
}

/** Normalize a slider value without allowing NaN, infinity, or floating drift. */
export function normalizeSliderValue(
  value: number | undefined,
  min = 0,
  max = 100,
  step = 1,
): number {
  const safeMin = finite(min, 0);
  const requestedMax = finite(max, safeMin + 1);
  const safeMax = requestedMax > safeMin ? requestedMax : safeMin + 1;
  const safeStep = normalizedStep(step, safeMax - safeMin);
  const requested = clamp(finite(value, safeMin), safeMin, safeMax);
  if (requested <= safeMin) return safeMin;
  if (requested >= safeMax) return safeMax;
  const snapped = safeMin + Math.round((requested - safeMin) / safeStep) * safeStep;
  return cleanNumber(clamp(snapped, safeMin, safeMax));
}

/** A controlled, terminal-sized slider whose host owns value updates. */
export const Slider: CatalogueComponent<SliderProps> = (props: SliderProps): UIElement => {
  const columns = props.columns;
  if (columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Slider(resolvedProps));
  }
  return renderSlider({ ...props, columns });
};

function renderSlider(props: SliderProps & { readonly columns: number }): UIElement {
  return sliderView(normalizeSlider(props));
}

type SliderRest = Omit<
  SliderProps,
  | "children"
  | "className"
  | "value"
  | "defaultValue"
  | "min"
  | "max"
  | "step"
  | "label"
  | "disabled"
  | "loading"
  | "error"
  | "noColor"
  | "columns"
  | "width"
  | "showValue"
  | "unicodeProfile"
  | "commandId"
  | "decreaseCommandId"
  | "increaseCommandId"
  | "minCommandId"
  | "maxCommandId"
  | "setCommandId"
  | "trackCommandId"
  | "dragCommandId"
  | "partStyles"
>;

interface NormalizedSlider {
  readonly children: UICommonProps["children"];
  readonly className: UICommonProps["className"];
  readonly decreaseCommandId: string;
  readonly disabled: boolean;
  readonly dragCommandId: string;
  readonly error: string | undefined;
  readonly fillId: string | undefined;
  readonly geometry: SliderGeometry;
  readonly increaseCommandId: string;
  readonly label: string;
  readonly loading: boolean;
  readonly maxCommandId: string;
  readonly minCommandId: string;
  readonly model: SliderModel;
  readonly noColor: boolean;
  readonly partStyles: SliderPartStyles | undefined;
  readonly rest: SliderRest;
  readonly rootStyle: UIStyle | undefined;
  readonly showValue: boolean;
  readonly sourceValueLabel: string;
  readonly statusLabel: string;
  readonly trackCommandId: string;
  readonly trackId: string | undefined;
  readonly thumbId: string | undefined;
}

function normalizeSlider(props: SliderProps & { readonly columns: number }): NormalizedSlider {
  const {
    children,
    className: sourceClassName,
    value: sourceValue,
    defaultValue,
    min: sourceMin = 0,
    max: sourceMax = 100,
    step: sourceStep = 1,
    label: sourceLabel = "slider",
    disabled = false,
    loading = false,
    error: sourceError,
    noColor = false,
    columns,
    width = DEFAULT_SLIDER_WIDTH,
    showValue = true,
    unicodeProfile: _unicodeProfile,
    commandId,
    decreaseCommandId = "slider.decrease",
    increaseCommandId = "slider.increase",
    minCommandId = "slider.min",
    maxCommandId = "slider.max",
    setCommandId,
    trackCommandId,
    dragCommandId = "slider.drag",
    partStyles,
    ...rest
  } = props;
  const label = boundedText(sourceLabel, MAX_SLIDER_LABEL_LENGTH, "slider");
  const error = normalizeMessage(sourceError);
  const model = sliderModel({
    defaultValue,
    max: sourceMax,
    min: sourceMin,
    step: sourceStep,
    value: sourceValue,
  });
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  const unavailable = loading || disabledByAuthoring(disabled, rootStyle, rest.semantics);
  const safeColumns = boundedColumns(columns);
  const valueLabel = formatNumber(model.value);
  const statusLabel = loading
    ? `${valueLabel} loading`
    : error === undefined
      ? valueLabel
      : `${valueLabel} error: ${error}`;
  const trackLength = sliderTrackWidth(safeColumns, width, showValue, statusLabel);
  const geometry = sliderGeometry(model.ratio, trackLength);
  const trackId = childId(rest.id, "track");
  const fillId = childId(rest.id, "fill");
  const thumbId = childId(rest.id, "thumb");
  const resolvedTrackCommandId = trackCommandId ?? setCommandId ?? commandId ?? "slider.set";
  const resolvedDragCommandId = dragCommandId ?? `${resolvedTrackCommandId}.drag`;
  return {
    children,
    className: sourceClassName,
    decreaseCommandId,
    disabled: unavailable,
    dragCommandId: resolvedDragCommandId,
    error,
    fillId,
    geometry,
    increaseCommandId,
    label,
    loading,
    maxCommandId,
    minCommandId,
    model,
    noColor,
    partStyles,
    rest,
    rootStyle,
    showValue,
    sourceValueLabel: valueLabel,
    statusLabel,
    trackCommandId: resolvedTrackCommandId,
    trackId,
    thumbId,
  };
}

function sliderView(options: NormalizedSlider): UIElement {
  const track = sliderTrack({
    disabled: options.disabled,
    fillId: options.fillId,
    geometry: options.geometry,
    label: options.label,
    noColor: options.noColor,
    partStyles: options.partStyles,
    trackCommandId: options.trackCommandId,
    trackId: options.trackId,
    dragCommandId: options.dragCommandId,
    thumbId: options.thumbId,
    value: options.model.value,
  });
  const value = options.showValue
    ? applyPartStyle(Text({ text: options.statusLabel }), options.partStyles?.value)
    : undefined;
  return NativeView(
    cleanProps({
      ...options.rest,
      children: [
        track,
        value,
        ...(options.children === undefined ? [] : [options.children]),
      ].filter((child): child is UIChild => child !== undefined),
      className: sliderClassName(
        options.className,
        options.rootStyle,
        options.noColor,
        options.disabled,
        options.partStyles,
      ),
      label: options.label,
      style: mergeInteraction(
        mergeLayout(options.rootStyle, {
          direction: options.rootStyle?.layout?.direction ?? "row",
          width: options.rootStyle?.layout?.width ?? fraction(1),
          overflow: options.rootStyle?.layout?.overflow ?? "clip",
        }),
        { disabled: options.disabled, focusable: true },
      ),
      semantics: withRole(
        {
          ...options.rest.semantics,
          value: options.rest.semantics?.value ?? options.sourceValueLabel,
          description: sliderDescription(
            options.rest.semantics?.description,
            options.model,
            options.loading,
            options.error,
          ),
          state: { ...options.rest.semantics?.state, disabled: options.disabled },
        },
        "region",
        options.label,
      ),
      bindings: sliderKeyboardBindings({
        bindings: options.rest.bindings,
        decreaseCommandId: options.decreaseCommandId,
        disabled: options.disabled,
        increaseCommandId: options.increaseCommandId,
        label: options.label,
        maxCommandId: options.maxCommandId,
        minCommandId: options.minCommandId,
        step: options.model.step,
      }),
    }),
  );
}

function sliderModel(options: {
  readonly defaultValue: number | undefined;
  readonly max: number;
  readonly min: number;
  readonly step: number;
  readonly value: number | undefined;
}): SliderModel {
  const min = finite(options.min, 0);
  const requestedMax = finite(options.max, min + 1);
  const max = requestedMax > min ? requestedMax : min + 1;
  const step = normalizedStep(options.step, max - min);
  const value = normalizeSliderValue(options.value ?? options.defaultValue, min, max, step);
  return {
    min,
    max,
    step,
    value,
    ratio: max === min ? 0 : (value - min) / (max - min),
  };
}

function sliderTrack(options: {
  readonly disabled: boolean;
  readonly fillId: string | undefined;
  readonly geometry: SliderGeometry;
  readonly label: string;
  readonly noColor: boolean;
  readonly partStyles: SliderPartStyles | undefined;
  readonly trackCommandId: string;
  readonly trackId: string | undefined;
  readonly dragCommandId: string;
  readonly thumbId: string | undefined;
  readonly value: number;
}): UIElement {
  const trackDisabled =
    options.disabled ||
    options.partStyles?.track?.style?.interaction?.disabled === true ||
    options.partStyles?.track?.style?.interaction?.pointerEvents === "none";
  const trackStyle = mergeInteraction(
    mergeUIStyle(
      {
        layout: {
          direction: "row",
          width: cells(options.geometry.width),
          height: cells(1),
          overflow: "clip",
        },
        interaction: { disabled: trackDisabled, focusable: false },
        ...(options.noColor ? {} : { paint: { background: "border", foreground: "border" } }),
      },
      options.partStyles?.track?.style,
    ) ?? {},
    { disabled: trackDisabled, focusable: false },
  );
  const fill = sliderFill(options);
  const thumb = sliderThumb(options);
  const empty = sliderEmpty(options);
  return NativeView(
    cleanProps({
      id: options.trackId,
      className: mergeUIClassName(
        options.noColor ? undefined : "fg-muted",
        options.partStyles?.track?.className,
      ),
      label: `${options.label} track`,
      children: [fill, thumb, empty].filter((child): child is UIElement => child !== undefined),
      style: trackStyle,
      semantics: withRole(
        {
          value: formatNumber(options.value),
          state: { disabled: trackDisabled },
        },
        "separator",
        `${options.label} track`,
      ),
      bindings: trackDisabled
        ? disableBindings(trackBindings(options.trackCommandId, options.dragCommandId, true))
        : trackBindings(options.trackCommandId, options.dragCommandId, false),
    }),
  );
}

function sliderFill(options: {
  readonly disabled: boolean;
  readonly fillId: string | undefined;
  readonly geometry: SliderGeometry;
  readonly noColor: boolean;
  readonly partStyles: SliderPartStyles | undefined;
}): UIElement | undefined {
  if (options.geometry.fillWidth === 0) return undefined;
  const style = mergeInteraction(
    mergeUIStyle(
      {
        layout: { width: cells(options.geometry.fillWidth), height: cells(1), overflow: "clip" },
        interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        ...(options.noColor ? {} : { paint: { background: "accent", foreground: "accent" } }),
      },
      options.partStyles?.fill?.style,
    ) ?? {},
    { disabled: true, focusable: false },
  );
  return NativeView(
    cleanProps({
      id: options.fillId,
      className: options.partStyles?.fill?.className,
      children: Text({
        text: options.geometry.filled === 0 ? " " : "=".repeat(options.geometry.filled),
        selectable: false,
        style: { interaction: { pointerEvents: "none" } },
      }),
      label: "slider fill",
      style,
    }),
  );
}

function sliderThumb(options: {
  readonly disabled: boolean;
  readonly geometry: SliderGeometry;
  readonly label: string;
  readonly noColor: boolean;
  readonly partStyles: SliderPartStyles | undefined;
  readonly dragCommandId: string;
  readonly thumbId: string | undefined;
  readonly value: number;
}): UIElement {
  const partStyle = options.partStyles?.thumb;
  const thumbDisabled =
    options.disabled ||
    partStyle?.style?.interaction?.disabled === true ||
    partStyle?.style?.interaction?.pointerEvents === "none";
  const style = mergeInteraction(
    mergeUIStyle(
      {
        layout: { width: cells(1), height: cells(1), overflow: "clip" },
        interaction: { disabled: thumbDisabled, focusable: !thumbDisabled },
        ...(options.noColor ? {} : { paint: { background: "accent", foreground: "accent" } }),
      },
      partStyle?.style,
    ) ?? {},
    { disabled: thumbDisabled, focusable: !thumbDisabled },
  );
  return NativeView(
    cleanProps({
      id: options.thumbId,
      className: mergeUIClassName(options.noColor ? undefined : "fg-accent", partStyle?.className),
      children: Text({
        text: "|",
        selectable: false,
        style: { interaction: { pointerEvents: "none" } },
      }),
      label: `${options.label} thumb`,
      style,
      semantics: withRole(
        { value: formatNumber(options.value), state: { disabled: thumbDisabled } },
        "separator",
        `${options.label} thumb`,
      ),
      bindings: [
        createActionBinding({
          commandId: options.dragCommandId,
          title: `drag ${options.label}`,
          disabled: thumbDisabled,
          keyboardRoutes: Object.freeze([]),
          pointerRoutes: Object.freeze([{ gesture: "drag", button: "primary" }]),
        }),
      ],
    }),
  );
}

function sliderEmpty(options: {
  readonly geometry: SliderGeometry;
  readonly noColor: boolean;
}): UIElement | undefined {
  if (options.geometry.empty === 0) return undefined;
  return NativeView(
    cleanProps({
      children:
        options.geometry.empty === 0
          ? undefined
          : Text({
              text: "-".repeat(options.geometry.empty),
              selectable: false,
              style: { interaction: { pointerEvents: "none" } },
            }),
      style: {
        layout: { width: cells(options.geometry.empty), height: cells(1), overflow: "clip" },
        interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        ...(options.noColor ? {} : { paint: { foreground: "muted" } }),
      },
    }),
  );
}

function trackBindings(
  trackCommandId: string,
  dragCommandId: string,
  disabled: boolean,
): readonly ReturnType<typeof createActionBinding>[] {
  return Object.freeze([
    createActionBinding({
      commandId: trackCommandId,
      title: "set slider value",
      disabled,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
    }),
    createActionBinding({
      commandId: dragCommandId,
      title: "drag slider",
      disabled,
      keyboardRoutes: Object.freeze([]),
      pointerRoutes: Object.freeze([{ gesture: "drag", button: "primary" }]),
    }),
  ]);
}

function sliderKeyboardBindings(options: {
  readonly bindings: UICommonProps["bindings"];
  readonly decreaseCommandId: string;
  readonly disabled: boolean;
  readonly increaseCommandId: string;
  readonly label: string;
  readonly maxCommandId: string;
  readonly minCommandId: string;
  readonly step: number;
}): UICommonProps["bindings"] {
  if (options.bindings !== undefined) {
    return options.disabled ? disableBindings(options.bindings) : options.bindings;
  }
  const step = formatNumber(options.step);
  return Object.freeze([
    createActionBinding({
      commandId: options.decreaseCommandId,
      title: `decrease ${options.label} by ${step}`,
      disabled: options.disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowLeft"]) }),
        Object.freeze({ keys: Object.freeze(["ArrowDown"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.increaseCommandId,
      title: `increase ${options.label} by ${step}`,
      disabled: options.disabled,
      keyboardRoutes: Object.freeze([
        Object.freeze({ keys: Object.freeze(["ArrowRight"]) }),
        Object.freeze({ keys: Object.freeze(["ArrowUp"]) }),
      ]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.minCommandId,
      title: `minimum ${options.label}`,
      disabled: options.disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["Home"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
    createActionBinding({
      commandId: options.maxCommandId,
      title: `maximum ${options.label}`,
      disabled: options.disabled,
      keyboardRoutes: Object.freeze([Object.freeze({ keys: Object.freeze(["End"]) })]),
      pointerRoutes: Object.freeze([]),
    }),
  ]);
}

interface SliderGeometry {
  readonly empty: number;
  readonly filled: number;
  readonly fillWidth: number;
  readonly width: number;
}

function sliderGeometry(ratio: number, width: number): SliderGeometry {
  const safeWidth = Math.max(1, width);
  const thumb =
    safeWidth === 1 ? 0 : Math.min(safeWidth - 1, Math.max(0, Math.round(ratio * (safeWidth - 1))));
  const fillWidth = thumb;
  const empty = Math.max(0, safeWidth - fillWidth - 1);
  return { empty, filled: fillWidth, fillWidth, width: safeWidth };
}

function sliderTrackWidth(
  columns: number,
  requested: number,
  showValue: boolean,
  value: string,
): number {
  const safeRequested = Number.isSafeInteger(requested)
    ? Math.max(1, Math.min(MAX_SLIDER_WIDTH, requested))
    : DEFAULT_SLIDER_WIDTH;
  const valueWidth = showValue ? value.length + 1 : 0;
  return Math.max(1, Math.min(safeRequested, columns - valueWidth));
}

function sliderClassName(
  source: UICommonProps["className"],
  style: UIStyle | undefined,
  noColor: boolean,
  disabled: boolean,
  partStyles: SliderPartStyles | undefined,
): UICommonProps["className"] {
  const defaults =
    style?.recipe !== undefined
      ? undefined
      : noColor
        ? "row p-0 bold focus:inverse hover:inverse disabled:dim"
        : UI_THEME_CLASS_NAMES["ui-status"];
  return mergeUIClassName(
    mergeUIClassName(
      mergeUIClassName(defaults, disabled ? (noColor ? "dim" : "dim fg-muted") : undefined),
      source,
    ),
    partStyles?.root?.className,
  );
}

function sliderDescription(
  source: string | undefined,
  model: SliderModel,
  loading: boolean,
  error: string | undefined,
): string {
  const base =
    source ??
    `${formatNumber(model.value)} of ${formatNumber(model.min)}–${formatNumber(model.max)}`;
  return [
    base,
    loading ? "loading" : undefined,
    error === undefined ? undefined : `error: ${error}`,
  ]
    .filter((part): part is string => part !== undefined)
    .join("; ");
}

function childId(owner: UICommonProps["id"], part: string): string | undefined {
  return owner === undefined ? undefined : boundedComponentId(`${String(owner)}:${part}`);
}

function disabledByAuthoring(
  disabled: boolean,
  style: UIStyle | undefined,
  semantics: UICommonProps["semantics"],
): boolean {
  return disabled || style?.interaction?.disabled === true || semantics?.state?.disabled === true;
}

function normalizeMessage(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const normalized = boundedText(value, MAX_SLIDER_ERROR_LENGTH, "");
  return normalized.length === 0 ? undefined : normalized;
}

function finite(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? value : fallback;
}

function normalizedStep(value: number, span: number): number {
  const safeSpan = span > 0 && Number.isFinite(span) ? span : 1;
  if (!Number.isFinite(value) || value <= 0) return Math.min(1, safeSpan);
  return Math.min(value, safeSpan);
}

function cleanNumber(value: number): number {
  return Number(value.toFixed(12));
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
