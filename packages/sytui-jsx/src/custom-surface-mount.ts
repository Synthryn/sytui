import type {
  CustomSurface,
  CustomSurfacePoint,
  CustomSurfaceRect,
  CustomSurfaceRenderDescriptor,
  CustomSurfaceRenderOptions,
  CustomSurfaceSnapshot,
  CustomSurfaceStyle,
  UnicodeProfileId,
} from "@sytui/core";
import type { ContractResult } from "@sytui/spec";

import { createElement, createViewportElement } from "./elements.ts";
import { nativeAdmissionFor, type NativeSurfaceAdmission } from "./native-admission.ts";
import { UIInputError } from "./shared.ts";
import type {
  UIActionBinding,
  UIChild,
  UICommonProps,
  UIElement,
  UIKey,
  UIStyle,
  RenderContext,
} from "./types.ts";

const MAX_MOUNT_ROWS = 32_768;
const MAX_MOUNT_ENTRIES = 65_536;
const MAX_HIT_BINDINGS = 4_096;
const MAX_OWNER_LENGTH = 128;
const OWNER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;

/** An action binding (or bindings) selected for one custom-surface hit owner. */
export type CustomSurfaceHitBinding = UIActionBinding | readonly UIActionBinding[];

/**
 * Props for a custom surface mounted in the normal semantic tree.
 *
 * The core surface and its slot stay in a closure rather than entering
 * serializable element props. Visual entries are projected to bounded semantic
 * rows and text nodes, so the native retained host and action registry can
 * consume the result without an unsafe cell escape hatch.
 */
export interface CustomSurfaceMountOptions extends UICommonProps {
  /** Clip requested from the core surface before entries are mounted. */
  readonly clip?: CustomSurfaceRect;
  /** Offset applied by the core surface before its entries reach the mount. */
  readonly origin?: CustomSurfacePoint;
  /** Unicode profile supplied to the surface render callback. */
  readonly profile?: UnicodeProfileId;
  /** Content shown when the surface has no visual entries or falls back. */
  readonly fallback?: UIChild;
  /** Opt in to renderer-wide text selection for mounted entries. */
  readonly selectable?: boolean;
  /** Admit semantic descriptors through the native renderer before projection. */
  readonly nativeAdmission?: NativeSurfaceAdmission;
  /** Optional per-owner bindings; an absent owner uses its owner as command ID. */
  readonly hitBindings?:
    | ReadonlyMap<string, CustomSurfaceHitBinding>
    | Readonly<Record<string, CustomSurfaceHitBinding>>;
  /** Disable the default Enter/primary-pointer binding for unconfigured owners. */
  readonly autoBindHitOwners?: boolean;
  /** Stable key for the generated custom-surface node. */
  readonly key?: UIKey;
}

/**
 * Mount a core custom surface as a regular immutable UI element.
 *
 * `surface.render` runs once for every viewport projection. Its validated
 * Native-admitted snapshots remain represented by the custom-surface node while
 * generated rows expose measured visual text, semantic owners, and hit-owner
 * actions to the existing semantic/native pipeline. Descriptors without an
 * admission callback render their fallback instead of being projected.
 */
export function mountCustomSurface<Slot>(
  surface: CustomSurface<Slot>,
  slot: Slot,
  options: CustomSurfaceMountOptions = {},
): UIElement {
  validateSurface(surface);
  const capturedOptions = captureOptions(options);
  const fallback = fallbackChildren(capturedOptions.fallback ?? capturedOptions.children);
  const placeholder = createElement(
    "custom-surface",
    customSurfaceProps(surface, capturedOptions, surface.fallbackText),
    fallback,
    capturedOptions.key,
  );
  return createViewportElement(
    (context) =>
      mountedSurfaceElement(surface, slot, capturedOptions, fallback, context.viewport, context),
    undefined,
    capturedOptions.key,
    placeholder,
  );
}

