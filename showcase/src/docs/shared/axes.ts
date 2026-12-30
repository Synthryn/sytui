import { createElement, Fragment, type ReactElement } from "react";

/** What a state adds to a control. The `data-*` marks are the ones the library sets itself. */
export interface StateProps {
  readonly "data-hovered"?: "true";
  readonly "data-pressed"?: "true";
  readonly "data-focus-visible"?: "true";
  readonly "data-dragging"?: "true";
  readonly isDisabled?: true;
  readonly isPending?: true;
  readonly isInvalid?: true;
  readonly isReadOnly?: true;
  readonly isSelected?: true;
  readonly isRequired?: true;
  readonly isNonModal?: true;
  readonly isKeyboardDismissDisabled?: true;
  readonly orientation?: "vertical";
  readonly side?: "right";
  readonly withHandle?: true;
  readonly "aria-current"?: "page";
  readonly isDateUnavailable?: (date: { day: number }) => boolean;
}

/** Holds the layer of an overlay or a picker open or shut; empty, the component decides. */
export interface OpenProps {
  readonly isOpen?: boolean;
  readonly onOpenChange?: (isOpen: boolean) => void;
}

export interface AxisValue {
  readonly id: string;
  readonly label: string;
  /** A way to draw on cells: with pixels it is the same picture as the default, and is left out. */
  readonly cellsOnly?: true;
}

export interface StateValue extends AxisValue {
  /** `held`: a state only the pointer or the keyboard can cause, held still here. `prop`: one the author sets. */
  readonly kind: "rest" | "held" | "prop";
  readonly props: StateProps;
  /** Changes what the component does, not how it looks: a switch in the playground, no column. */
  readonly playOnly?: true;
}

export interface Specimen {
  readonly row: string;
  readonly size: string;
  readonly state: StateValue;
}

/**
 * Every look a component has: rows (its variants, or the members of a family) times sizes times
 * states. The page draws the whole product, so nothing can be left out by forgetting an example.
 */
export interface StateAxes {
  /** What a row is, for the label of its switch: "Variant", "Field". */
  readonly rowName: string;
  readonly rows: readonly AxisValue[];
  readonly sizes: readonly AxisValue[];
  /** What `sizes` are, where they are not sizes: the chart's modes. */
  readonly sizeName?: string;
  readonly states: readonly StateValue[];
  /** Documented values with no place in the grid, each with its reason. */
  readonly omitted?: Readonly<Record<string, Omitted>>;
  /** The component opens a layer, which the playground can hold open. */
  readonly opens?: true;
  /** Every cell of a grid would show the same closed trigger, so the page has the playground alone. */
  readonly gridless?: true;
  /** What runs across the grid. Default `"states"`; `"rows"` suits a few wide members with many states. */
  readonly across?: "states" | "rows";
  /** The narrowest column that shows a specimen whole. */
  readonly cell: number;
  /** Rows every specimen gets, for one that opens a layer beside itself. */
  readonly tall?: number;
  /** One specimen; `null` where the component has no such state, which the grid shows as a dash. */
  readonly render: (at: Specimen) => ReactElement | null;
  /** The specimen on the playground's stage, live and with room; `render` without it. */
  readonly stage?: (at: Specimen, props: StateProps, open: OpenProps) => ReactElement;
  /** The code of the playground's specimen. */
  readonly code: (at: Pick<Specimen, "row" | "size">, props: StateProps) => string;
}

/** Why a value or a state has no place in the grid; the reason is read in review, not on the page. */
export interface Omitted {
  readonly omit: string;
}

/**
 * The members of a string union in the order written. A union that grows stops compiling here, so
 * a size added to the library cannot be missing from its page.
 */
export const every =
  <Union extends string>() =>
  (labels: Readonly<Record<Union, string | Omitted>>): readonly AxisValue[] =>
    Object.entries<string | Omitted>(labels).flatMap(([id, label]) =>
      typeof label === "string" ? [{ id, label }] : [],
    );

/** The flags a component always hands its `className` function: `isHovered`, `isPending` ... */
type Flag<Values> = {
  [Name in keyof Values]-?: undefined extends Values[Name] ? never : Extract<Name, `is${string}`>;
}[keyof Values];

const HELD = {
  isHovered: { "data-hovered": "true" },
  isPressed: { "data-pressed": "true" },
  isFocusVisible: { "data-focus-visible": "true" },
} as const;

