import { copyDefaultTextSelection } from "./text-selection-intent.ts";
import {
  DEFAULT_THEME,
  resolveStyleEnvironment,
  resolveTheme,
  type CompiledDeclaredStyle,
  type StyleEnvironment,
  type StylePaintIR,
  type StyleTheme,
} from "@sytui/core";
import type { ActionBinding, PrimitiveProps } from "@sytui/spec";

import { childIdentityFor } from "./child-identity.ts";
import { copyElementLifecycleMetadata, copyElementUnmountMetadata } from "./element-lifecycle.ts";
import { resolveViewportElement } from "./elements.ts";
import {
  appendNativeInputSelection,
  clearNativeInputState,
  copyNativeInputProvenance,
  nativeInputProvenanceFor,
  nativeInputProps,
  setNativeInputProvenance,
} from "./semantic-native-input.ts";
import {
  NATIVE_SOURCE_MAP,
  NATIVE_SOURCE_TEXT,
  NATIVE_SOURCE_TRACKED,
  copyNativeSourceProvenance,
  nativeSourceProvenanceFor,
  nativeTextProps,
  setNativeSourceProvenance,
  withoutNativeSourceMetadata,
  type SemanticNativePresentation,
} from "./semantic-native-source.ts";
import {
  lowerNativeStyle,
  styleForNative,
  type NativeBackgroundIntent,
} from "./semantic-native-style.ts";
import { arrayValue, recordValue, stringValue } from "./semantic-values.ts";
import type { UIElement, UIPropValue } from "./types.ts";

export function projectNativeTree(
  element: UIElement,
  theme: StyleTheme = DEFAULT_THEME,
  styleEnvironment: StyleEnvironment = {},
  viewport: Readonly<{ readonly columns: number; readonly rows: number }> = {
    columns: 80,
    rows: 24,
  },
): UIElement {
  const environmentResult = resolveStyleEnvironment(styleEnvironment, theme.colorDepth);
  if (!environmentResult.ok) {
    throw new Error(
      `native style environment is invalid: ${environmentResult.error.received.join(", ")}`,
    );
  }
  const themeResult = resolveTheme(theme, environmentResult.value);
  if (!themeResult.ok) {
    throw new Error(`native theme is invalid: ${themeResult.error.received.join(", ")}`);
  }
  const presentation = Object.freeze({
    styleEnvironment: environmentResult.value,
    theme: themeResult.value,
  });
  return projectNativeTreeAt(element, presentation, viewport);
}

function projectNativeTreeAt(
  source: UIElement,
  presentation: SemanticNativePresentation,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  inheritedPaint?: Readonly<Record<string, UIPropValue>>,
): UIElement {
  const resolved = resolveViewportElement(source, { viewport });
  const ownProps = nativePropsFor(resolved, presentation, viewport.columns);
  const props = inheritNativePaint(ownProps, inheritedPaint, resolved.kind !== "overlay");
  const sourceProvenance = nativeSourceProvenanceFor(resolved, props);
  const paint = recordValue(recordValue(props.style)?.paint);
  const inheritedChildPaint =
    resolved.kind === "overlay" && paint === null
      ? overlayBoundaryPaint(inheritedPaint)
      : (paint ?? inheritedPaint);
  const children = resolved.children.map((child) =>
    projectNativeTreeAt(child, presentation, viewport, inheritedChildPaint),
  );
  const childrenChanged = children.some((child, index) => child !== resolved.children[index]);
  const nativeKind =
    resolved.kind === "view" &&
    children.length === 0 &&
    typeof props.text === "string" &&
    props.text.length > 0
      ? "text"
      : resolved.kind;
  if (props === resolved.props && !childrenChanged && nativeKind === resolved.kind) return resolved;
  const projected = Object.freeze({
    ...resolved,
    kind: nativeKind,
    props,
    children: Object.freeze(children),
  });
  copyDefaultTextSelection(resolved, projected);
  copyNativeInputProvenance(resolved, projected);
  copyElementLifecycleMetadata(resolved, projected);
  copyElementUnmountMetadata(resolved, projected);
  setNativeSourceProvenance(projected, sourceProvenance);
  return projected;
}

