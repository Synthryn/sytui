import { copyDefaultTextSelection } from "./text-selection-intent.ts";
import { UIInputError, MAX_CHILDREN, MAX_PROP_DEPTH, MAX_PROPS } from "./shared.ts";
import { copyElementActionResolver } from "./element-actions.ts";
import { copyElementLifecycleMetadata, copyElementUnmountMetadata } from "./element-lifecycle.ts";
import { copyInputControllerMetadata } from "./input-controller.ts";
import { copyOverlayInvokerMetadata } from "./overlay-invoker-metadata.ts";
import { narrowRenderContext } from "./native-admission.ts";
import type {
  UIChild,
  UIComponent,
  UIComponentProps,
  UIComponentShape,
  UIElement,
  UIElementKind,
  UIElementType,
  UIKey,
  UIPropValue,
  UICommonProps,
  ViewProps,
  TextProps,
  InputProps,
  ScrollAreaProps,
  PortalProps,
  OverlayProps,
  CustomSurfaceProps,
  RenderContext,
  ViewportLayoutMeasure,
} from "./types.ts";

type RawProps = Readonly<object>;
export type UIComponentIdentity = (props: RawProps) => UIElement;

const MAX_VIEWPORT_RESOLUTION = 8;
const MAX_INTERNAL_SYMBOL_PROPS = 1;
const INPUT_ATTACHMENT_PROVENANCE = Symbol.for("sytui.inputAttachment.provenance");
const viewportFactories = new WeakMap<UIElement, ViewportElementFactory>();
const componentIdentities = new WeakMap<UIElement, UIComponentIdentity>();
const normalizedElementProps = new WeakSet<object>();
const hostBoundaries = new WeakSet<UIElement>();

/** Only the native normalizer may admit opaque resource references without copying. */
export function hasNormalizedElementProps(element: UIElement): boolean {
  return normalizedElementProps.has(element.props);
}

/** Keep host callback ownership when native components clone or resolve their children. */
export function retainElementHostBoundary(element: UIElement): UIElement {
  hostBoundaries.add(element);
  return element;
}

export function isElementHostBoundary(element: UIElement): boolean {
  return hostBoundaries.has(element);
}

/** Returns the TS-only component identity associated with a produced element. */
export function componentIdentityFor(element: UIElement): UIComponentIdentity | null {
  return componentIdentities.get(element) ?? null;
}
/** Preserve native side-table contracts when a binding restyles an element. */
export function copyElementMetadata(
  source: UIElement,
  target: UIElement,
  transform?: (resolved: UIElement) => UIElement,
): UIElement {
  if (hostBoundaries.has(source)) hostBoundaries.add(target);
  const component = componentIdentities.get(source);
  if (component !== undefined) componentIdentities.set(target, component);
  const viewport = viewportFactories.get(source);
  if (viewport !== undefined) {
    viewportFactories.set(
      target,
      transform === undefined
        ? viewport
        : (context) => transform(resolveViewportElement(source, context)),
    );
  }
  copyElementActionResolver(source, target);
  copyDefaultTextSelection(source, target);
  copyInputControllerMetadata(source, target);
  copyOverlayInvokerMetadata(source, target);
  copyElementLifecycleMetadata(source, target);
  return copyElementUnmountMetadata(source, target);
}

/** Builds a tree only after the renderer has supplied its live viewport. */
export type ViewportElementFactory = (context: RenderContext) => UIElement;

/** Return whether an element must be resolved again for each live viewport render. */
export function hasViewportElementFactory(element: UIElement): boolean {
  return viewportFactories.has(element);
}

export function createViewportElement(
  factory: ViewportElementFactory,
  children?: UIChild,
  key?: UIKey | null,
  fallback?: UIElement,
): UIElement {
  if (typeof factory !== "function") {
    throw new UIInputError("viewport element factory must be a function");
  }
  const element = fallback ?? createElement("fragment", {}, children, key);
  viewportFactories.set(element, factory);
  return element;
}