interface CapturedOptions {
  readonly autoBindHitOwners: boolean;
  readonly bindings: readonly UIActionBinding[] | undefined;
  readonly children: UIChild | undefined;
  readonly className: string | undefined;
  readonly clip: CustomSurfaceRect | undefined;
  readonly fallback: UIChild | undefined;
  readonly id: UIKey | undefined;
  readonly hitBindings: Readonly<Record<string, readonly UIActionBinding[]>> | undefined;
  readonly key: UIKey | undefined;
  readonly nativeAdmission:
    | ((descriptor: CustomSurfaceRenderDescriptor) => ContractResult<CustomSurfaceSnapshot>)
    | undefined;
  readonly origin: CustomSurfacePoint | undefined;
  readonly profile: UnicodeProfileId | undefined;
  readonly semantics: UICommonProps["semantics"] | undefined;
  readonly selectable: boolean;
  readonly style: UIStyle | undefined;
}

function captureOptions(options: CustomSurfaceMountOptions): CapturedOptions {
  if (options === null || typeof options !== "object") {
    throw new UIInputError("custom surface mount options must be an object");
  }
  if (options.autoBindHitOwners !== undefined && typeof options.autoBindHitOwners !== "boolean") {
    throw new UIInputError("custom surface automatic hit binding must be boolean");
  }
  if (options.selectable !== undefined && typeof options.selectable !== "boolean") {
    throw new UIInputError("custom surface selection opt-in must be boolean");
  }
  return Object.freeze({
    autoBindHitOwners: options.autoBindHitOwners ?? true,
    bindings: options.bindings === undefined ? undefined : normalizeBindings(options.bindings),
    children: options.children,
    className: options.className,
    clip: options.clip,
    fallback: options.fallback,
    id: options.id,
    hitBindings: captureHitBindings(options.hitBindings),
    key: options.key,
    nativeAdmission: captureNativeAdmission(options.nativeAdmission),
    origin: options.origin,
    profile: options.profile,
    semantics: copySemantics(options.semantics),
    selectable: options.selectable === true,
    style: options.style,
  });
}

function captureNativeAdmission(
  value: CustomSurfaceMountOptions["nativeAdmission"],
): CapturedOptions["nativeAdmission"] {
  if (value !== undefined && typeof value !== "function") {
    throw new UIInputError("custom surface native admission must be a function");
  }
  return value;
}

function validateSurface<Slot>(surface: CustomSurface<Slot>): void {
  if (
    surface === null ||
    typeof surface !== "object" ||
    typeof surface.render !== "function" ||
    typeof surface.fallback !== "function" ||
    typeof surface.fallbackText !== "string" ||
    typeof surface.protocol !== "string"
  ) {
    throw new UIInputError("custom surface must be a core custom surface instance");
  }
}

function captureHitBindings(
  bindings:
    | ReadonlyMap<string, CustomSurfaceHitBinding>
    | Readonly<Record<string, CustomSurfaceHitBinding>>
    | undefined,
): Readonly<Record<string, readonly UIActionBinding[]>> | undefined {
  if (bindings === undefined) return undefined;
  const entries: readonly (readonly [string, CustomSurfaceHitBinding])[] = isReadonlyMap(bindings)
    ? [...bindings.entries()]
    : Object.entries(bindings);
  if (entries.length > MAX_HIT_BINDINGS) {
    throw new UIInputError("custom surface hit bindings exceed the mount limit");
  }
  const result: Record<string, readonly UIActionBinding[]> = {};
  for (const [owner, value] of entries) {
    validateOwner(owner);
    if (Object.hasOwn(result, owner)) {
      throw new UIInputError("custom surface hit bindings cannot repeat an owner");
    }
    Object.defineProperty(result, owner, {
      configurable: false,
      enumerable: true,
      value: normalizeBindings(value),
      writable: false,
    });
  }
  return Object.freeze(result);
}

