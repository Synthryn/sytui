import type { SemanticRole } from "../spec/index.ts";
import type { StyleTheme } from "../core/style-types.ts";
import type { UIStyle, UIStyleForTheme, UILifecycleMotion } from "./types-style.ts";
import type { ChildProcessProvider } from "./child-process.ts";
import type { MarkupProvider } from "./markup.ts";
import type { TextWrapProvider } from "./text-wrap.ts";

export type UIKey = string | number | bigint;
export type UIThemeGlyphName =
  | "horizontal"
  | "vertical"
  | "corner"
  | "bullet"
  | "border"
  | "selection"
  | (string & Record<never, never>);

export interface UIViewport {
  readonly columns: number;
  readonly rows: number;
}

export interface UIMeasuredScrollTarget {
  readonly node: string;
  readonly generation: string;
  readonly nativeNode: string;
}

/** A host's richer commit type is assignable to this. */
export interface UIMeasuredScrollCommit {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
  readonly geometry?: Readonly<{
    readonly witness?: Readonly<{
      readonly transaction: string;
      readonly sessionGeneration: string;
      readonly sceneRevision: string;
      readonly rootEpoch: string;
      readonly columns: number;
      readonly rows: number;
    }>;
    readonly placements: readonly Readonly<{
      readonly node: string;
      readonly generation: string;
      readonly nativeNode: string;
      readonly owner?: string | null;
      readonly nativeOwner?: string | null;
      readonly visible?: boolean;
      readonly isOverlay?: boolean;
      readonly rect?: Readonly<{ readonly row?: number; readonly height: number }>;
      readonly contentRect: Readonly<{ readonly row?: number; readonly height: number }>;
      readonly scrollExtent: Readonly<{ readonly height: number }>;
      readonly scrollOffset: Readonly<{ readonly rows: number }>;
      readonly visibleChildAnchor?: Readonly<{
        readonly child: UIMeasuredScrollTarget;
        readonly intraChildRow: number;
        readonly viewportRow: number;
      }> | null;
    }>[];
  }>;
}

export interface UIMeasuredScroll {
  readonly commit: UIMeasuredScrollCommit;
  readonly target: UIMeasuredScrollTarget;
}

/** `publicNodeId` is the public node id in decimal. */
export type UIMeasuredScrollLookup = (publicNodeId: string) => UIMeasuredScroll | null;

/**
 * Reads the content width, in cells, that the renderer's layout placed for each of `targets`,
 * elements of the resolved `tree`. Elements the layout did not place are absent. `role` says
 * whether `tree` carries the factories' real output or empty boxes in its place, so a layout can
 * keep one incremental state per role; the answer never depends on it.
 */
export type ViewportLayoutMeasure = (
  tree: UIElement,
  targets: readonly UIElement[],
  role?: "content" | "box",
) => ReadonlyMap<UIElement, number>;

export interface RenderContext {
  readonly viewport: UIViewport;
  /**
   * Rust-applied scroll geometry from the host's latest accepted commit,
   * resolved when called; absent when the host measures nothing.
   */
  readonly measuredScrollFor?: UIMeasuredScrollLookup;
  /**
   * Ask the host to focus a node when the next frame commits, if the node is
   * eligible then and the user has not moved focus since. Safe during render
   * and in effects; the host renders a frame to apply it.
   */
  /** Focuses the element with this `id` prop or native node id. */
  readonly requestFocus?: (target: bigint | string) => void;
  /**
   * Rust-canonical text wrapping from the host's native engine; absent when
   * the host has no native wrapping, in which case wrapped text fails closed.
   */
  readonly textWrap?: TextWrapProvider;
  /**
   * Rust-canonical Markdown parsing and syntax highlighting from the host's native engine;
   * absent when the host has none, in which case `Markdown` and `CodeBlock` fail closed.
   */
  readonly markup?: MarkupProvider;
  /**
   * Native child processes on their own PTY, for `TerminalSurface`; absent when the host has none
   * (no native artifact, or a platform without PTYs), in which case a hosted surface fails closed.
   */
  readonly childProcess?: ChildProcessProvider;
  /**
   * Native layout's placed widths. When present, each viewport factory lays out at the width the
   * host's layout gives its element instead of the frame width; absent, factories see the frame.
   */
  readonly measureLayout?: ViewportLayoutMeasure;
}

export type AppRenderContext = RenderContext;
export type UISemanticRole = SemanticRole;

export interface UISemanticState {
  readonly checked?: boolean | null;
  readonly disabled?: boolean;
  readonly expanded?: boolean | null;
  readonly selected?: boolean;
}

export interface UISemantics {
  readonly role: UISemanticRole;
  readonly name?: string;
  readonly description?: string;
  readonly value?: string;
  readonly state?: UISemanticState;
  readonly relationships?: readonly UIKey[];
  readonly live?: "assertive" | "off" | "polite";
  readonly sensitive?: boolean;
}

export interface UIKeyboardRoute {
  readonly keys: readonly string[];
}

export interface UIPointerRoute {
  readonly gesture: "activate" | "context" | "drag" | "scroll";
  readonly button?: "auxiliary" | "primary" | "secondary" | null;
}

export interface UIActionBinding {
  readonly actionId?: UIKey;
  readonly actionKey?: UIKey;
  readonly commandId: string;
  readonly title?: string;
  readonly disabled?: boolean;
  readonly keyboardRoutes?: readonly UIKeyboardRoute[];
  readonly pointerRoutes?: readonly UIPointerRoute[];
}

export type UIElementKind =
  | "custom-surface"
  | "fragment"
  | "input"
  | "overlay"
  | "portal"
  | "scroll-area"
  | "text"
  | "view";