/** Resolve nested viewport factories with a bounded renderer-owned context. */
export function resolveViewportElement(element: UIElement, context: RenderContext): UIElement {
  let current = element;
  for (let depth = 0; depth < MAX_VIEWPORT_RESOLUTION; depth += 1) {
    const factory = viewportFactories.get(current);
    if (factory === undefined) return current;
    const next = factory(context);
    if (!isUIElement(next)) {
      throw new UIInputError("viewport element factory must return a UIElement");
    }
    current = resolveViewportResult(current, next);
  }
  throw new UIInputError("viewport element nesting exceeds the supported limit");
}

/**
 * Resolve every viewport factory so discovery and projection share one live tree. With
 * `context.measureLayout`, the renderer's layout places the result and each factory resolves
 * again at the width layout gave its element, until widths stop changing or the pass cap is
 * reached. Layout stays with the renderer; this only feeds its answer back.
 */
export function resolveViewportTree(element: UIElement, context: RenderContext): UIElement {
  const measure = context.measureLayout;
  if (measure === undefined) {
    return resolveViewportTreeAt(element, context, new Set<UIElement>(), 0, null, "0");
  }
  return settleViewportTree(element, context, measure);
}

/** Re-resolutions after the first: widths of nested factories settle one container level per pass. */
const MAX_LAYOUT_SETTLE_PASSES = 2;

interface ViewportPass {
  /** Placed width by tree path; factories at that path resolve at it instead of the frame width. */
  readonly widths: ReadonlyMap<string, number>;
  /** Where each factory's element went; null when the walk only resolves. */
  readonly records: { path: string; columns: number; element: UIElement }[] | null;
  /** Stand an empty box with the factory's own layout props in for its output. */
  readonly box: boolean;
  /** Resolution of each factory source by width: a factory runs once per width, not once per walk. */
  readonly resolved: Map<string, { source: UIElement; element: UIElement }>;
}

/**
 * Last settled widths per measure owner and viewport size. A seed that no longer fits only costs
 * a pass: every pass still compares each placed width with the one the factory resolved at. A seed
 * whose settle hits the pass cap is dropped and the tree settles again without it, so a stale seed
 * never decides the layout.
 */
const settledWidths = new WeakMap<
  ViewportLayoutMeasure,
  Map<string, ReadonlyMap<string, number>>
>();
const MAX_SEEDED_VIEWPORTS = 4;

/**
 * Settling asks layout up to twice per pass: with each factory's output replaced by an empty box
 * that keeps only its own `style` and `className`, and (only when some box got a width) with each
 * factory's real output. Content can only
 * widen a placement, never narrow it, so the larger answer is the width the factory's container
 * really gives it: the box answer frees a factory from the width its own text asks for, the
 * content answer keeps a content-sized container from collapsing around an empty box. A box
 * that gets no width at all is sized by its content alone, so it falls back to its enclosing width.
 */
function settleViewportTree(
  element: UIElement,
  context: RenderContext,
  measure: ViewportLayoutMeasure,
): UIElement {
  const seedKey = `${String(context.viewport.columns)}x${String(context.viewport.rows)}`;
  let seeds = settledWidths.get(measure);
  if (seeds === undefined) {
    seeds = new Map();
    settledWidths.set(measure, seeds);
  }
  const seed = seeds.get(seedKey);
  let settled = settlePasses(element, context, measure, seed);
  // A seed that does not settle inside the pass cap must not decide the layout: history would.
  if (!settled.converged && seed !== undefined) {
    settled = settlePasses(element, context, measure, undefined);
  }
  // Re-insert so the Map's order tracks recency; evict the least recently used size.
  seeds.delete(seedKey);
  if (settled.converged) seeds.set(seedKey, settled.widths);
  if (seeds.size > MAX_SEEDED_VIEWPORTS) {
    const oldest = seeds.keys().next();
    if (!oldest.done) seeds.delete(oldest.value);
  }
  return settled.tree;
}

