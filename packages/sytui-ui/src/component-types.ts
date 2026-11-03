import type {
  InputProps as NativeInputProps,
  TextProps as NativeTextProps,
  UIChild,
  UICommonProps,
  UIElement,
  UIKey,
  UISemantics,
  UIStyle,
} from "@sytui/jsx";
import type {
  ComboboxController,
  ContextMenuController,
  DialogController,
  ListController,
  SelectionController,
  TableController,
  TabsController,
  TextInputController,
} from "@sytui/controllers";
import type { UIThemeGlyphProps } from "./theme.ts";

// The excess-key guard sits beside, not inside, NoInfer<Shape>: nesting it made a
// union-typed conditional spread (`{ style } | { style?: never }`) infer the first
// member only and reject the other as missing an optional prop.
type ExactCatalogueProps<Shape extends object, Input extends object> = Input &
  NoInfer<Shape> & {
    readonly [Key in Exclude<keyof Input, keyof Shape>]: never;
  };

/**
 * Exact callable contract shared by public catalogue components.
 *
 * The generic input preserves literal inference for callers while the
 * independent guard closes excess keys on both literals and variables.
 * Implementing components can still accept their normalized `Props` shape
 * when assigned to this contract; runtime extension records therefore remain
 * an internal normalization seam rather than leaking into the public declarations.
 */
export type CatalogueComponent<Props extends object> = <Input extends object>(
  props: ExactCatalogueProps<Props, Input>,
) => UIElement;

/** Caller-owned styling for one named component part. */
export interface UIPartStyle {
  readonly className?: UICommonProps["className"];
  readonly style?: UICommonProps["style"];
}

/** Type a component's named part overrides without adding JSX transport. */
export type UIPartStyles<Part extends string> = Readonly<Partial<Record<Part, UIPartStyle>>>;

export type ButtonPartStyles = UIPartStyles<"root" | "content">;
export type InputPartStyles = UIPartStyles<"root" | "input">;
export type LayoutPartStyles = UIPartStyles<"root" | "content">;
interface ComposerActionPartStyle {
  readonly className?: UICommonProps["className"];
  readonly style?: Pick<UIStyle, "paint" | "glyphProfile">;
}
export interface ComposerPartStyles extends UIPartStyles<
  "root" | "editor" | "actions" | "status" | "tools" | "tool" | "attachments"
> {
  readonly submit?: ComposerActionPartStyle;
  readonly cancel?: ComposerActionPartStyle;
}
export type TabsPartStyles = UIPartStyles<"root" | "tablist" | "tab" | "tabpanel">;
export type ListPartStyles = UIPartStyles<"root" | "item">;
export type MenuPartStyles = UIPartStyles<
  "root" | "content" | "item" | "submenu" | "indicator" | "shortcut"
>;
export type DialogPartStyles = UIPartStyles<"root" | "content" | "backdrop">;
export type PopoverPartStyles = DialogPartStyles;
export type StatusBarPartStyles = UIPartStyles<
  "root" | "left" | "center" | "right" | "item" | "value" | "separator" | "overflow"
>;
export type StatusStatePartStyles = UIPartStyles<"root" | "message" | "description">;
export type TreePartStyles = UIPartStyles<
  "root" | "node" | "disclosure" | "indent" | "icon" | "label" | "empty"
>;

export interface StackProps extends UICommonProps {
  /** Accessible name for the stack boundary when it is exposed as a region. */
  readonly label?: string;
  /** Main axis of the children. Defaults to "column". */
  readonly direction?: "column" | "row";
  readonly gap?: number;
  readonly partStyles?: LayoutPartStyles;
}

export interface CenteredStageProps extends UICommonProps {
  /** Accessible name for the centered stage boundary. */
  readonly label?: string;
  /** Maximum content width in terminal cells; narrow viewports use their full width. */
  readonly maxWidth?: number;
}