function mountedSurfaceElement<Slot>(
  surface: CustomSurface<Slot>,
  slot: Slot,
  options: CapturedOptions,
  fallback: readonly UIElement[],
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  context: RenderContext,
): UIElement {
  const renderOptions: CustomSurfaceRenderOptions = {
    columns: viewport.columns,
    rows: viewport.rows,
    ...(options.clip === undefined ? {} : { clip: options.clip }),
    ...(options.origin === undefined ? {} : { origin: options.origin }),
    ...(options.profile === undefined ? {} : { profile: options.profile }),
  };
  const result = surface.render(slot, renderOptions);
  const rendered = result.ok ? result.value : null;
  if (rendered?.kind === "custom-surface-render") {
    return mountedDescriptor(
      surface,
      options,
      fallback,
      rendered,
      viewport,
      nativeAdmissionFor(context),
    );
  }
  if (rendered?.kind === "custom-surface") {
    return mountedSnapshot(surface, options, fallback, rendered, viewport);
  }
  const fallbackResult = surface.fallback(renderOptions);
  const snapshot = fallbackResult.ok ? fallbackResult.value : null;
  return snapshot === null
    ? mountedFallback(surface, options, fallback, surface.fallbackText, viewport)
    : mountedSnapshot(surface, options, fallback, snapshot, viewport);
}

function mountedDescriptor<Slot>(
  surface: CustomSurface<Slot>,
  options: CapturedOptions,
  fallback: readonly UIElement[],
  descriptor: CustomSurfaceRenderDescriptor,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  authority: NativeSurfaceAdmission | undefined,
): UIElement {
  if (authority !== undefined && options.nativeAdmission !== undefined) {
    throw new UIInputError("custom surface native admission cannot override renderer authority");
  }
  let result: ContractResult<CustomSurfaceSnapshot> | undefined;
  try {
    result = (authority ?? options.nativeAdmission)?.(descriptor);
  } catch {
    result = undefined;
  }
  if (result?.ok && result.value.status === "rendered") {
    return mountedSnapshot(surface, options, fallback, result.value, viewport);
  }
  return customSurfaceElement(
    options,
    descriptor.alt,
    descriptor.protocol,
    descriptor.context.fallbackText,
    fallbackOrText(fallback, descriptor.context.fallbackText),
    descriptor.context.viewport,
  );
}