function settlePasses(
  element: UIElement,
  context: RenderContext,
  measure: ViewportLayoutMeasure,
  seed: ReadonlyMap<string, number> | undefined,
): { tree: UIElement; widths: ReadonlyMap<string, number>; converged: boolean } {
  const widths = new Map<string, number>(seed);
  const done = (tree: UIElement, converged: boolean) => ({ tree, widths, converged });
  const resolved = new Map<string, { source: UIElement; element: UIElement }>();
  const walk = (box: boolean, records: ViewportPass["records"]): UIElement =>
    resolveViewportTreeAt(
      element,
      context,
      new Set<UIElement>(),
      0,
      { widths, records, box, resolved },
      "0",
    );
  for (let pass = 0; ; pass += 1) {
    const full: NonNullable<ViewportPass["records"]> = [];
    const content = walk(false, full);
    if (full.length === 0) return done(content, true);
    if (pass < MAX_LAYOUT_SETTLE_PASSES) {
      const boxed: NonNullable<ViewportPass["records"]> = [];
      const empty = walk(true, boxed);
      const withBox = measure(
        empty,
        boxed.map((record) => record.element),
        "box",
      );
      // Content only matters where the box got a width, so a tree whose boxes all get none
      // skips the (larger) content probe.
      const boxedAt = new Map(boxed.map((record) => [record.path, record.element]));
      const boxWidths = full.map((record) => {
        const boxElement = boxedAt.get(record.path);
        return boxElement === undefined ? 0 : (withBox.get(boxElement) ?? 0);
      });
      const withContent = boxWidths.some((width) => width >= 1)
        ? measure(
            content,
            full.map((record) => record.element),
            "content",
          )
        : new Map<UIElement, number>();
      let changed = false;
      full.forEach((record, index) => {
        const emptyWidth = boxWidths[index] ?? 0;
        // A content-sized box cannot confirm a cached placement; fall back to its enclosing width.
        const placed =
          emptyWidth < 1 ? 0 : Math.max(withContent.get(record.element) ?? 0, emptyWidth);
        const columns = Math.min(placed, context.viewport.columns);
        if (columns < 1) {
          changed = widths.delete(record.path) || changed;
          return;
        }
        if (columns === record.columns) return;
        widths.set(record.path, columns);
        changed = true;
      });
      if (changed) continue;
      return done(content, true);
    }
    return done(content, false);
  }
}

/** The empty-box walk only reads a factory's own layout props, so it reuses the content walk's resolution. */
function resolveOnce(
  source: UIElement,
  own: RenderContext,
  pass: ViewportPass | null,
  path: string,
): UIElement {
  if (pass === null || !viewportFactories.has(source)) return resolveViewportElement(source, own);
  const key = `${path}@${String(own.viewport.columns)}`;
  const cached = pass.resolved.get(key);
  if (pass.box && cached?.source === source) return cached.element;
  const element = resolveViewportElement(source, own);
  pass.resolved.set(key, { source, element });
  return element;
}

