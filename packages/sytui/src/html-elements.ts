import type { CSSProperties, Key, ReactNode, Ref } from "react";
import type {
  DirectKeyEvent,
  DirectPasteEvent,
  DirectPointerEvent,
  DirectPressEvent,
  DirectStateEvent,
} from "./direct-event-types.ts";
import type { UIThemeGlyphName, UICommonProps, UIResponsiveProps } from "./jsx/index.ts";
import type {
  DirectHandle,
  DirectLayoutEvent,
  DirectScrollEvent,
  DirectWheelEvent,
} from "./react/direct/public-instance.ts";

/** What `onSubmit` receives: Enter pressed anywhere inside the form. */
interface HtmlSubmitEvent {
  readonly type: "submit";
  readonly target: DirectHandle;
}

/**
 * Props every HTML tag accepts. Events follow the DOM names; payloads are the terminal's own
 * (press, key, focus and scroll events), not DOM `Event` objects.
 */
interface HtmlProps extends Omit<UICommonProps, "children" | "style">, UIResponsiveProps {
  readonly children?: ReactNode;
  readonly key?: Key;
  readonly ref?: Ref<DirectHandle> | undefined;
  /** Flat CSS declarations. */
  readonly style?:
    | UICommonProps["style"]
    | (CSSProperties & { readonly [name: `--${string}`]: string | number | undefined });
  /** Not a prop: a press is `onClick`, and `useAction` handles a command of the app's bindings. */
  readonly onAction?: "SyTUI calls no onAction on an element: use onClick, or useAction";
  readonly hidden?: boolean;
  readonly disabled?: boolean;
  /** Takes the focus when it mounts, if it can be focused. */
  readonly autoFocus?: boolean;
  readonly tabIndex?: number;
  /**
   * `true`: the element can take the focus and is a Tab stop, unless `tabIndex={-1}`. `false`: it
   * never takes the focus, also with a press handler or `tabIndex={0}`; a click still presses it.
   */
  readonly focusable?: boolean;
  /** `false`: a click activates the element but leaves focus where it was; Tab still reaches it. */
  readonly pointerFocus?: boolean;
  /** Grow the pointer hit area to at least this many CSS px each way, without changing layout or drawing; a sibling's visible bounds still win. */
  readonly hitSlop?: number;
  readonly role?: string;
  readonly title?: string;
  readonly href?: string;
  /** Draw the text twice as wide and tall; only with the `textSizing` run option, and inherited by descendants. */
  readonly textScale?: 1 | 2;
  readonly src?: string;
  readonly alt?: string;
  readonly type?: string;
  readonly name?: string;
  readonly open?: boolean;
  readonly htmlFor?: string;
  readonly value?: string | number;
  readonly defaultValue?: string;
  readonly checked?: boolean;
  readonly placeholder?: string;
  readonly required?: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly multiline?: boolean;
  readonly label?: string;
  /**
   * On `span`: let the text be selected. On an element around such text, as the class
   * `select-text`: a drag may also start beside the text, anywhere in the element but on a control.
   */
  readonly selectable?: boolean;
  /** On `span`: the name of a theme glyph. */
  readonly glyph?: UIThemeGlyphName;
  readonly readOnly?: boolean;
  readonly [name: `aria-${string}`]: string | number | boolean | undefined;
  readonly [name: `data-${string}`]: string | number | boolean | undefined;
  /** A press: a click, or Enter or Space on the focused element. */
  readonly onClick?: (event: DirectPressEvent) => void;
  /**
   * The same press under the name components use. With both, each runs once with the same event,
   * `onClick` first.
   */
  readonly onPress?: (event: DirectPressEvent) => void;
  readonly onKeyDown?: (event: DirectKeyEvent) => void;
  readonly onKeyUp?: (event: DirectKeyEvent) => void;
  /** Like `onKeyDown`/`onKeyUp`, on the way down to the focused element, before theirs. */
  readonly onKeyDownCapture?: (event: DirectKeyEvent) => void;
  readonly onKeyUpCapture?: (event: DirectKeyEvent) => void;
  /** A wheel report over the element; the element claims it, so nothing scrolls unless the handler calls `event.scroll`. */
  readonly onWheel?: (event: DirectWheelEvent) => void;
  /** The focused element receives a paste that no `input` or `textarea` took, with its text. */
  readonly onPaste?: (event: DirectPasteEvent) => void;
  readonly onFocus?: (event: DirectStateEvent) => void;
  readonly onBlur?: (event: DirectStateEvent) => void;
  /**
   * Like `onFocus`/`onBlur` but for the element and everything inside it (the DOM's `focusin`/
   * `focusout`; `onFocus` itself does not bubble). Each ancestor the focus entered or left is
   * called once per move, with the descendant that gained or lost focus as `target`.
   */
  readonly onFocusWithin?: (event: DirectStateEvent) => void;
  readonly onBlurWithin?: (event: DirectStateEvent) => void;
  /**
   * An `input` or `textarea` reports its new text as a string, on each edit. `onInput` is the same
   * report; with both, each runs once per edit, `onInput` first.
   */
  readonly onChange?: (value: string) => void;
  readonly onInput?: (value: string) => void;
  readonly onSubmit?: (event: HtmlSubmitEvent) => void;
  readonly onMouseEnter?: (event: DirectStateEvent) => void;
  readonly onMouseLeave?: (event: DirectStateEvent) => void;
  /** The same events as `onMouseEnter` and `onMouseLeave`; with both names, the mouse one runs first. */
  readonly onHoverStart?: (event: DirectStateEvent) => void;
  readonly onHoverEnd?: (event: DirectStateEvent) => void;
  /** A pointer press goes to the nearest element at or above the hit one with any pointer handler, which captures the pointer until release. */
  readonly onPointerDown?: (event: DirectPointerEvent) => void;
  readonly onPointerMove?: (event: DirectPointerEvent) => void;
  readonly onPointerUp?: (event: DirectPointerEvent) => void;
  readonly onPointerCancel?: (event: DirectPointerEvent) => void;
  /** The second click of a double click. */
  readonly onDoubleClick?: (event: DirectPointerEvent) => void;
  /** The secondary button went down. */
  readonly onContextMenu?: (event: DirectPointerEvent) => void;
  /** A click with the middle or secondary button. */
  readonly onAuxClick?: (event: DirectPointerEvent) => void;
  /** The element's placement or scroll state changed after an accepted commit. */
  readonly onLayoutChange?: (event: DirectLayoutEvent) => void;
  readonly onScroll?: (event: DirectScrollEvent) => void;
  /** On a scrolling element: the name scroll-linked elements use to refer to it. */
  readonly scrollId?: string;
  /**
   * On an element inside a track: it is the thumb of the scroll container named by `scrollId`. The
   * engine sizes and places it in the same frame that scrolls the container, wherever the two sit
   * in the tree; `onScroll` arrives a frame later and cannot do this.
   */
  readonly scrollThumbFor?: string;
}

type HtmlTag =
  | "div"
  | "span"
  | "p"
  | "h1"
  | "h2"
  | "h3"
  | "h4"
  | "h5"
  | "h6"
  | "a"
  | "button"
  | "input"
  | "textarea"
  | "select"
  | "option"
  | "label"
  | "form"
  | "fieldset"
  | "legend"
  | "ul"
  | "ol"
  | "li"
  | "img"
  | "table"
  | "thead"
  | "tbody"
  | "tfoot"
  | "tr"
  | "th"
  | "td"
  | "section"
  | "header"
  | "footer"
  | "nav"
  | "main"
  | "article"
  | "aside"
  | "strong"
  | "em"
  | "b"
  | "i"
  | "u"
  | "s"
  | "small"
  | "mark"
  | "code"
  | "pre"
  | "kbd"
  | "hr"
  | "br"
  | "progress"
  | "meter"
  | "details"
  | "summary"
  | "dialog";

export type HtmlIntrinsicElements = { readonly [Tag in HtmlTag]: HtmlProps };
