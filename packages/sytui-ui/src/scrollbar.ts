import type { VirtualizationController } from "@sytui/controllers";
import {
  View as NativeView,
  type UICommonProps,
  type UIElement,
  type UILayoutStyle,
  type UIStyle,
} from "@sytui/jsx";

import { createActionBinding } from "./actions.ts";
import {
  cells,
  disableBindings,
  mergeInteraction,
  mergeLayout,
  mergeUIStyle,
  withRelationships,
  withRole,
} from "./component-helpers.ts";
import { boundedComponentId, cleanProps } from "./component-utils.ts";
import type { CatalogueComponent, UIPartStyles } from "./component-types.ts";
import { Text } from "./controls.ts";
import {
  createScrollBarModel,
  type ScrollBarGeometry,
  type ScrollBarModel,
  type ScrollBarOptions,
  type ScrollBarVisibility,
} from "./scroll-area.ts";
import { mergeUIClassName } from "./theme.ts";

export type { ScrollBarVisibility } from "./scroll-area.ts";

export type ScrollBarOrientation = "horizontal" | "vertical";

/** Caller-owned styles for the scrollbar surface and its cell-only parts. */
export type ScrollBarPartStyles = UIPartStyles<"root" | "track" | "thumb" | "corner">;

export interface ScrollBarProps extends UICommonProps {
  readonly label?: string;
  /** Reuse the immutable model projected by a ScrollArea. */
  readonly model?: ScrollBarModel;
  /** Alias for callers that name the model after the owning ScrollArea prop. */
  readonly scrollbar?: ScrollBarModel | ScrollBarOptions;
  /** Read content/viewport/offset from an existing ScrollArea controller. */
  readonly controller?: VirtualizationController;
  readonly contentSize?: number;
  readonly viewportSize?: number;
  readonly offset?: number;
  /** Track length in cells; viewportSize is used when omitted. */
  readonly trackSize?: number;
  /** Optional viewport dimensions used as a cell-only track fallback. */
  readonly columns?: number;
  readonly rows?: number;
  readonly orientation?: ScrollBarOrientation;
  readonly visibility?: ScrollBarVisibility;
  readonly disabled?: boolean;
  readonly scrollCommandId?: string;
  readonly trackCommandId?: string;
  readonly dragCommandId?: string;
  /** Add a one-cell end cap without changing the logical scroll geometry. */
  readonly showCorner?: boolean;
  readonly partStyles?: ScrollBarPartStyles;
}

/** A cell-sized track/thumb presentation over ScrollArea state. */
export const ScrollBar: CatalogueComponent<ScrollBarProps> = (props: ScrollBarProps): UIElement => {
  const options = normalizeOptions(props);
  const model = modelFor(options);
  const geometry = model.geometry;
  const baseId = options.id === undefined ? undefined : boundedComponentId(String(options.id));
  const showCorner = options.showCorner && geometry.trackSize > 0;
  const rootStyle = mergeUIStyle(options.style, options.partStyles?.root?.style);
  const unavailable =
    options.disabled ||
    rootStyle?.interaction?.disabled === true ||
    rootStyle?.interaction?.pointerEvents === "none";
  const interactive = geometry.interactive && !unavailable;
  const length = geometry.visible ? geometry.trackSize + (showCorner ? 1 : 0) : 0;
  const trackId = childId(baseId, "track");
  const thumbId = childId(baseId, "thumb");
  const cornerId = childId(baseId, "corner");
  const track = renderTrack({
    baseId,
    geometry,
    id: trackId,
    label: options.label,
    model,
    options,
    partStyle: options.partStyles?.track,
    thumbId,
    interactive,
  });
  const corner = showCorner
    ? renderCorner({
        id: cornerId,
        label: options.label,
        partStyle: options.partStyles?.corner,
        visible: geometry.visible,
      })
    : undefined;
  return NativeView(
    cleanProps({
      ...options.rest,
      id: options.id,
      className: mergeUIClassName(options.className, options.partStyles?.root?.className),
      label: options.label,
      children: corner === undefined ? [track] : [track, corner],
      style: rootStyleWithVisibility(
        mergeInteraction(
          mergeLayout(rootStyle, rootLayout(options.orientation, length, geometry.visible)),
          { disabled: unavailable, focusable: false },
        ),
        interactive,
      ),
      semantics: withRole(
        withRelationships(
          {
            ...options.semantics,
            value: options.semantics?.value ?? scrollBarValue(model),
            description:
              options.semantics?.description ??
              `${options.label} ${geometry.visibility} indicator; keyboard and wheel scrolling remain on the ScrollArea`,
          },
          [trackId, ...(corner === undefined ? [] : [cornerId])].filter(
            (id): id is string => id !== undefined,
          ),
        ),
        "region",
        options.label,
      ),
      bindings: unavailable ? disableBindings(options.bindings) : options.bindings,
    }),
  );
};

