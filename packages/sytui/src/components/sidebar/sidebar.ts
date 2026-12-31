import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { watchHandlerProps } from "../../handler-errors.ts";
import { cn } from "../../jsx/class-names.ts";
import type { DirectHandle } from "../../react/index.ts";
import { Button, type ButtonProps } from "../button/button.ts";
import { Icon } from "../icon/icon.ts";
import { ScrollPanel } from "../scroll-panel/scroll-panel.ts";
import { Separator } from "../separator/separator.ts";
import { focusRing, useControl, type ControlSize } from "../shared/control.ts";
import type { PressEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { useLocale } from "../shared/i18n.ts";
import { usePress, type NoClickProps } from "../shared/press.ts";
import { ROW_STATES } from "../shared/row.ts";
import { defineStrings } from "../shared/strings.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { useRefProp } from "../shared/utils.ts";
import { useRowMarks } from "../shared/lost-fills.ts";

const sidebarString = defineStrings("sidebar", {
  en: { label: "Sidebar", toggle: "Toggle Sidebar" },
  de: { label: "Seitenleiste", toggle: "Seitenleiste umschalten" },
  ja: { label: "サイドバー", toggle: "サイドバーを切り替え" },
  he: { label: "סרגל צד", toggle: "הצגה או הסתרה של סרגל הצד" },
});

export interface SidebarState {
  readonly isExpanded: boolean;
  readonly setExpanded: (isExpanded: boolean) => void;
  readonly toggle: () => void;
}

export interface SidebarProviderProps {
  isExpanded?: boolean;
  /** Whether the sidebar starts open while `isExpanded` is not given. Default `true`. */
  defaultExpanded?: boolean;
  onExpandedChange?: (isExpanded: boolean) => void;
  /** Adds to the classes of the row that holds the sidebar and the content beside it. */
  className?: string;
  children?: ReactNode;
}

export interface SidebarRenderProps extends RenderValues {
  isExpanded: boolean;
  state: "expanded" | "collapsed";
}

export interface SidebarProps extends RenderProps<SidebarRenderProps> {
  id?: string;
  /** The edge it stands on. Default `"left"`. */
  side?: "left" | "right";
  /**
   * What collapsing does: `"offcanvas"` (the default) takes it off the screen, `"icon"` leaves a
   * rail of the items' icons, `"none"` keeps it open.
   */
  collapsible?: "offcanvas" | "icon" | "none";
  /** Default `"Sidebar"`. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  ref?: Ref<DirectHandle>;
}

export interface SidebarSectionProps {
  id?: string;
  /** Adds to the look. */
  className?: string;
  children?: ReactNode;
  ref?: Ref<DirectHandle>;
}

export interface SidebarItemRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  /** `aria-current` marks this item. */
  isCurrent: boolean;
  /** The sidebar is a rail of icons. */
  isIconOnly: boolean;
}

export interface SidebarItemProps extends RenderProps<SidebarItemRenderProps>, NoClickProps {
  id?: string;
  /** Stands before the label, and alone on a collapsed `"icon"` sidebar. */
  icon?: ReactNode;
  /** The item's name when the children are not a string: a rail shows and announces it. */
  textValue?: string;
  /** Marks the item as the current location (`"page"`, `"step"`, ...); `"false"` unmarks it. */
  "aria-current"?: string;
  "aria-label"?: string;
  isDisabled?: boolean;
  autoFocus?: boolean;
  /** Default `"small"`: one row. */
  size?: ControlSize;
  onPress?: (event: PressEvent) => void;
  ref?: Ref<DirectHandle>;
}

interface SidebarContextValue extends SidebarState {
  /** The ids of the sidebars `SidebarTrigger` opens and closes. */
  readonly sidebarIds: readonly string[];
  /** Adds a sidebar's id; the returned function takes it out again. */
  readonly register: (id: string) => () => void;
}

const ProviderContext = createContext<SidebarContextValue | null>(null);
/** `true` on a sidebar collapsed to its icons. */
const IconOnlyContext = createContext(false);
/** What a `SidebarGroupLabel` takes from its group: the id to carry, and a way to say it is there. */
const GroupLabelContext = createContext<{
  readonly id: string;
  readonly setMounted: (mounted: boolean) => void;
} | null>(null);

/** Whether the sidebar is open, and how to open or close it. */
export function useSidebar(): SidebarState {
  return useProvider("useSidebar");
}

function useProvider(part: string): SidebarContextValue {
  const value = useContext(ProviderContext);
  if (value === null) throw new Error(`${part} must be used inside a SidebarProvider`);
  return value;
}

