import type { ReactElement } from "react";
import {
  Button,
  Icon,
  type ButtonProps,
  type ButtonRenderProps,
  type ButtonSize,
} from "@synthryn/sytui";
import { every, statesOf, type Specimen, type StateAxes, type StateProps } from "../shared/axes.ts";

type Variant = NonNullable<ButtonProps["variant"]>;

const WORDS: Readonly<Record<Variant, string>> = {
  primary: "Save",
  secondary: "Cancel",
  destructive: "Delete",
  quiet: "Skip",
};

const variants = every<Variant>()({
  primary: "Primary",
  secondary: "Secondary",
  destructive: "Destructive",
  quiet: "Quiet",
});
const sizes = every<ButtonSize>()({
  small: "Small",
  default: "Default",
  large: "Large",
  icon: "Icon",
});

const variantOf = (row: string): Variant =>
  row === "secondary" || row === "destructive" || row === "quiet" ? row : "primary";
const sizeOf = (size: string): ButtonSize =>
  size === "small" || size === "large" || size === "icon" ? size : "default";

const button = (at: Pick<Specimen, "row" | "size">, props: StateProps): ReactElement => {
  const variant = variantOf(at.row);
  const size = sizeOf(at.size);
  return (
    <Button
      variant={variant}
      size={size}
      {...props}
      {...(size === "icon" ? { "aria-label": WORDS[variant] } : {})}
    >
      {size === "icon" ? (
        <Icon name={variant === "destructive" ? "trash" : "plus"} />
      ) : (
        WORDS[variant]
      )}
    </Button>
  );
};

export const buttonAxes: StateAxes = {
  rowName: "Variant",
  rows: variants,
  sizes,
  states: statesOf<ButtonRenderProps>()({
    isHovered: "Hover",
    isPressed: "Pressed",
    isFocusVisible: "Focus",
    isFocused: { omit: "Focus by pointer looks like the default state." },
    isDisabled: "Disabled",
    isPending: "Pending",
  }),
  cell: 13,
  // Every turning spinner costs processor time while the page rests; the other variants spin the
  // same way, so only the first one does here. The playground spins each of them.
  render: (at) =>
    at.state.id === "isPending" && at.row !== "primary" ? null : button(at, at.state.props),
  stage: button,
  code: ({ row, size }, props) => {
    const flags = [
      row === "primary" ? "" : ` variant="${row}"`,
      size === "default" ? "" : ` size="${size}"`,
      props.isDisabled === true ? " isDisabled" : "",
      props.isPending === true ? " isPending" : "",
    ].join("");
    const word = WORDS[variantOf(row)];
    return size === "icon"
      ? `<Button${flags} aria-label="${word}"><Icon name="${row === "destructive" ? "trash" : "plus"}" /></Button>`
      : `<Button${flags}>${word}</Button>`;
  },
};