export interface SidebarProps extends UICommonProps {
  readonly label?: string;
  readonly width?: number;
  /** Keep the rail compact until the caller's focus model expands it. */
  readonly expanded?: boolean;
  /** Width used while `expanded` is false. Defaults to three cells. */
  readonly collapsedWidth?: number;
}

export interface NavbarProps extends UICommonProps {
  readonly label?: string;
  /** Terminal width used to switch the horizontal bar to a vertical command strip. */
  readonly columns?: number;
}

export interface PanelProps extends UICommonProps {
  readonly label?: string;
}

/** Corner radius steps of the theme's radius scale. */
export type CardRadius = "none" | "sm" | "md" | "lg" | "xl" | "2xl" | "full";

/** Shadow steps of the theme's elevation scale. */
export type CardElevation = "none" | "sm" | "md" | "lg" | "xl";

export interface CardProps extends UICommonProps {
  /** Accessible name for the card region. */
  readonly label?: string;
  /** Corner rounding on graphics terminals; cells keep square borders. Defaults to "lg". */
  readonly radius?: CardRadius;
  /** Drop shadow on graphics terminals; cells draw none. Defaults to "md". */
  readonly elevation?: CardElevation;
}

export interface FocusableProps extends UICommonProps {
  readonly label?: string;
  readonly role?: UISemantics["role"];
  readonly disabled?: boolean;
}

/** Visual emphasis of a button. */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps extends FocusableProps {
  readonly commandId?: string;
  /** Visual emphasis: the main action, an ordinary one, a quiet one or a destructive one. Defaults to "secondary". */
  readonly variant?: ButtonVariant;
  readonly partStyles?: ButtonPartStyles;
}

export type TextWeight =
  | 100
  | 200
  | 300
  | 400
  | 500
  | 600
  | 700
  | 800
  | 900
  | "thin"
  | "extralight"
  | "light"
  | "normal"
  | "medium"
  | "semibold"
  | "bold"
  | "extrabold"
  | "black";

export type TextSize =
  | "xs"
  | "sm"
  | "base"
  | "lg"
  | "xl"
  | "2xl"
  | "3xl"
  | "4xl"
  | "5xl"
  | "6xl"
  | "7xl"
  | "8xl"
  | "9xl";

export type TextProps = NativeTextProps &
  UIThemeGlyphProps & {
    /** Accessible name for a text surface when it participates in a composite. */
    readonly label?: string;
    readonly tone?: "default" | "muted" | "accent" | "danger" | "success";
    /**
     * Font weight, 100-900 or a name. Graphical text renders the exact weight;
     * cells render semibold and heavier as bold. Inherits when unset.
     */
    readonly weight?: TextWeight;
    /** Font family: the bundled sans or mono face. Cells ignore it. */
    readonly family?: "sans" | "mono";
    /**
     * Display size on a scale of whole cell multiples (2xl is 2 cells ... 9xl is 9).
     * Cells render at 1x inside the reserved box.
     */
    readonly size?: TextSize;
    /** Render italic where the terminal supports it. Defaults to false. */
    readonly italic?: boolean;
  };

export interface InputProps extends NativeInputProps {
  readonly label?: string;
  readonly disabled?: boolean;
  /** Mark the control read-only while keeping it focusable. */
  readonly readOnly?: boolean;
  /** Bounded validation feedback projected into semantics and paint. */
  readonly error?: string;
  /** Mark the control invalid without requiring an error message. */
  readonly invalid?: boolean;
  /** Optional headless input state; the controller never enters scene props. */
  readonly controller?: TextInputController;
  readonly partStyles?: InputPartStyles;
}

export interface TabItem {
  readonly id: UIKey;
  readonly label: string;
  /** Optional visual label; the semantic label remains the accessible name. */
  readonly displayLabel?: string;
  readonly panel?: UIChild;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface TabsProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly TabItem[];
  readonly activeId?: UIKey;
  /** Terminal width used to keep the active tab in a horizontally clipped strip. */
  readonly columns?: number;
  readonly emptyLabel?: string;
  /** Optional headless selection state used when item identity matches. */
  readonly controller?: TabsController;
  readonly partStyles?: TabsPartStyles;
}

