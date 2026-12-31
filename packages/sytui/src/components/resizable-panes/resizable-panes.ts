import { watchHandlerProps } from "../../handler-errors.ts";
import {
  Children,
  createContext,
  cloneElement,
  createElement,
  isValidElement,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useAscii, useDrawing } from "../../react/root-context.ts";
import { Separator } from "../separator/separator.ts";
import type { KeyboardEvent, PointerEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import { defineStrings } from "../shared/strings.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { HIT_SLOP } from "../shared/sizing.ts";
import { useEvent, useKeyedHandles, useMergedRefs, useRefProp } from "../shared/utils.ts";

type Orientation = "horizontal" | "vertical";

export interface ResizablePanelGroupRenderProps extends RenderValues {
  orientation: Orientation;
}

export interface ResizablePanelGroupProps extends Omit<
  RenderProps<ResizablePanelGroupRenderProps>,
  "children"
> {
  id?: string;
  /** `ResizablePanel`s and `ResizableHandle`s, directly. */
  children?: ReactNode;
  /** How the panels are laid out: `"horizontal"` (side by side, the default) or `"vertical"`. */
  orientation?: Orientation;
  /**
   * The size of every panel in percent, one per panel: the app holds the sizes, and a resize by the
   * user only moves them once `onLayout` has set them here.
   */
  sizes?: readonly number[];
  /** The size of every panel in percent, after a resize by the user. */
  onLayout?: (sizes: number[]) => void;
  /** Percentage points one arrow key moves a handle. Default 10. */
  keyboardResizeBy?: number;
  ref?: Ref<DirectHandle>;
}

export interface ResizablePanelRenderProps extends RenderValues {
  /** The panel's share of the group, in percent. */
  size: number;
}

export interface ResizablePanelProps extends RenderProps<ResizablePanelRenderProps> {
  id?: string;
  /** Percent of the group. Panels without one share what is left equally. */
  defaultSize?: number;
  /** Percent of the group. Default 0. */
  minSize?: number;
  /** Percent of the group. Default 100. */
  maxSize?: number;
  /**
   * The panel folds away to 0: a handle dragged past half of `minSize`, an arrow key pressed at
   * `minSize`, or Enter on a handle beside it, which also unfolds it.
   */
  collapsible?: boolean;
  ref?: Ref<DirectHandle>;
}

export interface ResizableHandleRenderProps extends RenderValues {
  /** The direction of the line: across the group's layout. */
  orientation: Orientation;
  isHovered: boolean;
  isDragging: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
}

export interface ResizableHandleProps extends RenderProps<ResizableHandleRenderProps> {
  id?: string;
  /** Draws a grip in the middle of the line. */
  withHandle?: boolean;
  isDisabled?: boolean;
  /** Default `"Resize panels"`. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  ref?: Ref<DirectHandle>;
}

interface GroupValue {
  readonly orientation: Orientation;
  readonly sizes: readonly number[];
  readonly keyboardResizeBy: number;
  readonly panelId: (index: number) => string;
  readonly panelRef: (index: number) => Ref<DirectHandle>;
  readonly panel: (index: number) => DirectHandle | undefined;
  /** The range the panel before handle `index` can take. */
  readonly range: (index: number) => readonly [number, number];
  /** Gives the panel before handle `index` this size; the panel after takes the difference. */
  readonly resize: (index: number, size: number, by: "key" | "pointer") => void;
  /** Folds or unfolds the collapsible panel beside handle `index`; false when neither is one. */
  readonly toggle: (index: number) => boolean;
  /** Back to the panels' default sizes. */
  readonly reset: () => void;
}

const GroupContext = createContext<GroupValue | null>(null);
/** A panel's place among the panels, or for a handle the place of the panel before it. */
const PlaceContext = createContext(-1);

function useGroup(part: string): GroupValue {
  const group = useContext(GroupContext);
  if (group === null) throw new Error(`${part} must be rendered inside a ResizablePanelGroup`);
  return group;
}

/** Panels without a `defaultSize` share the rest; the whole is scaled to 100. */
function initialSizes(panels: readonly ResizablePanelProps[]): number[] {
  const given = panels.reduce((sum, panel) => sum + (panel.defaultSize ?? 0), 0);
  const open = panels.filter((panel) => panel.defaultSize === undefined).length;
  const share = open === 0 ? 0 : Math.max(0, 100 - given) / open;
  const sizes = panels.map((panel) => panel.defaultSize ?? share);
  const total = sizes.reduce((sum, size) => sum + size, 0);
  return total === 0
    ? sizes
    : withinLimits(
        panels,
        sizes.map((size) => (size * 100) / total),
      );
}

/** Holds every panel to its limits and hands what that moved to the panels that still have room. */
function withinLimits(panels: readonly ResizablePanelProps[], sizes: number[]): number[] {
  // A folded panel stays folded: its `minSize` holds it only while it is open.
  const least = panels.map((panel, at) =>
    panel.collapsible === true && sizes[at] === 0 ? 0 : (panel.minSize ?? 0),
  );
  const most = panels.map((panel, at) => Math.max(panel.maxSize ?? 100, least[at] ?? 0));
  const held = sizes.map((size, at) => Math.min(Math.max(size, least[at] ?? 0), most[at] ?? 100));
  let spare = 100 - held.reduce((sum, size) => sum + size, 0);
  for (const [at, size] of held.entries()) {
    const room = (spare > 0 ? (most[at] ?? 100) : (least[at] ?? 0)) - size;
    const take = spare > 0 ? Math.min(spare, room) : Math.max(spare, room);
    held[at] = size + take;
    spare -= take;
  }
  return held;
}

/**
 * `size` for a panel that now has `own`, when it lies between folded and `least`: an arrow key steps
 * to the next of the two, a drag folds it past half of `least`.
 */
function snapped(size: number, own: number, least: number, by: "key" | "pointer"): number {
  if (size >= least) return size;
  if (by === "pointer") return size < least / 2 ? 0 : least;
  return size < own && own <= least ? 0 : least;
}

const GROUP_CLASS_NAMES = {
  horizontal: "flex flex-row w-full h-full min-w-0 min-h-0",
  vertical: "flex flex-col w-full h-full min-w-0 min-h-0",
} as const;

/**
 * Panels that share a row or a column, with a `ResizableHandle` between two of them to move the
 * edge by pointer or keys. The panels and handles are its direct children.
 */
export function ResizablePanelGroup(props: ResizablePanelGroupProps): ReactElement {
  const { orientation = "horizontal", keyboardResizeBy = 10, onLayout } = watchHandlerProps(props);
  const base = useId();
  const { handles, refOf } = useKeyedHandles();
  const panels: ResizablePanelProps[] = [];
  const keys: string[] = [];
  const placed = Children.toArray(props.children).map((child) => {
    if (!isValidElement(child)) return child;
    if (isElementOf(child, ResizablePanel)) {
      panels.push(child.props);
      keys.push(child.key ?? "");
    } else if (child.type !== ResizableHandle) {
      return child;
    }
    const place = panels.length - 1;
    return createElement(PlaceContext.Provider, { key: child.key, value: place }, child);
  });
  const signature = keys.join(" ");
  const [stored, setStored] = useState(() => ({ signature, sizes: initialSizes(panels) }));
  const controlled = props.sizes;
  if (controlled !== undefined && controlled.length !== panels.length) {
    throw new TypeError(
      `ResizablePanelGroup: sizes has ${String(controlled.length)} entries for ${String(panels.length)} panels`,
    );
  }
  // Panels came or went: the sizes start over from their defaults.
  const kept = stored.signature === signature ? stored.sizes : initialSizes(panels);
  if (stored.signature !== signature) setStored({ signature, sizes: kept });
  const sizes = controlled ?? kept;
  /** What a folded panel had, by its place, so that unfolding gives it back. */
  const [folded] = useState(() => new Map<number, number>());
  const commit = (next: number[]): void => {
    if (next.every((size, at) => Math.abs(size - (sizes[at] ?? 0)) < 0.001)) return;
    if (controlled === undefined) setStored({ signature, sizes: next });
    onLayout?.(next);
  };
  const range = (index: number): readonly [number, number] => {
    const before = panels[index];
    const after = panels[index + 1];
    const own = sizes[index];
    const next = sizes[index + 1];
    if (before === undefined || after === undefined || own === undefined || next === undefined)
      return [0, 0];
    const total = own + next;
    const low = Math.max(before.minSize ?? 0, total - (after.maxSize ?? 100));
    const high = Math.min(before.maxSize ?? 100, total - (after.minSize ?? 0));
    return [
      before.collapsible === true && total <= (after.maxSize ?? 100)
        ? 0
        : Math.max(0, Math.min(low, total)),
      after.collapsible === true && total <= (before.maxSize ?? 100)
        ? total
        : Math.max(0, Math.min(high, total)),
    ];
  };
  const resize = (index: number, size: number, by: "key" | "pointer"): void => {
    const before = panels[index];
    const after = panels[index + 1];
    const own = sizes[index];
    const next = sizes[index + 1];
    if (before === undefined || after === undefined || own === undefined || next === undefined)
      return;
    const total = own + next;
    const [low, high] = range(index);
    let target = Math.max(low, Math.min(high, size));
    if (before.collapsible === true) target = snapped(target, own, before.minSize ?? 0, by);
    if (after.collapsible === true) {
      target = total - snapped(total - target, next, after.minSize ?? 0, by);
    }
    commit(sizes.with(index, target).with(index + 1, total - target));
  };
  const toggle = (index: number): boolean => {
    const at = panels[index]?.collapsible === true ? index : index + 1;
    const panel = panels[at];
    const own = sizes[at];
    const other = sizes[at === index ? index + 1 : index];
    if (panel?.collapsible !== true || own === undefined || other === undefined) return false;
    let size = 0;
    if (own > 0) folded.set(at, own);
    else {
      size = Math.min(
        folded.get(at) ?? Math.max(panel.defaultSize ?? 0, panel.minSize ?? 0),
        own + other,
      );
    }
    commit(sizes.with(at, size).with(at === index ? index + 1 : index, own + other - size));
    return true;
  };
  const group: GroupValue = {
    orientation,
    sizes,
    keyboardResizeBy,
    panelId: (index) => panels[index]?.id ?? `${base}-panel-${String(index)}`,
    panelRef: refOf,
    panel: (index) => handles.get(index),
    range,
    resize,
    toggle,
    reset: () => commit(initialSizes(panels)),
  };
  const resolved = useRenderProps({
    ...props,
    values: { orientation },
    defaultClassName: GROUP_CLASS_NAMES[orientation],
    children: placed,
  });
  const refProp = useRefProp(props);
  return createElement(
    GroupContext.Provider,
    { value: group },
    createElement("div", toIntrinsicProps({ id: props.id, ...resolved, ...refProp })),
  );
}

function isElementOf(
  element: ReactElement,
  type: typeof ResizablePanel,
): element is ReactElement<ResizablePanelProps> {
  return element.type === type;
}

/** One share of a `ResizablePanelGroup`. */
export function ResizablePanel(props: ResizablePanelProps): ReactElement {
  const group = useGroup("ResizablePanel");
  const index = useContext(PlaceContext);
  const size = group.sizes[index] ?? 0;
  const ref = useMergedRefs<DirectHandle>(group.panelRef(index), useRefProp(props).ref);
  const resolved = useRenderProps({
    ...props,
    values: { size },
    defaultClassName: "flex flex-col min-w-0 min-h-0 overflow-hidden",
  });
  // The layout takes whole flex weights: hundredths of a percent.
  const style = { flexGrow: Math.round(size * 100), flexShrink: 1, flexBasis: "0px" };
  return createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      id: group.panelId(index),
      style: { ...style, ...resolved.style },
      ref,
    }),
  );
}