function resolveViewportTreeAt(
  source: UIElement,
  context: RenderContext,
  active: Set<UIElement>,
  depth: number,
  pass: ViewportPass | null,
  path: string,
): UIElement {
  if (depth > 256 || active.has(source)) return source;
  active.add(source);
  try {
    const width = pass?.widths.get(path);
    const own = width === undefined ? context : narrowRenderContext(context, width);
    const resolved = resolveOnce(source, own, pass, path);
    if (pass?.box === true && viewportFactories.has(source)) {
      const box = layoutBox(resolved);
      pass.records?.push({ path, columns: own.viewport.columns, element: box });
      return box;
    }
    let childrenChanged = false;
    const children = resolved.children.map((child, index) => {
      const next = resolveViewportTreeAt(
        child,
        own,
        active,
        depth + 1,
        pass,
        `${path}.${String(index)}`,
      );
      childrenChanged ||= next !== child;
      return next;
    });
    let result = resolved;
    if (childrenChanged) {
      const projected = Object.freeze({
        ...resolved,
        children: Object.freeze(children),
      });
      if (hostBoundaries.has(resolved)) hostBoundaries.add(projected);
      const component = componentIdentities.get(resolved);
      if (component !== undefined) componentIdentities.set(projected, component);
      copyElementActionResolver(resolved, projected);
      copyDefaultTextSelection(resolved, projected);
      copyInputControllerMetadata(resolved, projected);
      copyOverlayInvokerMetadata(resolved, projected);
      copyElementLifecycleMetadata(resolved, projected);
      result = copyElementUnmountMetadata(resolved, projected);
    }
    if (pass?.box === false && viewportFactories.has(source)) {
      pass.records?.push({
        path,
        columns: own.viewport.columns,
        element: result,
      });
    }
    return result;
  } finally {
    active.delete(source);
  }
}

function layoutBox(resolved: UIElement): UIElement {
  const { style, className } = resolved.props;
  return createElement("view", {
    label: "",
    ...(style === undefined ? {} : { style }),
    ...(className === undefined ? {} : { className }),
  });
}

function resolveViewportResult(source: UIElement, result: UIElement): UIElement {
  const resolved = withKey(result, source.key);
  if (hostBoundaries.has(source) || hostBoundaries.has(result)) hostBoundaries.add(resolved);
  const component = componentIdentities.get(source);
  if (component !== undefined) componentIdentities.set(resolved, component);
  copyElementActionResolver(result, resolved, source);
  copyInputControllerMetadata(source, resolved);
  // Viewport factories resolve controller-backed overlay invokers afresh; absence is meaningful.
  copyElementLifecycleMetadata(source, resolved);
  return copyElementUnmountMetadata(source, resolved);
}

function keyValue(value: UIKey | null | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

function readChildren(props: RawProps): UIChild | undefined {
  const value = objectProperty(props, "children");
  if (value === undefined || isUIChild(value)) return value;
  throw new UIInputError("children must be text, UIElements, or bounded child arrays");
}

function readString(props: RawProps, name: string, fallback: string): string {
  const value = objectProperty(props, name);
  return typeof value === "string" ? value : fallback;
}

function readBoolean(props: RawProps, name: string, fallback: boolean): boolean {
  const value = objectProperty(props, name);
  return typeof value === "boolean" ? value : fallback;
}

function readNumber(props: RawProps, name: string, fallback: number): number {
  const value = objectProperty(props, name);
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function isUIElement(value: unknown): value is UIElement {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const kind = objectProperty(value, "kind");
  const key = objectProperty(value, "key");
  const children = objectProperty(value, "children");
  const props = objectProperty(value, "props");
  return (
    typeof kind === "string" &&
    isElementKind(kind) &&
    (typeof key === "string" || key === null) &&
    Array.isArray(children) &&
    typeof props === "object" &&
    props !== null
  );
}

function objectProperty(value: object, name: string): unknown {
  return Object.prototype.propertyIsEnumerable.call(value, name)
    ? Reflect.get(value, name)
    : undefined;
}

function isUIChild(value: unknown, depth = 0): value is UIChild {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint"
  )
    return true;
  if (isUIElement(value)) return true;
  return (
    depth < MAX_PROP_DEPTH &&
    Array.isArray(value) &&
    value.length <= MAX_CHILDREN &&
    value.every((child) => isUIChild(child, depth + 1))
  );
}

function normalizeChildren(value: unknown, depth = 0): readonly UIElement[] {
  if (depth > MAX_PROP_DEPTH) throw new UIInputError("child nesting exceeds the supported limit");
  if (value === null || value === undefined || typeof value === "boolean") return Object.freeze([]);
  if (isUIElement(value)) return Object.freeze([value]);
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return Object.freeze([createElement("text", { text: String(value) })]);
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_CHILDREN)
      throw new UIInputError("child count exceeds the supported limit");
    const children: UIElement[] = [];
    for (const child of value) children.push(...normalizeChildren(child, depth + 1));
    return Object.freeze(children);
  }
  throw new UIInputError("children must be text, UIElements, or bounded child arrays");
}