/** A one-cell cap that can be composed beside a vertical or horizontal bar. */
export const ScrollBarCorner: CatalogueComponent<UICommonProps> = (
  props: UICommonProps,
): UIElement => {
  const style = mergeInteraction(
    mergeLayout(props.style, { width: cells(1), height: cells(1), overflow: "clip" }),
    { disabled: props.style?.interaction?.disabled === true, focusable: false },
  );
  return NativeView(
    cleanProps({
      ...props,
      children: undefined,
      style,
      semantics: {
        ...props.semantics,
        role: "separator",
        name: props.semantics?.name ?? "scrollbar corner",
      },
    }),
  );
};

interface NormalizedOptions {
  readonly bindings: UICommonProps["bindings"];
  readonly className: UICommonProps["className"];
  readonly contentSize: number | undefined;
  readonly controller: VirtualizationController | undefined;
  readonly disabled: boolean;
  readonly id: UICommonProps["id"];
  readonly label: string;
  readonly offset: number | undefined;
  readonly orientation: ScrollBarOrientation;
  readonly partStyles: ScrollBarPartStyles | undefined;
  readonly rest: Readonly<Record<string, unknown>>;
  readonly scrollbar: ScrollBarModel | ScrollBarOptions | undefined;
  readonly semantics: UICommonProps["semantics"];
  readonly scrollCommandId: string;
  readonly showCorner: boolean;
  readonly style: UIStyle | undefined;
  readonly trackCommandId: string;
  readonly dragCommandId: string;
  readonly trackSize: number | undefined;
  readonly viewportSize: number | undefined;
  readonly columns: number | undefined;
  readonly rows: number | undefined;
  readonly visibility: ScrollBarVisibility | undefined;
}

function normalizeOptions(props: ScrollBarProps): NormalizedOptions {
  const {
    className,
    contentSize,
    controller,
    disabled = false,
    id,
    label = "scrollbar",
    model,
    offset,
    orientation = "vertical",
    partStyles,
    scrollbar,
    scrollCommandId = "scrollbar.scroll",
    showCorner = false,
    style,
    trackCommandId,
    dragCommandId,
    trackSize,
    viewportSize,
    columns,
    rows,
    visibility,
    children: _children,
    bindings,
    semantics,
    ...rest
  } = props;
  return {
    bindings,
    className,
    contentSize,
    controller,
    disabled,
    id,
    label,
    offset,
    orientation,
    partStyles,
    rest,
    scrollbar: model ?? scrollbar,
    scrollCommandId,
    showCorner,
    style,
    trackCommandId: trackCommandId ?? `${scrollCommandId}.track`,
    dragCommandId: dragCommandId ?? `${scrollCommandId}.drag`,
    trackSize,
    viewportSize,
    columns,
    rows,
    visibility,
    semantics,
  };
}

function modelFor(options: NormalizedOptions): ScrollBarModel {
  const controller = activeController(options.controller);
  const snapshot = controller?.snapshot;
  const source = options.scrollbar;
  const sourceModel = normalizeModel(source);
  const orientationSize = orientationDimension(options);
  const viewportSize = firstDefined(
    [sourceModel?.viewportSize, options.viewportSize, snapshot?.viewportSize, orientationSize],
    0,
  );
  const contentSize = firstDefined(
    [sourceModel?.contentSize, options.contentSize, snapshot?.itemCount],
    viewportSize,
  );
  const offset = firstDefined([sourceModel?.offset, options.offset, snapshot?.offset], 0);
  const orientationTrack =
    orientationSize === undefined
      ? undefined
      : Math.max(0, orientationSize - (options.showCorner ? 1 : 0));
  const requestedTrack = firstDefined(
    [options.trackSize, orientationTrack, sourceModel?.geometry.trackSize],
    options.showCorner ? Math.max(0, viewportSize - 1) : viewportSize,
  );
  const trackSize = Math.max(0, requestedTrack);
  const visibility = options.visibility ?? sourceModel?.visibility;
  if (sourceMatches(sourceModel, contentSize, viewportSize, offset, trackSize, visibility)) {
    return sourceModel;
  }
  const model = createScrollBarModel({
    contentSize,
    viewportSize,
    offset,
    trackSize,
    ...(visibility === undefined ? {} : { visibility }),
  });
  return model;
}