const resizeString = defineStrings("resizablePanes", {
  en: { handle: "Resize panels" },
  de: { handle: "Bereiche anpassen" },
  ja: { handle: "パネルのサイズを変更" },
  he: { handle: "שינוי גודל החלוניות" },
});

/** By the direction of the line: the handle runs along it. */
const HANDLE_CLASS_NAMES = {
  horizontal: "flex flex-row shrink-0 items-center self-stretch",
  vertical: "flex flex-col shrink-0 items-center self-stretch",
} as const;

/** The grip box of pixels, in the middle of its handle. */
const GRIP_PLACE = "absolute inset-0 flex items-center justify-center";
const GRIP_UPRIGHT = "w-[4px] h-[16px] rounded-full";
const GRIP_FLAT = "w-[16px] h-[4px] rounded-full scale-y-50";

/** The mark at the middle of a handle. It also shows keyboard focus where no colour can. */
function gripGlyph(
  ascii: boolean,
  horizontal: boolean,
  isFocusVisible: boolean,
  withHandle: boolean,
): string | null {
  if (isFocusVisible) return ascii ? "*" : "◆";
  if (!withHandle) return null;
  if (horizontal) return ascii ? "|" : "┃";
  return ascii ? "=" : "━";
}

/** The size a key asks of the panel before a handle; null for a key that moves nothing. */
function keyTarget(
  key: string,
  [grow, shrink]: readonly [string, string],
  size: number,
  step: number,
  [low, high]: readonly [number, number],
): number | null {
  if (key === grow) return size + step;
  if (key === shrink) return size - step;
  if (key === "Home") return low;
  return key === "End" ? high : null;
}