function normalizeTextChild(value: unknown, depth = 0): string | null {
  if (depth > MAX_PROP_DEPTH) throw new UIInputError("child nesting exceeds the supported limit");
  if (value === null || value === undefined || typeof value === "boolean") return null;
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  if (isUIElement(value)) {
    throw new UIInputError("text elements cannot contain UIElement children");
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_CHILDREN)
      throw new UIInputError("child count exceeds the supported limit");
    let text = "";
    let hasText = false;
    for (const child of value) {
      const normalized = normalizeTextChild(child, depth + 1);
      if (normalized === null) continue;
      text += normalized;
      hasText = true;
    }
    return hasText ? text : null;
  }
  throw new UIInputError("children must be text, UIElements, or bounded child arrays");
}

function normalizePropValue(value: unknown, depth = 0, active?: Set<object>): UIPropValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    typeof value === "number" ||
    typeof value === "string"
  )
    return value;
  if (value instanceof Uint8Array) {
    if (value.byteLength > 1024 * 1024) throw new UIInputError("byte property exceeds 1 MiB");
    return value.slice();
  }
  if (depth > MAX_PROP_DEPTH || typeof value !== "object")
    throw new UIInputError("props must contain bounded terminal-safe values");
  const seen = active ?? new Set<object>();
  if (seen.has(value)) throw new UIInputError("props must contain bounded terminal-safe values");

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_CHILDREN)
        throw new UIInputError("props must contain bounded terminal-safe values");
      return Object.freeze(value.map((item) => normalizePropValue(item, depth + 1, seen)));
    }

    const record: { [key: string]: UIPropValue } = {};
    for (const [key, item] of Object.entries(value)) {
      if (key.length > 256)
        throw new UIInputError("props must contain bounded terminal-safe values");
      record[key] = normalizePropValue(item, depth + 1, seen);
    }
    return Object.freeze(record);
  } finally {
    seen.delete(value);
  }
}

function normalizeProps(props: RawProps): Readonly<{ readonly [key: string]: UIPropValue }> {
  const symbols = Object.getOwnPropertySymbols(props);
  if (symbols.length > MAX_INTERNAL_SYMBOL_PROPS) {
    throw new UIInputError("props contain too many internal symbol properties");
  }
  const symbol = symbols[0];
  if (symbol !== undefined && symbol !== INPUT_ATTACHMENT_PROVENANCE) {
    throw new UIInputError("props contain an unsupported symbol property");
  }
  const normalized: { [key: string]: UIPropValue } = {};
  let propCount = 0;
  for (const [key, value] of Object.entries(props)) {
    if (key === "children") continue;
    propCount += 1;
    if (propCount > MAX_PROPS) throw new UIInputError("prop count exceeds the supported limit");
    normalized[key] = normalizePropValue(value);
  }
  if (
    symbol === INPUT_ATTACHMENT_PROVENANCE &&
    Object.prototype.propertyIsEnumerable.call(props, symbol)
  ) {
    Reflect.set(normalized, symbol, Reflect.get(props, symbol));
  }
  return Object.freeze(normalized);
}