export interface SegmentedControlItem {
  readonly id: UIKey;
  readonly label: string;
  /** Optional compact visual label; the semantic label remains accessible. */
  readonly displayLabel?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface SegmentedControlProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly SegmentedControlItem[];
  readonly activeId?: UIKey;
  readonly emptyLabel?: string;
  readonly orientation?: "horizontal" | "vertical";
}

export interface ListItem {
  readonly id: UIKey;
  readonly label: string;
  readonly description?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export interface ListProps extends UICommonProps {
  readonly label?: string;
  readonly items: readonly ListItem[];
  readonly selectedId?: UIKey;
  readonly emptyLabel?: string;
  /** Maximum number of rows materialized around the active item. */
  readonly maxVisibleItems?: number;
  /** Adds arrow/Home/End routes to each enabled item. */
  readonly navigation?: boolean;
  /** Keeps every enabled item in the focus order for action-only lists. */
  readonly focusAllItems?: boolean;
  /** Command used by the list viewport's pointer-wheel route. */
  readonly scrollCommandId?: string;
  /** Optional headless selection state used when item identity matches. */
  readonly controller?: ListController;
  readonly partStyles?: ListPartStyles;
}

/** A menu item uses stable identity so action dispatch can avoid index plumbing. */
export interface MenuItem {
  readonly id: UIKey;
  readonly label?: string;
  readonly description?: string;
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
  readonly submenuCommandId?: string;
  readonly submenuCloseCommandId?: string;
  /** A caller-owned content replacement that remains cell-safe. */
  readonly content?: UIChild;
  /** A nested menu opened from this item. */
  readonly submenu?: readonly MenuItem[];
  /** Alias accepted for callers that model menus as child trees. */
  readonly children?: readonly MenuItem[];
  /** Optional menu item classification; omitted values are regular items. */
  readonly kind?: "item" | "separator" | "group" | "checkbox" | "radio";
  readonly type?: "item" | "separator" | "group" | "checkbox" | "radio";
  readonly separator?: boolean;
  /** Render a checked marker and expose checked semantic state. */
  readonly checked?: boolean;
  /** Render a radio marker; checked controls its selected state. */
  readonly radio?: boolean;
  readonly checkbox?: boolean;
  readonly radioGroup?: string;
  readonly group?: string;
  /** Keyboard shortcut shown in the trailing shortcut part. */
  readonly shortcut?: string;
  /** Controlled visibility for a nested submenu. */
  readonly submenuOpen?: boolean;
  readonly open?: boolean;
  readonly expanded?: boolean;
  readonly submenuDelay?: number;
  readonly submenuCloseDelay?: number;
  /** Labelled group children (for kind/type = group). */
  readonly items?: readonly MenuItem[];
}

export interface MenuProps extends UICommonProps {
  readonly label?: string;
  /** Terminal width used to keep the menu surface and actions reachable. */
  readonly columns?: number;
  readonly items: readonly MenuItem[];
  readonly selectedId?: UIKey;
  readonly emptyLabel?: string;
  /** Keeps the menu mounted while its items are being resolved. */
  readonly loading?: boolean;
  /** Adds arrow/Home/End routes to the active menu item. */
  readonly navigation?: boolean;
  /** Maximum number of actionable rows materialized around the active item. */
  readonly maxVisibleItems?: number;
  /** Optional headless menu selection state. */
  readonly controller?: SelectionController;
  readonly selectCommandId?: string;
  readonly closeCommandId?: string;
  /** Adds Escape and secondary-click dismissal to the active item. */
  readonly dismissible?: boolean;
  readonly submenuCommandId?: string;
  readonly submenuCloseCommandId?: string;
  /** Advertise printable-key routes on the active item. */
  readonly typeahead?: boolean;
  /** Bounded, deterministic delay metadata for pointer submenu opens. */
  readonly submenuDelay?: number;
  readonly submenuCloseDelay?: number;
  readonly partStyles?: MenuPartStyles;
  /** Semantic surface role; listboxes expose options instead of menuitems. */
  readonly role?: "menu" | "listbox";
}

/** A query-driven single-choice menu surface. Items may be pre-filtered by the caller. */
export type ComboboxPartStyles = UIPartStyles<
  | "root"
  | "query"
  | "input"
  | "content"
  | "item"
  | "empty"
  | "loading"
  | "error"
  | "popover"
  | "panel"
  | "backdrop"
>;

export interface ComboboxProps extends UICommonProps {
  /** Terminal width used to bound the option surface at narrow sizes. */
  readonly columns?: number;
  readonly label?: string;
  readonly items: readonly MenuItem[];
  readonly selectedId?: UIKey;
  readonly query?: string;
  readonly open?: boolean;
  readonly placeholder?: string;
  readonly emptyLabel?: string;
  /** Keeps the option surface mounted while its matches are resolving. */
  readonly loading?: boolean;
  /** Validation or loading failure text shown below the control. */
  readonly error?: string;
  readonly disabled?: boolean;
  readonly controller?: ComboboxController;
  readonly queryController?: TextInputController;
  readonly maxVisibleItems?: number;
  readonly freeForm?: boolean;
  readonly allowFreeForm?: boolean;
  readonly autocomplete?: boolean | "none" | "list" | "inline" | "both";
  readonly autoComplete?: boolean | "none" | "list" | "inline" | "both";
  readonly openCommandId?: string;
  readonly closeCommandId?: string;
  readonly selectCommandId?: string;
  readonly partStyles?: ComboboxPartStyles;
}

/** A controlled context-triggered menu with a semantic menu popover. */
export interface ContextMenuProps extends UICommonProps {
  /** Terminal width used to keep the trigger and menu surface reachable. */
  readonly columns?: number;
  readonly label?: string;
  readonly items: readonly MenuItem[];
  readonly selectedId?: UIKey;
  readonly open?: boolean;
  readonly emptyLabel?: string;
  /** Keeps the context surface mounted while its actions are being resolved. */
  readonly loading?: boolean;
  readonly anchorId?: UIKey;
  readonly controller?: ContextMenuController;
  readonly openCommandId?: string;
  readonly closeCommandId?: string;
  readonly selectCommandId?: string;
}

/** Primitive values or already-authored UI content accepted by a table cell. */
export interface TableRichCell {
  readonly content?: UIChild;
  readonly text?: string;
  readonly value?: string | number | bigint | boolean | null;
  readonly sortValue?: string | number | bigint | boolean | null;
  readonly label?: string;
  readonly className?: UICommonProps["className"];
  readonly style?: UICommonProps["style"];
  readonly tone?: "default" | "muted" | "accent" | "danger" | "success";
}

export type TableCell = UIChild | TableRichCell;

export type TableColumnAlign = "left" | "center" | "right";
export type TableColumnSticky = boolean | "left" | "right";
export type TableColumnWidth = number | "auto" | "content" | "flex";

export interface TableColumn {
  readonly id: string;
  readonly label: string;
  /** Fixed cell width, content-derived width, or an explicit flex track. */
  readonly width?: TableColumnWidth;
  /** Relative weight for a flexible column; defaults to one. */
  readonly flex?: number;
  /** Minimum and maximum fixed width applied after content measurement. */
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly align?: TableColumnAlign;
  /** Keep this column outside horizontal scrolling. `true` means left. */
  readonly sticky?: TableColumnSticky;
  /** Add one-cell keyboard/pointer resize affordance to this header. */
  readonly resizable?: boolean;
  readonly resizeStep?: number;
  readonly resizeCommandId?: string;
}

export interface TableRow {
  readonly id: UIKey;
  readonly cells: readonly TableCell[];
  readonly disabled?: boolean;
  readonly selected?: boolean;
  readonly commandId?: string;
}

export type TablePartStyles = UIPartStyles<
  "root" | "header" | "body" | "row" | "cell" | "separator" | "empty" | "loading"
>;

export interface TableProps extends UICommonProps {
  readonly label?: string;
  readonly columns: readonly TableColumn[];
  readonly rows: readonly TableRow[];
  /** Terminal width used to choose the structural table variant. */
  readonly viewportColumns?: number;
  /** Local height constraint used when the table is nested in a clipped surface. */
  readonly viewportRows?: number;
  /** Horizontal content offset for fixed-width wide tables. */
  readonly offsetColumn?: number;
  /** Caller-owned vertical content offset; selection may provide a fallback. */
  readonly offsetRow?: number;
  /** Keep the header outside the vertically scrolling body. */
  readonly stickyHeader?: boolean;
  /** Number of leading columns pinned to the left edge. */
  readonly stickyColumns?: number;
  /** Alias for callers familiar with Textual's fixed-column terminology. */
  readonly fixedColumns?: number;
  /** Default resize command and step for resizable columns. */
  readonly resizeCommandId?: string;
  readonly resizeStep?: number;
  readonly selectedId?: UIKey;
  /** Maximum number of body rows materialized around the active row. */
  readonly maxVisibleItems?: number;
  readonly rowCommandId?: string;
  readonly emptyLabel?: string;
  readonly loading?: boolean;
  readonly loadingLabel?: string;
  readonly partStyles?: TablePartStyles;
  /** Adds arrow/Home/End routes to each enabled row. */
  readonly navigation?: boolean;
  /** Optional headless selection state used when row identity matches. */
  readonly controller?: TableController;
}

export type PopoverRole = "dialog" | "listbox" | "menu" | "region";

export interface PopoverProps extends UICommonProps {
  readonly label?: string;
  /** Terminal width used to bound a narrow anchored surface. */
  readonly columns?: number;
  readonly description?: string;
  readonly open?: boolean;
  /** Opt into a transparent surface; modal popovers are opaque by default. */
  readonly transparent?: boolean;
  readonly dismissible?: boolean;
  readonly role?: PopoverRole;
  /** Visual layer used by the overlay; popovers may opt into modal trapping. */
  readonly layer?: "popover" | "modal";
  readonly anchorId?: UIKey;
  /** Path-scoped descendant key used when the owner has no explicit ID. */
  readonly anchorKey?: UIKey;
  /** Node restored by a host after a modal popover closes. */
  readonly invokerId?: UIKey;
  /** Solved cell position relative to the nearest retained owner. */
  readonly placementColumn?: number;
  readonly placementRow?: number;
  readonly closeCommandId?: string;
  /** Optional dialog lifecycle state; closed controllers render no content. */
  readonly controller?: DialogController;
  readonly partStyles?: PopoverPartStyles;
}

export interface EditorProps extends UICommonProps {
  readonly label?: string;
  readonly value?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly height?: number;
  /** Terminal width used to keep the editor's narrow layout linear and reachable. */
  readonly columns?: number;
  readonly saveCommandId?: string;
  readonly cancelCommandId?: string;
  /** Keeps the editor disabled while an application-owned edit is pending. */
  readonly loading?: boolean;
  /** Optional lifecycle state projected into the accessible editor description. */
  readonly status?: "idle" | "loading" | "error" | "success" | "cancelled";
  readonly statusMessage?: string;
  /** Bounded validation or external-editor failure text. */
  readonly error?: string;
  /** Optional headless input state; the controller never enters scene props. */
  readonly controller?: TextInputController;
  /** UTF-16 caret offset used to project the focused terminal cursor. */
  readonly cursor?: number;
  /** Optional browser-style selection range in UTF-16 offsets. */
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly selection?: Readonly<{ readonly start?: number; readonly end?: number }>;
}