/** The arrow keys that grow and shrink the panel before a handle. */
function resizeKeys(horizontal: boolean, sign: number): readonly [string, string] {
  if (!horizontal) return ["ArrowDown", "ArrowUp"];
  return sign === 1 ? ["ArrowRight", "ArrowLeft"] : ["ArrowLeft", "ArrowRight"];
}

/** A handle's drag, and the double click that resets the sizes. */
function useHandleDrag({
  group,
  index,
  size,
  sign,
  horizontal,
  isDisabled,
  handle,
}: {
  readonly group: GroupValue;
  readonly index: number;
  readonly size: number;
  readonly sign: number;
  readonly horizontal: boolean;
  readonly isDisabled: boolean;
  readonly handle: RefObject<DirectHandle | null>;
}) {
  /** Where the drag began: the pointer's cell, the size before it, and percent per cell. */
  const grab = useRef<{ cell: number; size: number; perCell: number } | null>(null);
  const [isDragging, setDragging] = useState(false);
  const cellOf = (event: PointerEvent): number => (horizontal ? event.column : event.row);
  const lengthOf = (panel: number): number => {
    const rect = group.panel(panel)?.getRect();
    return (horizontal ? rect?.width : rect?.height) ?? 0;
  };
  const onPointerDown = useEvent((event: PointerEvent): void => {
    if (isDisabled || event.button !== "primary") return;
    // A double click puts the panels back to their default sizes.
    if (event.clickCount === 2) {
      group.reset();
      return;
    }
    const cells = lengthOf(index) + lengthOf(index + 1);
    if (cells <= 0) return;
    const total = size + (group.sizes[index + 1] ?? 0);
    grab.current = { cell: cellOf(event), size, perCell: total / cells };
    handle.current?.focus();
    setDragging(true);
  });
  const onPointerMove = useEvent((event: PointerEvent): void => {
    const from = grab.current;
    if (from === null) return;
    const dragged = from.size + (cellOf(event) - from.cell) * sign * from.perCell;
    group.resize(index, dragged, "pointer");
  });
  const release = useEvent((): void => {
    grab.current = null;
    setDragging(false);
  });
  const onPointerUp = useEvent((event: PointerEvent): void => {
    onPointerMove(event);
    release();
  });
  useLayoutEffect(() => {
    if (isDisabled) release();
  }, [isDisabled, release]);
  return { isDragging, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: release };
}