export function createElement(
  kind: UIElementKind,
  props: RawProps = {},
  children: UIChild | undefined = readChildren(props),
  key?: UIKey | null,
): UIElement {
  const normalizedProps = normalizeProps(props);
  normalizedElementProps.add(normalizedProps);
  if (kind === "text") {
    const childText = normalizeTextChild(children);
    const textProps =
      childText === null ||
      (typeof normalizedProps.text === "string" && normalizedProps.text !== "")
        ? normalizedProps
        : Object.freeze({ ...normalizedProps, text: childText });
    if (textProps !== normalizedProps) normalizedElementProps.add(textProps);
    return Object.freeze({
      kind,
      key: keyValue(key),
      props: textProps,
      children: Object.freeze([]),
    });
  }
  const element = Object.freeze({
    kind,
    key: keyValue(key),
    props: normalizedProps,
    children: normalizeChildren(children),
  });
  return element;
}

function withKey(element: UIElement, key: UIKey | null | undefined): UIElement {
  const normalizedKey = keyValue(key);
  if (normalizedKey === null || element.key === normalizedKey) return element;
  const keyed = Object.freeze({ ...element, key: normalizedKey });
  const component = componentIdentities.get(element);
  if (component !== undefined) componentIdentities.set(keyed, component);
  const viewportFactory = viewportFactories.get(element);
  if (viewportFactory !== undefined) viewportFactories.set(keyed, viewportFactory);
  copyDefaultTextSelection(element, keyed);
  copyElementLifecycleMetadata(element, keyed);
  copyOverlayInvokerMetadata(element, keyed);
  copyElementUnmountMetadata(element, keyed);
  return keyed;
}

export function jsx<
  Component extends (...args: never[]) => UIElement,
  Input extends UIComponentShape<Component> = UIComponentShape<Component>,
>(
  type: Component,
  props?: UIComponentProps<UIComponentShape<Component>, Input>,
  key?: UIKey | null,
): UIElement;
export function jsx(type: UIElementKind, props?: RawProps, key?: UIKey | null): UIElement;
export function jsx(type: UIElementType, props: RawProps = {}, key?: UIKey | null): UIElement {
  return renderJSX(type, props, key);
}

function renderJSX(type: UIElementType, props: RawProps, key?: UIKey | null): UIElement {
  if (isComponent(type)) {
    const element = withKey(type(props), key);
    componentIdentities.set(element, type);
    return element;
  }
  if (typeof type !== "string")
    throw new UIInputError("component type must be a string or function");
  if (!isElementKind(type)) throw new UIInputError(`unsupported intrinsic element ${String(type)}`);
  return createElement(type, props, readChildren(props), key);
}

export function createElementFallback(
  type: (...args: never[]) => UIElement,
  props?: Readonly<object> | null,
  ...children: UIChild[]
): UIElement;
export function createElementFallback(
  type: UIElementKind,
  props?: Readonly<object> | null,
  ...children: UIChild[]
): UIElement;
export function createElementFallback(
  type: UIElementType,
  props: Readonly<object> | null = {},
  ...children: UIChild[]
): UIElement {
  const forwardedProps: Record<string, unknown> = { ...props };
  const hasKey = Object.prototype.propertyIsEnumerable.call(forwardedProps, "key");
  const key = hasKey ? keyFromFactoryProps(Reflect.get(forwardedProps, "key")) : undefined;
  Reflect.deleteProperty(forwardedProps, "key");
  Reflect.deleteProperty(forwardedProps, "__self");
  Reflect.deleteProperty(forwardedProps, "__source");
  if (children.length > 0) {
    forwardedProps.children = children.length === 1 ? (children[0] ?? null) : children;
    readChildren(forwardedProps);
  }
  return renderJSX(type, forwardedProps, key);
}