function normalizeModel(
  value: ScrollBarModel | ScrollBarOptions | undefined,
): ScrollBarModel | undefined {
  if (value === undefined) return undefined;
  if (isScrollBarModel(value)) return value;
  return createScrollBarModel(value);
}

function isScrollBarModel(value: ScrollBarModel | ScrollBarOptions): value is ScrollBarModel {
  return (
    typeof Reflect.get(value, "scrollTo") === "function" &&
    typeof Reflect.get(value, "dragThumb") === "function"
  );
}

function activeController(
  controller: VirtualizationController | undefined,
): VirtualizationController | undefined {
  if (controller === undefined) return undefined;
  const disposed: unknown = Reflect.get(controller, "disposed");
  if (disposed === true) return undefined;
  return controller;
}

function orientationDimension(options: NormalizedOptions): number | undefined {
  return options.orientation === "vertical" ? options.rows : options.columns;
}

function firstDefined(values: readonly (number | undefined)[], fallback: number): number {
  for (const value of values) {
    if (value !== undefined) return value;
  }
  return fallback;
}

function sourceMatches(
  source: ScrollBarModel | undefined,
  contentSize: number,
  viewportSize: number,
  offset: number,
  trackSize: number,
  visibility: ScrollBarVisibility | undefined,
): source is ScrollBarModel {
  return (
    source !== undefined &&
    source.contentSize === contentSize &&
    source.viewportSize === viewportSize &&
    source.offset === offset &&
    source.geometry.trackSize === trackSize &&
    (visibility === undefined || source.visibility === visibility)
  );
}

function rootLayout(
  orientation: ScrollBarOrientation,
  length: number,
  visible: boolean,
): UILayoutStyle {
  if (!visible) {
    return {
      direction: orientation === "vertical" ? "column" : "row",
      width: cells(0),
      height: cells(0),
      overflow: "clip",
    };
  }
  const boundedLength = visible ? Math.max(0, length) : 0;
  return orientation === "vertical"
    ? { direction: "column", width: cells(1), height: cells(boundedLength), overflow: "clip" }
    : { direction: "row", width: cells(boundedLength), height: cells(1), overflow: "clip" };
}

function renderTrack(options: {
  readonly baseId: string | undefined;
  readonly geometry: ScrollBarGeometry;
  readonly id: string | undefined;
  readonly label: string;
  readonly model: ScrollBarModel;
  readonly options: NormalizedOptions;
  readonly partStyle: ScrollBarPartStyles["track"];
  readonly thumbId: string | undefined;
  readonly interactive: boolean;
}): UIElement {
  const { geometry, model } = options;
  const visibleLength = geometry.visible ? geometry.trackSize : 0;
  const leading = geometry.visible ? geometry.thumbStart : 0;
  const trailing = Math.max(0, visibleLength - leading - geometry.thumbSize);
  const trackInteractive =
    options.interactive &&
    options.partStyle?.style?.interaction?.disabled !== true &&
    options.partStyle?.style?.interaction?.pointerEvents !== "none";
  const children = [
    spacer(options.baseId, "before", leading, options.options.orientation),
    renderThumb({
      geometry,
      id: options.thumbId,
      label: options.label,
      model,
      options: options.options,
      partStyle: options.options.partStyles?.thumb,
      interactive: trackInteractive,
    }),
    spacer(options.baseId, "after", trailing, options.options.orientation),
  ];
  const trackStyle = mergeInteraction(
    mergeLayout(
      options.partStyle?.style,
      trackLayout(options.options.orientation, visibleLength, geometry.visible),
    ),
    {
      disabled:
        !options.interactive ||
        options.partStyle?.style?.interaction?.disabled === true ||
        options.partStyle?.style?.interaction?.pointerEvents === "none",
      focusable: false,
    },
  );
  return NativeView(
    cleanProps({
      id: options.id,
      className: mergeUIClassName("fg-muted", options.partStyle?.className),
      label: `${options.label} track`,
      children,
      style: rootStyleWithVisibility(trackStyle, trackInteractive),
      semantics: withRole(
        {
          name: `${options.label} track`,
          value: scrollBarValue(model),
          state: { disabled: !trackInteractive },
        },
        "separator",
        `${options.label} track`,
      ),
      bindings: [
        createActionBinding({
          commandId: options.options.trackCommandId,
          title: `page ${options.label}`,
          disabled: !trackInteractive,
          keyboardRoutes: Object.freeze([]),
          pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
        }),
      ],
    }),
  );
}