/** The native compositor paints each retained text node independently. Carry
 * inherited parent paint onto descendants so a styled container remains
 * visible without making the semantic tree depend on compositor internals. */
function inheritNativePaint(
  props: UIElement["props"],
  inheritedPaint: Readonly<Record<string, UIPropValue>> | undefined,
  inheritBackground: boolean,
): UIElement["props"] {
  if (inheritedPaint === undefined) return props;
  const style = recordValue(props.style);
  const paint = recordValue(style?.paint);
  const foreground = stringValue(paint?.foreground);
  const background = stringValue(paint?.background);
  const emphasis = arrayValue(paint?.emphasis);
  const inheritedForeground = stringValue(inheritedPaint.foreground);
  const inheritedBackground = stringValue(inheritedPaint.background);
  const inheritedEmphasis = arrayValue(inheritedPaint.emphasis);
  const nextForeground =
    foreground === "default" && inheritedForeground !== null ? inheritedForeground : foreground;
  const nextBackground =
    inheritBackground && background === "default" && inheritedBackground !== null
      ? inheritedBackground
      : background;
  const nextEmphasis = mergeNativeEmphasis(inheritedEmphasis, emphasis);
  if (nextForeground === foreground && nextBackground === background && nextEmphasis === emphasis)
    return props;
  if (style === null || paint === null) return props;
  const nextPaint = Object.freeze({
    ...paint,
    ...(nextForeground === null ? {} : { foreground: nextForeground }),
    ...(nextBackground === null ? {} : { background: nextBackground }),
    ...(nextEmphasis === null ? {} : { emphasis: nextEmphasis }),
  });
  return Object.freeze({ ...props, style: Object.freeze({ ...style, paint: nextPaint }) });
}

function overlayBoundaryPaint(
  inheritedPaint: Readonly<Record<string, UIPropValue>> | undefined,
): Readonly<Record<string, UIPropValue>> | undefined {
  if (inheritedPaint === undefined || inheritedPaint.background === "default") {
    return inheritedPaint;
  }
  return Object.freeze({ ...inheritedPaint, background: "default" });
}

function mergeNativeEmphasis(
  inherited: readonly UIPropValue[] | null,
  own: readonly UIPropValue[] | null,
): readonly UIPropValue[] | null {
  if (inherited === null || inherited.length === 0) return own;
  if (own === null || own.length === 0) return inherited;
  const merged = [...inherited];
  for (const value of own) if (!merged.includes(value)) merged.push(value);
  return Object.freeze(merged);
}

function nativePropsFor(
  element: UIElement,
  presentation: SemanticNativePresentation,
  columns: number,
): UIElement["props"] {
  let props = withoutNativeSourceMetadata(responsiveProps(element, columns < 40));
  if (element.kind === "text") {
    props = nativeTextProps(element, props, presentation);
  } else if (element.kind === "input") {
    props = nativeInputProps(props, nativeInputProvenanceFor(element));
    const value = typeof props.value === "string" ? props.value : "";
    const placeholder = typeof props.placeholder === "string" ? props.placeholder : "";
    const displayText = value.length === 0 ? placeholder : value;
    if (
      props.text !== displayText ||
      (value.length === 0 && displayText.length > 0) ||
      (value.length > 0 && props[NATIVE_SOURCE_TRACKED] !== undefined)
    ) {
      props = Object.freeze({
        ...props,
        text: displayText,
        ...(value.length === 0 && displayText.length > 0 ? { [NATIVE_SOURCE_TRACKED]: false } : {}),
      });
    }
  } else if (element.kind === "view" && element.children.length === 0) {
    const label = typeof props.label === "string" ? props.label : "";
    if (props.text === undefined && label.length > 0) {
      props = Object.freeze({
        ...props,
        text: label,
        [NATIVE_SOURCE_TRACKED]: false,
      });
    } else if (typeof props.text === "string" && props.text.length > 0) {
      props = Object.freeze({ ...props, [NATIVE_SOURCE_TRACKED]: false });
    }
  }
  const style = lowerNativeStyle(props.style, presentation);
  if (style !== undefined && style !== props.style) props = Object.freeze({ ...props, style });
  return props;
}