/** The grip of a handle: a text glyph on cells, a box on pixels, where a glyph does not meet the line. */
function useGrip(input: {
  horizontal: boolean;
  isFocusVisible: boolean;
  withHandle: boolean;
  lit: boolean;
}): { readonly element: ReactElement | null; readonly boxed: boolean } {
  const { horizontal, isFocusVisible, lit } = input;
  const glyph = gripGlyph(useAscii(), horizontal, isFocusVisible, input.withHandle);
  const drawing = useDrawing();
  if (glyph === null) return { element: null, boxed: false };
  if (drawing === "cells") {
    const element = createElement(
      "span",
      { className: lit ? (isFocusVisible ? "text-focus" : "text-ring") : "text-muted-foreground" },
      glyph,
    );
    return { element, boxed: false };
  }
  const shape = horizontal ? GRIP_UPRIGHT : GRIP_FLAT;
  const element = createElement("div", {
    className: `${shape} ${lit ? "bg-ring" : "bg-muted-foreground"}`,
  });
  return { element, boxed: true };
}

/** The line in two halves round a glyph, or one whole line with a box lying over its middle. */
function handleChildren(line: ReactElement, grip: ReturnType<typeof useGrip>): ReactElement[] {
  if (grip.boxed) {
    return [line, createElement("div", { key: "grip", className: GRIP_PLACE }, grip.element)];
  }
  return [
    cloneElement(line, { key: "start" }),
    ...(grip.element === null ? [] : [createElement("div", { key: "grip" }, grip.element)]),
    cloneElement(line, { key: "end" }),
  ];
}

