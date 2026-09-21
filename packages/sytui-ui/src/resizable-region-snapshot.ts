import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";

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
import { Text } from "./controls.ts";
import {
  contentPartStyle,
  regionGeometry,
  rootDimensions,
  type RegionGeometry,
} from "./resizable-region-geometry.ts";
import { handleSurface, resizePointerAffordances } from "./resizable-region-resize.ts";
import {
  normalizeRegion,
  type NormalizedRegion,
  type ResizableRegionProps,
} from "./resizable-region-state.ts";
import { leadingHandle } from "./resizable-region-validation.ts";
import { mergeUIClassName, UI_THEME_CLASS_NAMES } from "./theme.ts";

export function renderRegion(props: ResizableRegionProps): UIElement {
  const options = normalizeRegion(props);
  const geometry = regionGeometry(options);
  const rootStyle = mergeUIStyle(options.style, options.partStyles?.root?.style);
  const unavailable = options.disabled || rootStyle?.interaction?.disabled === true;
  const baseId = boundedComponentId(String(options.id ?? "resizable-region"));
  const contentId = `${baseId}:content`;
  const handleId = `${baseId}:handle`;
  const { content, handle } = regionChildren({
    options,
    geometry,
    contentId,
    handleId,
    disabled: unavailable,
  });
  return regionRoot({
    options,
    geometry,
    rootStyle,
    unavailable,
    contentId,
    handleId,
    content,
    handle,
  });
}

function regionChildren(options: {
  readonly options: NormalizedRegion;
  readonly geometry: RegionGeometry;
  readonly contentId: string;
  readonly handleId: string;
  readonly disabled: boolean;
}): { readonly content: UIElement; readonly handle: UIElement } {
  const { options: source, geometry } = options;
  const contentDisabled =
    options.disabled || source.partStyles?.content?.style?.interaction?.disabled === true;
  const content =
    source.children === undefined ||
    source.children === null ||
    source.children === false ||
    source.children === ""
      ? Text({ text: `${source.label} empty`, tone: "muted" })
      : source.children;
  const contentSurface = NativeView(
    cleanProps({
      id: options.contentId,
      className: source.partStyles?.content?.className,
      children: content,
      style: mergeInteraction(contentPartStyle(geometry, source.partStyles?.content?.style), {
        disabled: contentDisabled,
        focusable: false,
      }),
      semantics: withRole(
        { state: { disabled: contentDisabled } },
        "region",
        `${source.label} content`,
      ),
    }),
  );
  const handle = handleSurface({
    id: options.handleId,
    label: source.handleLabel,
    axis: geometry.axis,
    edge: geometry.edge,
    corner: geometry.corner,
    horizontalEdge: geometry.horizontalEdge,
    verticalEdge: geometry.verticalEdge,
    disabled: options.disabled,
    bindings: source.handleBindings,
    partStyles: source.partStyles?.handle,
    resizeCommandId: source.resizeCommandId,
    decreaseCommandId: source.decreaseCommandId,
    increaseCommandId: source.increaseCommandId,
    resetCommandId: source.resetCommandId,
    cancelCommandId: source.cancelCommandId,
    resizeStep: source.resizeStep,
  });
  return { content: contentSurface, handle };
}

function regionRoot(options: {
  readonly options: NormalizedRegion;
  readonly geometry: RegionGeometry;
  readonly rootStyle: UICommonProps["style"];
  readonly unavailable: boolean;
  readonly contentId: string;
  readonly handleId: string;
  readonly content: UIElement;
  readonly handle: UIElement;
}): UIElement {
  const { options: source, geometry } = options;
  const children = geometry.corner
    ? cornerChildren(options)
    : leadingHandle(geometry.edge)
      ? [options.handle, options.content]
      : [options.content, options.handle];
  return NativeView(
    cleanProps({
      ...source.rest,
      id: source.id,
      className: mergeUIClassName(
        mergeUIClassName(
          options.rootStyle?.recipe === undefined ? UI_THEME_CLASS_NAMES["ui-surface"] : undefined,
          source.className,
        ),
        source.partStyles?.root?.className,
      ),
      label: source.label,
      children,
      style: mergeInteraction(
        mergeLayout(options.rootStyle, {
          direction: geometry.axis === "horizontal" ? "row" : "column",
          overflow: options.rootStyle?.layout?.overflow ?? "clip",
          ...rootDimensions(geometry),
        }),
        { disabled: options.unavailable, focusable: false },
      ),
      semantics: withRole(
        withRelationships(
          {
            ...source.semantics,
            value:
              source.semantics?.value ??
              `${geometry.axis} ${
                geometry.corner
                  ? `${geometry.verticalEdge ?? "bottom"}-${geometry.horizontalEdge ?? "right"}`
                  : geometry.edge
              }`,
            state: { ...source.semantics?.state, disabled: options.unavailable },
          },
          [options.contentId, options.handleId],
        ),
        "region",
        source.label,
      ),
      bindings: options.unavailable ? disableBindings(source.bindings) : source.bindings,
    }),
  );
}

function cornerChildren(options: {
  readonly options: NormalizedRegion;
  readonly geometry: RegionGeometry;
  readonly content: UIElement;
  readonly handle: UIElement;
  readonly unavailable: boolean;
}): readonly UIElement[] {
  const { geometry } = options;
  const affordances =
    options.options.handleBindings === undefined
      ? resizePointerAffordances(
          { ...options.options, label: options.options.handleLabel },
          options.unavailable,
        )
      : Object.freeze([]);
  const left = geometry.horizontalEdge === "left";
  const spacer = NativeView(
    cleanProps({
      children: affordances.length === 0 ? undefined : affordances,
      style: {
        layout: {
          direction: "row",
          width: cells(Math.max(0, geometry.contentWidth)),
          height: cells(1),
          justify: left ? "start" : "end",
          overflow: "clip",
        },
      },
    }),
  );
  const top = geometry.verticalEdge === "top";
  const handleRow = NativeView(
    cleanProps({
      children: left ? [options.handle, spacer] : [spacer, options.handle],
      style: {
        layout: {
          direction: "row",
          width: cells(geometry.totalWidth),
          height: cells(1),
          overflow: "clip",
        },
      },
    }),
  );
  return top ? [handleRow, options.content] : [options.content, handleRow];
}