function responsiveProps(element: UIElement, narrow: boolean): UIElement["props"] {
  const responsive = recordValue(element.props.responsive);
  if (responsive === null) return element.props;
  const responsiveName = (name: string): string | null => {
    const key = `${narrow ? "narrow" : "wide"}${name.slice(0, 1).toUpperCase()}${name.slice(1)}`;
    const value = responsive[key];
    return typeof value === "string"
      ? value
      : typeof element.props[name] === "string"
        ? element.props[name]
        : null;
  };
  const next: { [key: string]: UIPropValue } = { ...element.props };
  if (element.kind === "input") {
    const value = responsiveName("value");
    if (value !== null) next.value = value;
  } else if (element.kind === "text") {
    const text = responsiveName("text");
    if (text !== null) next.text = text;
  } else if (element.kind === "view") {
    const label = responsiveName("label");
    if (label !== null) next.label = label;
  }
  return Object.freeze(next);
}

export interface SemanticNativeDraft {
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
  style: CompiledDeclaredStyle,
  drafts: ReadonlyMap<string, SemanticNativeDraft>,
  hostIdentity: string,
  focused?: boolean,
  paintIr?: StylePaintIR,
  motionClassName?: string,
  backgroundIntent?: NativeBackgroundIntent,
  bindings?: readonly ActionBinding[],
): UIElement {
  const children = element.children.map((child, index) => {
    const childIdentity = childIdentityFor(hostIdentity, child, index);
    return nativeElementForHostIdentity(childIdentity, drafts);
  });
  const resolvedProps: { [key: string]: UIPropValue } = {};
  for (const [name, value] of Object.entries(element.props)) {
    if (
      name === "className" ||
      name === "responsive" ||
      name === "style" ||
      name === NATIVE_SOURCE_TEXT ||
      name === NATIVE_SOURCE_MAP ||
      name === NATIVE_SOURCE_TRACKED
    )
      continue;
    resolvedProps[name] = value;
  }
  let nativeInputFocused: boolean | undefined;
  switch (props.kind) {
    case "input":
      const priorProvenance = nativeInputProvenanceFor(element);
      const effectiveFocused = focused ?? priorProvenance?.focused ?? false;
      nativeInputFocused = effectiveFocused;
      clearNativeInputState(resolvedProps);
      resolvedProps.value = props.value;
      resolvedProps.placeholder = props.placeholder;
      // The native retained tree has no input-specific paint node. Keep the
      // semantic value while exposing its display text to the native layout
      // engine's view measurement and frame pipeline.
      resolvedProps.text = props.value.length === 0 ? props.placeholder : props.value;
      resolvedProps.inputFocused = effectiveFocused;
      appendNativeInputSelection(resolvedProps, element, props.value, effectiveFocused);
      break;
    case "text":
      resolvedProps.selectable = props.selectable;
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
  if (bindings !== undefined) {
    resolvedProps.bindings = Object.freeze(
      (arrayValue(element.props.bindings) ?? []).map((value, index) =>
        Object.freeze({
          ...recordValue(value),
          commandId: bindings[index]?.commandId,
        }),
      ),
    );
  }
  resolvedProps.style = styleForNative(style, paintIr, backgroundIntent);
  if (motionClassName !== undefined) resolvedProps.className = motionClassName;
  const nativeElement = Object.freeze({
    ...element,
    props: Object.freeze(resolvedProps),
    children: Object.freeze(children),
  });
  if (nativeInputFocused !== undefined) {
    setNativeInputProvenance(nativeElement, nativeInputFocused);
  }
  copyNativeSourceProvenance(element, nativeElement);
  return nativeElement;
}