function keyFromFactoryProps(value: unknown): UIKey | null | undefined {
  if (
    value === undefined ||
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  throw new UIInputError("key must be a string, number, bigint, or null");
}

/** Evaluate a component while retaining its TypeScript-only identity marker. */
export function renderComponent(
  component: UIComponentIdentity,
  props: Readonly<object> = {},
  key?: UIKey | null,
): UIElement {
  return renderJSX(component, props, key);
}

function isComponent(type: UIElementType): type is (props: RawProps) => UIElement {
  return typeof type === "function";
}

export function jsxs<
  Component extends (...args: never[]) => UIElement,
  Input extends UIComponentShape<Component> = UIComponentShape<Component>,
>(
  type: Component,
  props?: UIComponentProps<UIComponentShape<Component>, Input>,
  key?: UIKey | null,
): UIElement;
export function jsxs(type: UIElementKind, props?: RawProps, key?: UIKey | null): UIElement;
export function jsxs(type: UIElementType, props: RawProps = {}, key?: UIKey | null): UIElement {
  return renderJSX(type, props, key);
}

export function jsxDEV<
  Component extends (...args: never[]) => UIElement,
  Input extends UIComponentShape<Component> = UIComponentShape<Component>,
>(
  type: Component,
  props?: UIComponentProps<UIComponentShape<Component>, Input>,
  key?: UIKey | null,
  _isStaticChildren?: boolean,
  _source?: unknown,
  _self?: unknown,
): UIElement;
export function jsxDEV(
  type: UIElementKind,
  props?: RawProps,
  key?: UIKey | null,
  _isStaticChildren?: boolean,
  _source?: unknown,
  _self?: unknown,
): UIElement;
export function jsxDEV(
  type: UIElementType,
  props: RawProps = {},
  key?: UIKey | null,
  _isStaticChildren?: boolean,
  _source?: unknown,
  _self?: unknown,
): UIElement {
  return renderJSX(type, props, key);
}

export const Fragment: UIComponent<UICommonProps> = (props) =>
  createElement("fragment", props, readChildren(props));

export const View: UIComponent<ViewProps> = (props) =>
  createElement("view", { ...props, label: readString(props, "label", "") }, readChildren(props));

export const Text: UIComponent<TextProps> = (props) =>
  createElement(
    "text",
    {
      ...props,
      text: readString(props, "text", ""),
      selectable: readBoolean(props, "selectable", false),
    },
    readChildren(props),
  );

export const Input: UIComponent<InputProps> = (props) =>
  createElement(
    "input",
    {
      ...props,
      value: readString(props, "value", ""),
      placeholder: readString(props, "placeholder", ""),
      multiline: readBoolean(props, "multiline", false),
    },
    readChildren(props),
  );

export const ScrollArea: UIComponent<ScrollAreaProps> = (props) =>
  createElement(
    "scroll-area",
    {
      ...props,
      offsetColumn: readNumber(props, "offsetColumn", 0),
      offsetRow: readNumber(props, "offsetRow", 0),
      followEnd: readBoolean(props, "followEnd", false),
    },
    readChildren(props),
  );

export const Portal: UIComponent<PortalProps> = (props) =>
  createElement(
    "portal",
    { ...props, target: readString(props, "target", "") },
    readChildren(props),
  );

export const Overlay: UIComponent<OverlayProps> = (props) =>
  createElement("overlay", { ...props, layer: readLayer(props) }, readChildren(props));

export const CustomSurface: UIComponent<CustomSurfaceProps> = (props) =>
  createElement(
    "custom-surface",
    {
      ...props,
      protocol: readString(props, "protocol", "sytui.custom-surface/0.1"),
      alt: readString(props, "alt", "custom surface"),
    },
    readChildren(props),
  );

function readLayer(props: RawProps): "chrome" | "popover" | "modal" | "system" {
  const value = objectProperty(props, "layer");
  return value === "chrome" || value === "popover" || value === "modal" || value === "system"
    ? value
    : "popover";
}

const ELEMENT_KINDS: readonly string[] = [
  "custom-surface",
  "fragment",
  "input",
  "overlay",
  "portal",
  "scroll-area",
  "text",
  "view",
];

function isElementKind(value: string): value is UIElementKind {
  return ELEMENT_KINDS.includes(value);
}