function renderThumb(options: {
  readonly geometry: ScrollBarGeometry;
  readonly id: string | undefined;
  readonly label: string;
  readonly model: ScrollBarModel;
  readonly options: NormalizedOptions;
  readonly partStyle: ScrollBarPartStyles["thumb"];
  readonly interactive: boolean;
}): UIElement {
  const { geometry, model } = options;
  const length = geometry.visible ? geometry.thumbSize : 0;
  const thumbStyle = mergeInteraction(
    mergeLayout(
      options.partStyle?.style,
      trackLayout(options.options.orientation, length, geometry.visible),
    ),
    {
      disabled:
        !options.interactive ||
        options.partStyle?.style?.interaction?.disabled === true ||
        options.partStyle?.style?.interaction?.pointerEvents === "none",
      focusable:
        options.interactive &&
        options.partStyle?.style?.interaction?.disabled !== true &&
        options.partStyle?.style?.interaction?.pointerEvents !== "none",
    },
  );
  const thumbInteractive =
    options.interactive &&
    options.partStyle?.style?.interaction?.disabled !== true &&
    options.partStyle?.style?.interaction?.pointerEvents !== "none";
  const glyph = options.options.orientation === "vertical" ? "█" : "█";
  return NativeView(
    cleanProps({
      id: options.id,
      className: mergeUIClassName("fg-accent", options.partStyle?.className),
      label: `${options.label} thumb`,
      children: TextFill(glyph, length),
      style: rootStyleWithVisibility(thumbStyle, thumbInteractive),
      semantics: withRole(
        {
          name: `${options.label} thumb`,
          description: `drag ${options.label} to scroll`,
          value: scrollBarValue(model),
          state: { disabled: !thumbInteractive },
        },
        "separator",
        `${options.label} thumb`,
      ),
      bindings: [
        createActionBinding({
          commandId: options.options.dragCommandId,
          title: `drag ${options.label}`,
          disabled: !thumbInteractive,
          keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Escape"]) }]),
          pointerRoutes: Object.freeze([{ gesture: "drag", button: "primary" }]),
        }),
      ],
    }),
  );
}

function renderCorner(options: {
  readonly id: string | undefined;
  readonly label: string;
  readonly partStyle: ScrollBarPartStyles["corner"];
  readonly visible: boolean;
}): UIElement {
  const style = mergeInteraction(
    mergeLayout(
      options.partStyle?.style,
      options.visible
        ? { width: cells(1), height: cells(1), overflow: "clip" }
        : { width: cells(0), height: cells(0), overflow: "clip" },
    ),
    { disabled: true, focusable: false },
  );
  return NativeView(
    cleanProps({
      id: options.id,
      className: mergeUIClassName("fg-muted", options.partStyle?.className),
      label: `${options.label} corner`,
      children: undefined,
      style: rootStyleWithVisibility(style, options.visible),
      semantics: withRole(
        { name: `${options.label} corner`, state: { disabled: true } },
        "separator",
        `${options.label} corner`,
      ),
    }),
  );
}

function spacer(
  baseId: string | undefined,
  edge: "before" | "after",
  length: number,
  orientation: ScrollBarOrientation,
): UIElement {
  return NativeView(
    cleanProps({
      id: childId(baseId, edge),
      style: {
        layout: trackLayout(orientation, length, length > 0),
        interaction: { disabled: true, focusable: false, pointerEvents: "none" },
      },
    }),
  );
}

function childId(ownerId: string | undefined, part: string): string | undefined {
  return ownerId === undefined ? undefined : boundedComponentId(`${ownerId}:${part}`);
}

function trackLayout(
  orientation: ScrollBarOrientation,
  length: number,
  visible = true,
): UILayoutStyle {
  if (!visible) {
    return {
      direction: orientation === "vertical" ? "column" : "row",
      width: cells(0),
      height: cells(0),
      overflow: "clip",
    };
  }
  return orientation === "vertical"
    ? { direction: "column", width: cells(1), height: cells(length), overflow: "clip" }
    : { direction: "row", width: cells(length), height: cells(1), overflow: "clip" };
}

function TextFill(glyph: string, length: number): UIElement {
  return Text({ text: glyph.repeat(Math.max(0, length)) });
}

function rootStyleWithVisibility(style: UIStyle, pointerEvents: boolean): UIStyle {
  return {
    ...style,
    interaction: {
      ...style.interaction,
      pointerEvents: pointerEvents ? (style.interaction?.pointerEvents ?? "auto") : "none",
    },
  };
}

function scrollBarValue(model: ScrollBarModel): string {
  return `${String(model.offset)} of ${String(model.contentSize)}`;
}