function mountedSnapshot<Slot>(
  surface: CustomSurface<Slot>,
  options: CapturedOptions,
  fallback: readonly UIElement[],
  snapshot: CustomSurfaceSnapshot,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIElement {
  const entries = [
    ...snapshot.cells.map((entry) => ({ ...entry, absolute: true })),
    ...snapshot.runs.map((entry) => ({ ...entry, absolute: true })),
  ];
  return snapshot.status === "rendered"
    ? mountedEntries(
        options,
        snapshot.alt,
        snapshot.protocol,
        snapshot.accessibleText,
        entries,
        snapshot.origin,
        snapshot.clip,
        viewport,
        { columns: snapshot.columns, rows: snapshot.rows },
      )
    : mountedFallback(
        surface,
        options,
        fallback,
        snapshot.accessibleText,
        { columns: snapshot.columns, rows: snapshot.rows },
        snapshot,
      );
}

type MountEntry = Readonly<{
  readonly absolute: boolean;
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width?: number;
  readonly style?: CustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
  readonly wrap?: boolean;
}>;

function mountedEntries(
  options: CapturedOptions,
  alt: string,
  protocol: string,
  accessibleText: string,
  entries: readonly MountEntry[],
  origin: CustomSurfacePoint,
  clip: CustomSurfaceRect,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  surfaceViewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIElement {
  if (entries.length > MAX_MOUNT_ENTRIES) {
    throw new UIInputError("custom surface entries exceed the mount limit");
  }
  const visible = entries.filter((entry) => visibleEntry(entry, origin, clip, viewport));
  const children =
    visible.length === 0 ? [] : rowElements(visible, origin, options, surfaceViewport);
  return customSurfaceElement(options, alt, protocol, accessibleText, children, surfaceViewport);
}

function mountedFallback<Slot>(
  surface: CustomSurface<Slot>,
  options: CapturedOptions,
  fallback: readonly UIElement[],
  text: string,
  surfaceViewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  snapshot?: CustomSurfaceSnapshot,
): UIElement {
  const label = text.length > 0 ? text : surface.fallbackText;
  const children = fallbackOrText(fallback, label);
  return customSurfaceElement(
    options,
    snapshot?.alt ?? surface.fallbackText,
    snapshot?.protocol ?? surface.protocol,
    label,
    children,
    surfaceViewport,
  );
}

function customSurfaceElement(
  options: CapturedOptions,
  alt: string,
  protocol: string,
  accessibleText: string,
  children: readonly UIElement[],
  viewport?: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIElement {
  const semantics = customSemantics(options.semantics, alt, accessibleText);
  const props: Record<string, unknown> = {
    alt,
    protocol,
    ...(options.id === undefined ? {} : { id: optionValue(options.id) }),
    ...(options.className === undefined ? {} : { className: options.className }),
    ...(options.style === undefined ? {} : { style: options.style }),
    ...(semantics === undefined ? {} : { semantics }),
    ...(options.bindings === undefined ? {} : { bindings: options.bindings }),
  };
  if (viewport !== undefined) {
    props.style = surfaceStyle(options.style, viewport);
  }
  return createElement("custom-surface", props, children, options.key);
}

function customSurfaceProps<Slot>(
  surface: CustomSurface<Slot>,
  options: CapturedOptions,
  accessibleText: string,
): Readonly<Record<string, unknown>> {
  const semantics = customSemantics(options.semantics, surface.fallbackText, accessibleText);
  return {
    alt: surface.fallbackText,
    protocol: surface.protocol,
    ...(options.id === undefined ? {} : { id: optionValue(options.id) }),
    ...(options.className === undefined ? {} : { className: options.className }),
    ...(options.style === undefined ? {} : { style: options.style }),
    ...(semantics === undefined ? {} : { semantics }),
    ...(options.bindings === undefined ? {} : { bindings: options.bindings }),
  };
}

function surfaceStyle(
  style: UIStyle | undefined,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIStyle {
  if (style === undefined) {
    return {
      layout: {
        width: { kind: "cells", value: viewport.columns },
        height: { kind: "cells", value: viewport.rows },
        overflow: "clip",
      },
    };
  }
  return {
    ...style,
    layout: {
      ...(style.layout === undefined ? {} : style.layout),
      width: { kind: "cells", value: viewport.columns },
      height: { kind: "cells", value: viewport.rows },
      overflow: "clip",
    },
  };
}

function customSemantics(
  semantics: UICommonProps["semantics"] | undefined,
  alt: string,
  accessibleText: string,
): UICommonProps["semantics"] {
  return {
    role: semantics?.role ?? "chart",
    name: semantics?.name ?? alt,
    description: semantics?.description ?? accessibleText,
    value: semantics?.value ?? accessibleText,
    ...(semantics?.state === undefined
      ? {}
      : {
          state: {
            ...(semantics.state.checked === undefined ? {} : { checked: semantics.state.checked }),
            ...(semantics.state.disabled === undefined
              ? {}
              : { disabled: semantics.state.disabled }),
            ...(semantics.state.expanded === undefined
              ? {}
              : { expanded: semantics.state.expanded }),
            ...(semantics.state.selected === undefined
              ? {}
              : { selected: semantics.state.selected }),
          },
        }),
    ...(semantics?.relationships === undefined
      ? {}
      : { relationships: Object.freeze([...semantics.relationships]) }),
    ...(semantics?.live === undefined ? {} : { live: semantics.live }),
    ...(semantics?.sensitive === undefined ? {} : { sensitive: semantics.sensitive }),
  };
}

function copySemantics(
  semantics: UICommonProps["semantics"] | undefined,
): UICommonProps["semantics"] | undefined {
  if (semantics === undefined) return undefined;
  return {
    role: semantics.role,
    ...(semantics.name === undefined ? {} : { name: semantics.name }),
    ...(semantics.description === undefined ? {} : { description: semantics.description }),
    ...(semantics.value === undefined ? {} : { value: semantics.value }),
    ...(semantics.state === undefined
      ? {}
      : {
          state: {
            ...(semantics.state.checked === undefined ? {} : { checked: semantics.state.checked }),
            ...(semantics.state.disabled === undefined
              ? {}
              : { disabled: semantics.state.disabled }),
            ...(semantics.state.expanded === undefined
              ? {}
              : { expanded: semantics.state.expanded }),
            ...(semantics.state.selected === undefined
              ? {}
              : { selected: semantics.state.selected }),
          },
        }),
    ...(semantics.relationships === undefined
      ? {}
      : { relationships: Object.freeze([...semantics.relationships]) }),
    ...(semantics.live === undefined ? {} : { live: semantics.live }),
    ...(semantics.sensitive === undefined ? {} : { sensitive: semantics.sensitive }),
  };
}

function visibleEntry(
  entry: MountEntry,
  origin: CustomSurfacePoint,
  clip: CustomSurfaceRect,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): boolean {
  const column = entry.absolute ? entry.column : origin.column + entry.column;
  const row = entry.absolute ? entry.row : origin.row + entry.row;
  if (!Number.isSafeInteger(column) || !Number.isSafeInteger(row)) return false;
  if (
    row < 0 ||
    row >= viewport.rows ||
    column < 0 ||
    column >= viewport.columns ||
    row < clip.row ||
    row >= clip.row + clip.height ||
    column < clip.column ||
    column >= clip.column + clip.width
  )
    return false;
  return true;
}

function rowElements(
  entries: readonly MountEntry[],
  origin: CustomSurfacePoint,
  options: CapturedOptions,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): readonly UIElement[] {
  const rows = new Map<number, MountEntry[]>();
  for (const entry of entries) {
    const row = entry.absolute ? entry.row : origin.row + entry.row;
    const list = rows.get(row) ?? [];
    list.push(entry);
    rows.set(row, list);
  }
  if (rows.size > MAX_MOUNT_ROWS)
    throw new UIInputError("custom surface rows exceed the mount limit");
  const sortedRows = [...rows.keys()].toSorted((left, right) => left - right);
  const result: UIElement[] = [];
  let previous = -1;
  for (const row of sortedRows) {
    if (row - previous > 1) {
      result.push(spacerRow(row - previous - 1, viewport.columns, previous + 1));
    }
    const rowEntries = rows.get(row) ?? [];
    result.push(rowElement(rowEntries, row, origin, options, viewport));
    previous = row;
  }
  return Object.freeze(result);
}

function spacerRow(rows: number, columns: number, startRow: number): UIElement {
  return createElement(
    "view",
    {
      style: {
        layout: {
          direction: "column",
          width: { kind: "cells", value: columns },
          height: { kind: "cells", value: Math.min(MAX_MOUNT_ROWS, rows) },
          overflow: "clip",
        },
      },
    },
    undefined,
    `surface-gap-${startRow}-${rows}`,
  );
}

function rowElement(
  entries: readonly MountEntry[],
  row: number,
  origin: CustomSurfacePoint,
  options: CapturedOptions,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIElement {
  const sorted = [...entries].toSorted(
    (left, right) => entryColumn(left, origin) - entryColumn(right, origin),
  );
  const children: UIElement[] = [];
  let cursor = 0;
  for (const [index, entry] of sorted.entries()) {
    const column = Math.max(0, entryColumn(entry, origin));
    if (column > cursor)
      children.push(createElement("text", { text: " ".repeat(column - cursor) }));
    const entryElement = entryElementFor(entry, row, origin, options, index);
    children.push(entryElement);
    cursor = Math.max(cursor, column + (entry.width ?? textWidth(entry.text)));
  }
  return createElement(
    "view",
    {
      style: {
        layout: {
          direction: "row",
          width: { kind: "cells", value: viewport.columns },
          height: { kind: "cells", value: 1 },
          overflow: "clip",
        },
      },
    },
    children,
    `surface-row-${row}`,
  );
}

function entryElementFor(
  entry: MountEntry,
  row: number,
  origin: CustomSurfacePoint,
  options: CapturedOptions,
  index: number,
): UIElement {
  const owner = entry.hitOwner ?? null;
  const semanticOwner = entry.semanticOwner ?? owner;
  const bindings = owner === null ? undefined : bindingsForOwner(owner, options);
  const interactive = bindings !== undefined && bindings.length > 0;
  const disabled = interactive && bindings.every((binding) => binding.disabled === true);
  const width = entry.width ?? Math.max(1, textWidth(entry.text));
  const props: Record<string, unknown> = {
    selectable: options.selectable,
    text: entry.text,
    ...(entry.style === undefined && !interactive && entry.width === undefined
      ? {}
      : {
          style: styleForEntry(entry.style, width, interactive, disabled),
        }),
    ...(semanticOwner === undefined
      ? {}
      : {
          semantics: {
            role: bindings === undefined || bindings.length === 0 ? "cell" : "button",
            name: semanticOwner,
            value: entry.text,
          },
        }),
    ...(bindings === undefined || bindings.length === 0 ? {} : { bindings }),
  };
  return createElement(
    "text",
    props,
    undefined,
    `surface-entry-${row}-${entryColumn(entry, origin)}-${index}`,
  );
}

function bindingsForOwner(
  owner: string,
  options: CapturedOptions,
): readonly UIActionBinding[] | undefined {
  validateOwner(owner);
  const configured = lookupBinding(options.hitBindings, owner);
  if (configured !== undefined) return normalizeBindings(configured);
  if (!options.autoBindHitOwners) return undefined;
  const binding: UIActionBinding = {
    commandId: owner,
    title: owner,
    disabled: false,
    keyboardRoutes: Object.freeze([{ keys: Object.freeze(["Enter"]) }]),
    pointerRoutes: Object.freeze([{ gesture: "activate", button: "primary" }]),
  };
  return Object.freeze([Object.freeze(binding)]);
}

function validateOwner(owner: string): void {
  if (owner.length === 0 || owner.length > MAX_OWNER_LENGTH || !OWNER_PATTERN.test(owner)) {
    throw new UIInputError("custom surface hit owners require stable identifiers");
  }
}

function lookupBinding(
  bindings: CapturedOptions["hitBindings"],
  owner: string,
): CustomSurfaceHitBinding | undefined {
  if (bindings === undefined) return undefined;
  for (const [key, value] of Object.entries(bindings)) {
    if (key === owner) return value;
  }
  return undefined;
}

function isReadonlyMap(
  value:
    | ReadonlyMap<string, CustomSurfaceHitBinding>
    | Readonly<Record<string, CustomSurfaceHitBinding>>,
): value is ReadonlyMap<string, CustomSurfaceHitBinding> {
  return typeof value.get === "function";
}

function normalizeBindings(value: CustomSurfaceHitBinding): readonly UIActionBinding[] {
  const values: readonly UIActionBinding[] = isBindingArray(value) ? value : [value];
  if (values.length === 0) return Object.freeze([]);
  return Object.freeze(values.map(normalizeBinding));
}

function isBindingArray(value: CustomSurfaceHitBinding): value is readonly UIActionBinding[] {
  return Array.isArray(value);
}

function normalizeBinding(value: UIActionBinding): UIActionBinding {
  if (value === null || typeof value !== "object") {
    throw new UIInputError("custom surface hit bindings require objects");
  }
  if (typeof value.commandId !== "string") {
    throw new UIInputError("custom surface hit bindings require command IDs");
  }
  if (value.title !== undefined && typeof value.title !== "string") {
    throw new UIInputError("custom surface hit binding titles require strings");
  }
  if (value.disabled !== undefined && typeof value.disabled !== "boolean") {
    throw new UIInputError("custom surface hit binding disabled flags require booleans");
  }
  const keyboardRoutes = normalizeKeyboardRoutes(value.keyboardRoutes);
  const pointerRoutes = normalizePointerRoutes(value.pointerRoutes);
  return Object.freeze({
    ...(value.actionId === undefined ? {} : { actionId: optionValue(value.actionId) }),
    ...(value.actionId !== undefined || value.actionKey === undefined
      ? {}
      : { actionKey: optionValue(value.actionKey) }),
    commandId: value.commandId,
    ...(value.title === undefined ? {} : { title: value.title }),
    ...(value.disabled === undefined ? {} : { disabled: value.disabled }),
    ...(keyboardRoutes === undefined ? {} : { keyboardRoutes }),
    ...(pointerRoutes === undefined ? {} : { pointerRoutes }),
  });
}

function normalizeKeyboardRoutes(
  routes: readonly { readonly keys: readonly string[] }[] | undefined,
): readonly { readonly keys: readonly string[] }[] | undefined {
  if (routes === undefined) return undefined;
  if (!Array.isArray(routes)) {
    throw new UIInputError("custom surface keyboard routes require arrays");
  }
  return Object.freeze(
    routes.map((route) => {
      const source: unknown = route;
      if (!recordValue(source) || !unknownArray(source.keys)) {
        throw new UIInputError("custom surface keyboard routes require key arrays");
      }
      return Object.freeze({
        keys: Object.freeze(
          source.keys.map((key: unknown) => {
            if (typeof key !== "string") {
              throw new UIInputError("custom surface keyboard route keys require strings");
            }
            return key;
          }),
        ),
      });
    }),
  );
}

function normalizePointerRoutes(
  routes:
    | readonly {
        readonly gesture: "activate" | "context" | "drag" | "scroll";
        readonly button?: "auxiliary" | "primary" | "secondary" | null;
      }[]
    | undefined,
):
  | readonly {
      readonly gesture: "activate" | "context" | "drag" | "scroll";
      readonly button?: "auxiliary" | "primary" | "secondary" | null;
    }[]
  | undefined {
  if (routes === undefined) return undefined;
  if (!Array.isArray(routes)) {
    throw new UIInputError("custom surface pointer routes require arrays");
  }
  return Object.freeze(
    routes.map((route) => {
      const source: unknown = route;
      if (!recordValue(source)) {
        throw new UIInputError("custom surface pointer routes require objects");
      }
      const gesture = source.gesture;
      if (
        gesture !== "activate" &&
        gesture !== "context" &&
        gesture !== "drag" &&
        gesture !== "scroll"
      ) {
        throw new UIInputError("custom surface pointer routes require supported gestures");
      }
      const button = source.button;
      if (
        button !== undefined &&
        button !== null &&
        button !== "auxiliary" &&
        button !== "primary" &&
        button !== "secondary"
      ) {
        throw new UIInputError("custom surface pointer routes require supported buttons");
      }
      return Object.freeze({
        gesture,
        ...(button === undefined ? {} : { button }),
      });
    }),
  );
}

function recordValue(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function unknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function styleForEntry(
  style: CustomSurfaceStyle | undefined,
  width: number | undefined,
  interactive: boolean,
  disabled: boolean,
): UIStyle {
  return {
    ...(style === undefined
      ? {}
      : {
          paint: {
            ...(style.foreground === undefined ? {} : { foreground: style.foreground }),
            ...(style.background === undefined ? {} : { background: style.background }),
            ...(style.attributes === undefined ? {} : { emphasis: style.attributes }),
          },
        }),
    ...(width === undefined && !interactive
      ? {}
      : {
          layout: {
            ...(width === undefined ? {} : { width: { kind: "cells" as const, value: width } }),
            ...(width === undefined ? {} : { overflow: "clip" as const }),
          },
        }),
    ...(interactive ? { interaction: { disabled, focusable: true } } : {}),
  };
}

function entryColumn(entry: MountEntry, origin: CustomSurfacePoint): number {
  return entry.absolute ? entry.column : origin.column + entry.column;
}

function fallbackChildren(value: UIChild | undefined): readonly UIElement[] {
  if (value === undefined) return Object.freeze([]);
  return createElement("fragment", {}, value).children;
}

function fallbackOrText(fallback: readonly UIElement[], text: string): readonly UIElement[] {
  return fallback.length > 0
    ? fallback
    : Object.freeze([createElement("text", { text: text.length > 0 ? text : "custom surface" })]);
}

function optionValue(value: UIKey): UIKey {
  if (typeof value === "bigint" || typeof value === "number" || typeof value === "string") {
    return value;
  }
  throw new UIInputError("custom surface IDs must be terminal-safe values");
}

function textWidth(value: string): number {
  let width = 0;
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    width +=
      code >= 0x1100 &&
      (code <= 0x115f ||
        code === 0x2329 ||
        code === 0x232a ||
        (code >= 0x2e80 && code <= 0xa4cf) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe10 && code <= 0xfe19) ||
        (code >= 0xfe30 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6))
        ? 2
        : 1;
  }
  return width;
}