export const REST: StateValue = { id: "default", label: "Default", kind: "rest", props: {} };

/** A state the author sets with a prop of the same name. */
export const propState = (
  id: "isDisabled" | "isInvalid" | "isReadOnly" | "isRequired",
  label: string,
): StateValue => ({ id, label, kind: "prop", props: { [id]: true } });
export const DISABLED = propState("isDisabled", "Disabled");

/**
 * The states of a component from its own render props: a label for each flag, or the reason it has
 * none. A new flag stops compiling here.
 */
export const statesOf =
  <Values>() =>
  (labels: Readonly<Record<Flag<Values>, string | Omitted>>): readonly StateValue[] => [
    REST,
    ...Object.entries<string | Omitted>(labels).flatMap(([flag, label]): StateValue[] => {
      if (typeof label !== "string") return [];
      const held = Object.entries(HELD).find(([name]) => name === flag)?.[1];
      return [
        held === undefined
          ? { id: flag, label, kind: "prop", props: { [flag]: true } }
          : { id: flag, label, kind: "held", props: held },
      ];
    }),
  ];

/** Rest, then what the pointer and the keyboard do to a row, a tab or a thumb, held still. */
export const POINTED = statesOf<{
  isHovered: boolean;
  isPressed: boolean;
  isFocusVisible: boolean;
}>()({ isHovered: "Hover", isPressed: "Pressed", isFocusVisible: "Focus" });

/** The `data-*` marks of a held state, for the one part of a component that takes them. */
export const marksOf = (props: StateProps): StateProps =>
  Object.fromEntries(Object.entries(props).filter(([name]) => name.startsWith("data-")));

/** The attributes that switch on a state, as they are written in code: ` isDisabled`. */
export const flagsOf = (props: StateProps): string =>
  Object.entries(props)
    .filter(([name]) => !name.startsWith("data-"))
    .map(([name, value]) =>
      typeof value === "string"
        ? ` ${name}="${value}"`
        : typeof value === "function"
          ? ` ${name}={weekend}`
          : ` ${name}`,
    )
    .join("");

interface Plain {
  readonly rowName?: string;
  /** Default: one row, not named in the grid. */
  readonly rows?: readonly AxisValue[];
  /** Default: one size. */
  readonly sizes?: readonly AxisValue[];
  readonly sizeName?: string;
  /** Default: the resting state only. */
  readonly states?: readonly StateValue[];
  readonly omitted?: Readonly<Record<string, Omitted>>;
  readonly opens?: true;
  readonly gridless?: true;
  readonly across?: "states" | "rows";
  readonly cell: number;
  readonly tall?: number;
  /** One specimen; on the playground's stage `open` holds its layer. */
  readonly draw: (
    row: string,
    size: string,
    props: StateProps,
    open: OpenProps,
  ) => ReactElement | null;
  readonly code: (row: string, size: string, props: StateProps) => string;
}

/** Axes from one drawing function, for a component whose states are all props or `data-*` marks. */
export const axesOf = (plain: Plain): StateAxes => ({
  rowName: plain.rowName ?? "Variant",
  rows: plain.rows ?? [{ id: "default", label: "Component" }],
  sizes: plain.sizes ?? [{ id: "default", label: "Default" }],
  states: plain.states ?? [REST],
  cell: plain.cell,
  ...(plain.sizeName === undefined ? {} : { sizeName: plain.sizeName }),
  ...(plain.gridless === undefined ? {} : { gridless: plain.gridless }),
  ...(plain.omitted === undefined ? {} : { omitted: plain.omitted }),
  ...(plain.opens === undefined ? {} : { opens: plain.opens }),
  ...(plain.across === undefined ? {} : { across: plain.across }),
  ...(plain.tall === undefined ? {} : { tall: plain.tall }),
  render: (at) => plain.draw(at.row, at.size, at.state.props, {}),
  stage: (at, props, open) => plain.draw(at.row, at.size, props, open) ?? createElement(Fragment),
  code: (at, props) => plain.code(at.row, at.size, props),
});

/** A modal layer covers the whole screen, so only one can be open: the playground holds it. */
export const PRESS_TO_OPEN: Readonly<Record<string, Omitted>> = {
  isOpen: { omit: "Press the trigger, or switch on Open in the example." },
};
