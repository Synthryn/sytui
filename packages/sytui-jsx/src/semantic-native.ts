import type { DeclaredStyle, PrimitiveProps } from "@sytui/spec";

import type { UIElement, UIPropValue } from "./types.ts";

interface SemanticNativeDraft {
  readonly nativeElement: UIElement;
}

export function nativeElementForHostIdentity(
  identity: string,
  drafts: ReadonlyMap<string, SemanticNativeDraft>,
): UIElement {
  const draft = drafts.get(identity);
  if (draft === undefined) throw new Error(`native host identity ${identity} is missing`);
  return draft.nativeElement;
}

export function nativeElementForDraft(
  element: UIElement,
  props: PrimitiveProps,
  style: DeclaredStyle,
  drafts: ReadonlyMap<string, SemanticNativeDraft>,
  hostIdentity: string,
): UIElement {
  const children = element.children.map((child, index) => {
    const childIdentity = childHostIdentity(hostIdentity, child, index);
    return nativeElementForHostIdentity(childIdentity, drafts);
  });
  const resolvedProps: { [key: string]: UIPropValue } = {};
  for (const [name, value] of Object.entries(element.props)) {
    if (name === "className" || name === "responsive" || name === "style") continue;
    resolvedProps[name] = value;
  }
  switch (props.kind) {
    case "input":
      resolvedProps.value = props.value;
      resolvedProps.placeholder = props.placeholder;
      // The native retained tree has no input-specific paint node. Keep the
      // semantic value while exposing its display text to the native layout
      // engine's view measurement and frame pipeline.
      resolvedProps.text = props.value.length === 0 ? props.placeholder : props.value;
      break;
    case "text":
      resolvedProps.text = props.text;
      break;
    case "view":
      resolvedProps.label = props.label;
      break;
    case "custom-surface":
    case "portal":
    case "scroll-area":
      break;
    case "overlay":
      // The overlay's children size to their native content instead of the
      // surrounding flow width before explicit placement is admitted.
      resolvedProps.overlay = true;
      break;
  }
  resolvedProps.style = styleForNative(style);
  return Object.freeze({
    ...element,
    props: Object.freeze(resolvedProps),
    children: Object.freeze(children),
  });
}

function styleForNative(style: DeclaredStyle): UIPropValue {
  return Object.freeze({
    layout: Object.freeze({
      direction: style.layout.direction,
      width: lengthForNative(style.layout.width),
      height: lengthForNative(style.layout.height),
      gap: style.layout.gap,
      padding: style.layout.padding,
      overflow: style.layout.overflow,
    }),
    paint: Object.freeze({
      foreground: style.paint.foreground,
      background: style.paint.background,
      emphasis: Object.freeze([...style.paint.emphasis]),
    }),
    interaction: Object.freeze({
      disabled: style.interaction.disabled,
      focusable: style.interaction.focusable,
      pointerEvents: style.interaction.pointerEvents,
    }),
  });
}

function lengthForNative(value: DeclaredStyle["layout"]["width"]): UIPropValue {
  switch (value.kind) {
    case "auto":
      return Object.freeze({ kind: "auto" });
    case "cells":
      return Object.freeze({ kind: "cells", value: value.value });
    case "percent":
      return Object.freeze({ kind: "percent", basisPoints: value.basisPoints });
    case "fraction":
      return Object.freeze({ kind: "fraction", weight: value.weight });
  }
}

function childHostIdentity(parentIdentity: string, child: UIElement, index: number): string {
  return `${parentIdentity}/${child.key === null ? `index:${index}` : `key:${encodeURIComponent(child.key)}`}`;
}