/** Holds whether the `Sidebar` is open, for it, its `SidebarTrigger` and the content beside it. */
export function SidebarProvider(given: SidebarProviderProps): ReactElement {
  const props = watchHandlerProps(given);
  const [own, setOwn] = useState(props.defaultExpanded ?? true);
  const isExpanded = props.isExpanded ?? own;
  const [sidebarIds, setSidebarIds] = useState<readonly string[]>([]);
  const register = useCallback((id: string) => {
    setSidebarIds((ids) => [...ids, id]);
    return () => setSidebarIds((ids) => ids.filter((other) => other !== id));
  }, []);
  const setExpanded = (next: boolean): void => {
    if (next === isExpanded) return;
    setOwn(next);
    props.onExpandedChange?.(next);
  };
  const value: SidebarContextValue = {
    isExpanded,
    setExpanded,
    toggle: () => setExpanded(!isExpanded),
    sidebarIds,
    register,
  };
  return createElement(
    ProviderContext.Provider,
    { value },
    createElement(
      "div",
      { className: cn("flex flex-row w-full h-full min-h-0", props.className) },
      props.children,
    ),
  );
}

const SIDEBAR_CLASS_NAME =
  "flex flex-col shrink-0 h-full min-h-0 gap-1 bg-sidebar text-sidebar-foreground border-sidebar-border";

/** A column of navigation beside the content: header, scrolling content and footer. */
export function Sidebar(props: SidebarProps): ReactElement {
  const { side = "left", collapsible = "offcanvas" } = props;
  const provider = useProvider("Sidebar");
  const { locale } = useLocale();
  // The sides are physical, while the row beside the content starts at the right in right-to-left.
  const place = side === "left" ? "order-first rtl:order-last" : "order-last rtl:order-first";
  const isExpanded = collapsible === "none" || provider.isExpanded;
  const isIconOnly = !isExpanded && collapsible === "icon";
  const state = isExpanded ? "expanded" : "collapsed";
  const resolved = useRenderProps({
    ...props,
    values: { isExpanded, state },
    defaultClassName: `${SIDEBAR_CLASS_NAME} ${isIconOnly ? "w-[8ch]" : "w-[28ch]"} ${side === "left" ? "border-r" : "border-l"} ${place}`,
  });
  const refProp = useRefProp(props);
  const ownId = useId();
  const id = props.id ?? ownId;
  const { register } = provider;
  useEffect(() => register(id), [register, id]);
  // Off the screen it stays mounted, so what it holds keeps its state.
  const isHidden = !isExpanded && collapsible === "offcanvas";
  return createElement(
    IconOnlyContext.Provider,
    { value: isIconOnly },
    createElement(
      "div",
      toIntrinsicProps({
        "aria-labelledby": props["aria-labelledby"],
        "aria-label": props["aria-label"] ?? sidebarString(locale, "label"),
        "data-side": side,
        "data-collapsible": isExpanded ? undefined : collapsible,
        ...resolved,
        className: isHidden ? cn(resolved.className, "hidden") : resolved.className,
        id,
        role: "navigation",
        ...refProp,
      }),
    ),
  );
}

function section(props: SidebarSectionProps, base: string): ReactElement {
  return createElement("div", toIntrinsicProps({ ...props, className: cn(base, props.className) }));
}

export function SidebarHeader(props: SidebarSectionProps): ReactElement {
  return section(props, "flex flex-col shrink-0 px-1");
}

export function SidebarFooter(props: SidebarSectionProps): ReactElement {
  return section(props, "flex flex-col shrink-0 px-1");
}

/** The area beside the sidebar. */
export function SidebarInset(props: SidebarSectionProps): ReactElement {
  return section(props, "flex flex-col flex-1 min-w-0 min-h-0");
}

/** The middle of the sidebar, which scrolls when its groups do not fit. */
export function SidebarContent(props: SidebarSectionProps): ReactElement {
  return createElement(ScrollPanel, { ...props, className: cn("gap-1 px-1", props.className) });
}

/** Items that belong together, named by their `SidebarGroupLabel`. */
export function SidebarGroup(
  props: SidebarSectionProps & { "aria-label"?: string; "aria-labelledby"?: string },
): ReactElement {
  const id = useId();
  const [hasLabel, setHasLabel] = useState(false);
  const label = useMemo(() => ({ id, setMounted: setHasLabel }), [id]);
  // A caller's own name wins, and without a label there is nothing to point at.
  const labelledBy =
    props["aria-labelledby"] ?? (hasLabel && props["aria-label"] === undefined ? id : undefined);
  return createElement(
    GroupLabelContext.Provider,
    { value: label },
    createElement(
      "div",
      toIntrinsicProps({
        ...props,
        role: "group",
        "aria-labelledby": labelledBy,
        className: cn("flex flex-col shrink-0", props.className),
      }),
    ),
  );
}

/** The heading of a `SidebarGroup`; a rail of icons has no room for it. */
export function SidebarGroupLabel(props: Omit<SidebarSectionProps, "id">): ReactElement {
  const group = useContext(GroupLabelContext);
  const setMounted = group?.setMounted;
  useLayoutEffect(() => {
    setMounted?.(true);
    return () => setMounted?.(false);
  }, [setMounted]);
  const isIconOnly = useContext(IconOnlyContext);
  return createElement(
    "span",
    toIntrinsicProps({
      ...props,
      id: group?.id,
      className: cn(
        "truncate px-1 text-muted-foreground",
        props.className,
        isIconOnly ? "hidden" : undefined,
      ),
    }),
  );
}