/** The line between two panels: a `separator` that moves with the pointer and the arrow keys. */
export function ResizableHandle(props: ResizableHandleProps): ReactElement {
  const group = useGroup("ResizableHandle");
  const index = useContext(PlaceContext);
  const { direction, locale } = useLocale();
  const [low, high] = group.range(index);
  const size = group.sizes[index] ?? 0;
  // A handle without a panel on each side moves nothing.
  const isDisabled = props.isDisabled === true || index < 0 || group.sizes[index + 1] === undefined;
  const horizontal = group.orientation === "horizontal";
  const line: Orientation = horizontal ? "vertical" : "horizontal";
  const sign = horizontal && direction === "rtl" ? -1 : 1;

  const onKeyDown = (event: KeyboardEvent): void => {
    const modified = event.modifiers.some((key) => ["ctrl", "alt", "meta", "super"].includes(key));
    const target = keyTarget(
      event.key,
      resizeKeys(horizontal, sign),
      size,
      group.keyboardResizeBy,
      [low, high],
    );
    if (!modified && !isDisabled && event.key === "Enter" && group.toggle(index)) {
      event.preventDefault();
      return;
    }
    if (modified || isDisabled || target === null) {
      event.continuePropagation();
      return;
    }
    event.preventDefault();
    group.resize(index, target, "key");
  };
  const { ref: outer } = useRefProp(props);
  const { focusableProps, ref, handle, isFocused, isFocusVisible } = useFocusable({
    isDisabled,
    onKeyDown,
    ref: outer,
  });
  const { hoverProps, isHovered } = useHover({ isDisabled });

  const drag = useHandleDrag({ group, index, size, sign, horizontal, isDisabled, handle });
  const values: ResizableHandleRenderProps = {
    orientation: line,
    isHovered,
    isDragging: drag.isDragging,
    isFocused,
    isFocusVisible,
    isDisabled,
  };
  const lit = isFocusVisible || isHovered || drag.isDragging;
  const rule = createElement(Separator, {
    orientation: line,
    ...(lit ? { className: "border-ring" } : {}),
  });
  // Half of the line, stretched so the `Separator` inside fills it.
  const half = horizontal ? "flex flex-row flex-1 min-h-0" : "flex flex-col flex-1 min-w-0";
  const grip = useGrip({ horizontal, isFocusVisible, withHandle: props.withHandle === true, lit });
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: grip.boxed
      ? `${HANDLE_CLASS_NAMES[line]} relative justify-center`
      : HANDLE_CLASS_NAMES[line],
    defaultChildren: handleChildren(
      createElement("div", { key: "line", className: half }, rule),
      grip,
    ),
  });
  return createElement(
    "div",
    toIntrinsicProps({
      id: props.id,
      "aria-labelledby": props["aria-labelledby"],
      "aria-describedby": props["aria-describedby"],
      "aria-label": props["aria-label"] ?? resizeString(locale, "handle"),
      hitSlop: HIT_SLOP,
      ...resolved,
      ...focusableProps,
      ...hoverProps,
      onPointerDown: drag.onPointerDown,
      onPointerMove: drag.onPointerMove,
      onPointerUp: drag.onPointerUp,
      onPointerCancel: drag.onPointerCancel,
      role: "separator",
      "aria-orientation": line,
      "aria-valuenow": Math.round(size),
      "aria-valuemin": Math.round(low),
      "aria-valuemax": Math.round(high),
      "aria-controls": group.panelId(index),
      ref,
    }),
  );
}