export type UIPropValue =
  | boolean
  | bigint
  | null
  | number
  | string
  | Uint8Array
  | readonly UIPropValue[]
  | Readonly<{ readonly [key: string]: UIPropValue }>;

export type UIChild = UIElement | boolean | null | number | string | bigint | readonly UIChild[];

export interface UIElement {
  readonly kind: UIElementKind;
  readonly key: string | null;
  readonly props: Readonly<{ readonly [key: string]: UIPropValue }>;
  readonly children: readonly UIElement[];
}

export interface UICommonProps {
  readonly children?: UIChild;
  readonly className?: string;
  readonly lifecycleMotion?: UILifecycleMotion;
  readonly id?: UIKey;
  readonly stacking?: "content" | "backdrop";
  readonly style?: UIStyle;
  readonly semantics?: UISemantics;
  readonly bindings?: readonly UIActionBinding[];
}

export type UICommonPropsForTheme<Theme extends StyleTheme> = Omit<
  UICommonProps,
  "className" | "style"
> & {
  readonly className?: string;
  readonly style?: UIStyleForTheme<Theme>;
};

export type UIPropsForTheme<Props extends UICommonProps, Theme extends StyleTheme> = Omit<
  Props,
  keyof UICommonProps
> &
  UICommonPropsForTheme<Theme>;

export interface UIResponsiveProps {
  readonly responsive?: Readonly<{
    readonly narrowLabel?: string;
    readonly wideLabel?: string;
    readonly narrowText?: string;
    readonly wideText?: string;
    readonly narrowValue?: string;
    readonly wideValue?: string;
  }>;
}

export interface ViewProps extends UICommonProps, UIResponsiveProps {
  readonly label?: string;
}

export interface TextProps extends UICommonProps, UIResponsiveProps {
  readonly text?: string;
  readonly selectable?: boolean;
  readonly glyph?: UIThemeGlyphName;
}

export interface InputProps extends UICommonProps, UIResponsiveProps {
  readonly value?: string;
  readonly readOnly?: boolean;
  readonly placeholder?: string;
  readonly multiline?: boolean;
  /** UTF-16 caret offset used to project the focused terminal cursor. */
  readonly cursor?: number;
  /** Optional UTF-16 selection bounds; the frame renders the active endpoint as a caret. */
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly selection?: Readonly<{ readonly start?: number; readonly end?: number }>;
}

export interface ScrollAreaProps extends UICommonProps {
  readonly children?: UIChild;
  readonly offsetColumn?: number;
  readonly offsetRow?: number;
  /**
   * Opt-in stick-to-bottom, like a chat or log view: an area scrolled to its
   * end keeps following the end as content grows. Default false, as in a
   * browser: `offsetRow` (default 0) is always honoured, so a document that
   * starts empty and fills stays at the top.
   */
  readonly followEnd?: boolean;
}

export interface PortalProps extends UICommonProps {
  readonly children?: UIChild;
  readonly target?: string;
}

export interface OverlayProps extends UICommonProps {
  readonly layer?: "chrome" | "popover" | "modal" | "system";
  /** Explicit visual anchor admitted only for nested popover surfaces. */
  readonly anchorId?: UIKey;
  readonly anchorKey?: UIKey;
  /** Owner-relative leading placement in cells. */
  readonly placementColumn?: number;
  /** Owner-relative leading placement in cells. */
  readonly placementRow?: number;
  /** Owner-relative trailing placement in cells. */
  readonly placementRight?: number;
  /** Owner-relative trailing placement in cells. */
  readonly placementBottom?: number;
  /**
   * A pointer on the border of the enclosing anchored overlay: the plan puts this overlay on the
   * border cell facing the anchor's centre.
   */
  readonly arrow?: boolean;
}

export interface CustomSurfaceProps extends UICommonProps {
  readonly children?: UIChild;
  readonly protocol?: string;
  readonly alt?: string;
}

/**
 * Excess-property checks only apply to object literals, so a typo on a variable would slip past
 * all-optional props. Unknown keys become `never`; open-record components stay open.
 */
export type UIComponentProps<Shape extends object, Input extends Shape = Shape> = Input &
  ([keyof Shape] extends [never]
    ? Readonly<Record<string, unknown>>
    : [string] extends [keyof Input]
      ? Readonly<Record<string, unknown>>
      : { readonly [Key in Exclude<keyof Input, keyof Shape>]: never });

export type UIComponent<Props extends object = Readonly<Record<string, unknown>>> = <
  Input extends Props,
>(
  props: UIComponentProps<Props, Input>,
) => UIElement;
export type UIComponentShape<Component extends (...args: never[]) => UIElement> =
  Component extends (props: infer Props) => UIElement
    ? Props extends object
      ? Props
      : never
    : never;

/** Binds a component to a theme's tokens and aliases; the runtime component is unchanged. */
export type UIComponentForTheme<
  Component extends (...args: never[]) => UIElement,
  Theme extends StyleTheme,
> = UIComponent<UIPropsForTheme<UIComponentShape<Component>, Theme>>;
export type UIElementType = UIElementKind | UIComponent<never>;

export namespace JSX {
  export type Element = UIElement;
  export type LibraryManagedAttributes<Component, Props> = Component extends (
    ...args: never[]
  ) => UIElement
    ? { [Key in keyof Props]: Key extends "key" ? UIKey : Props[Key] }
    : Props;
  export interface ElementChildrenAttribute {
    readonly children: UIChild;
  }
  export interface IntrinsicAttributes {
    readonly key?: UIKey;
  }
  export interface IntrinsicElements {
    readonly "custom-surface": CustomSurfaceProps;
    readonly input: InputProps;
    readonly overlay: OverlayProps;
    readonly portal: PortalProps;
    readonly "scroll-area": ScrollAreaProps;
    readonly text: TextProps;
    readonly view: ViewProps;
  }
}