export function SidebarSeparator(props: { className?: string }): ReactElement {
  return createElement(Separator, {
    className: cn("border-sidebar-border shrink-0", props.className),
  });
}

/** Opens and closes the sidebar. It may stand anywhere inside the `SidebarProvider`. */
export function SidebarTrigger(props: ButtonProps): ReactElement {
  const { isExpanded, toggle, sidebarIds } = useProvider("SidebarTrigger");
  const { locale } = useLocale();
  return createElement(Button, {
    variant: "quiet",
    size: "small",
    "aria-label": sidebarString(locale, "toggle"),
    children: createElement(Icon, { name: "menu" }),
    ...props,
    className:
      typeof props.className === "function" ? props.className : cn("self-center", props.className),
    ...(sidebarIds.length === 0 ? {} : { "aria-controls": sidebarIds.join(" ") }),
    "aria-expanded": isExpanded,
    onPress: (event: PressEvent) => {
      props.onPress?.(event);
      toggle();
    },
  });
}

const ITEM_CLASS_NAME =
  "flex shrink-0 flex-row items-center justify-start gap-1 w-full min-w-0 overflow-hidden text-start";
/** A row's states in the sidebar's own colours, where the current item is the selected row. */
const SIDEBAR_STATES =
  "text-sidebar-foreground data-[selected]:bg-sidebar-accent data-[selected]:text-sidebar-accent-foreground data-[selected]:data-[hovered]:bg-sidebar-accent/80 data-[selected]:data-[pressed]:bg-sidebar-accent/60 data-[selected]:font-bold";
/** After the control's ring, so `--color-sidebar-ring` colours both the ring and the filled row. */
const SIDEBAR_FOCUS =
  "data-[focus-visible]:ring-sidebar-ring data-[focus-visible]:bg-sidebar-ring data-[focus-visible]:text-ring-foreground data-[hovered]:data-[focus-visible]:bg-sidebar-ring data-[hovered]:data-[focus-visible]:text-ring-foreground data-[selected]:data-[focus-visible]:bg-sidebar-ring data-[selected]:data-[focus-visible]:text-ring-foreground data-[selected]:data-[hovered]:data-[focus-visible]:bg-sidebar-ring data-[selected]:data-[hovered]:data-[focus-visible]:text-ring-foreground";

/** A row of the sidebar that does something when pressed; `aria-current` marks where the user is. */
export function SidebarItem(props: SidebarItemProps): ReactElement {
  const { isDisabled = false } = props;
  const isIconOnly = useContext(IconOnlyContext);
  const current = props["aria-current"];
  const isCurrent = current !== undefined && current !== "false";
  const { hoverProps, isHovered } = useHover({ isDisabled });
  const { pressProps, isPressed } = usePress({
    isDisabled,
    ...(props.onPress === undefined ? {} : { onPress: props.onPress }),
  });
  const { ref: outer } = useRefProp(props);
  const { focusableProps, ref, isFocused, isFocusVisible } = useFocusable({
    isDisabled,
    autoFocus: props.autoFocus === true,
    ref: outer,
  });
  const control = useControl(props.size ?? "small");
  const values: SidebarItemRenderProps = {
    isHovered,
    isPressed,
    isFocused,
    isFocusVisible,
    isDisabled,
    isCurrent,
    isSelected: isCurrent,
    isIconOnly,
  };
  const marks = useRowMarks("sidebar");
  const resolved = useRenderProps({
    ...props,
    values,
    defaultClassName: cn(
      ITEM_CLASS_NAME,
      ROW_STATES,
      SIDEBAR_STATES,
      focusRing(control),
      SIDEBAR_FOCUS,
      marks,
      control.box,
      isIconOnly ? "justify-center px-0" : "px-1",
    ),
  });
  const name =
    props.textValue ?? (typeof resolved.children === "string" ? resolved.children : undefined);
  const content = isIconOnly
    ? // Without an icon the rail shows the first letter of the name.
      createElement("div", null, props.icon ?? Array.from(name ?? "")[0])
    : [
        props.icon === undefined
          ? null
          : createElement(
              // A box, not text: an `Icon` is one.
              "div",
              // Decoration beside the label, which alone names the item.
              { key: "icon", className: "shrink-0", "aria-hidden": true },
              props.icon,
            ),
        typeof resolved.children === "string"
          ? createElement(
              "span",
              { key: "label", className: "truncate min-w-0 flex-1" },
              resolved.children,
            )
          : createElement(
              "div",
              { key: "label", className: "flex flex-row min-w-0 flex-1" },
              resolved.children,
            ),
      ];
  return createElement(
    "div",
    toIntrinsicProps({
      id: props.id,
      "aria-current": current,
      "aria-label": props["aria-label"] ?? (isIconOnly ? name : undefined),
      ...(isCurrent ? { "data-current": "true" } : {}),
      ...resolved,
      children: content,
      ...hoverProps,
      ...pressProps,
      ...focusableProps,
      role: "button",
      ref,
    }),
  );
}
