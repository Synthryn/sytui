import { cn } from "../../jsx/class-names.ts";
import { createElement, Fragment, type ReactElement, type ReactNode, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { Button } from "../button/button.ts";
import { Icon } from "../icon/icon.ts";
import { bracketed } from "../shared/brackets.ts";
import { LOST_HOVER, useLostFills } from "../shared/lost-fills.ts";
import { CENTRED, focusRing, useControl } from "../shared/control.ts";
import type { PressEvent } from "../shared/events.ts";
import { useLocale } from "../shared/i18n.ts";
import {
  forwardedAttributes,
  toIntrinsicProps,
  useRenderProps,
  type ClassNameProp,
  type RenderValues,
} from "../shared/props-render.ts";
import { defineStrings } from "../shared/strings.ts";
import { useRefProp } from "../shared/utils.ts";
import type { NoClickProps } from "../shared/press.ts";

const chipString = defineStrings("chip", {
  en: { remove: "Remove" },
  de: { remove: "Entfernen" },
  ja: { remove: "削除" },
  he: { remove: "הסר" },
});

export interface ChipRenderProps extends RenderValues {
  isDisabled: boolean;
}

export interface ChipProps extends NoClickProps {
  id?: string;
  "aria-label"?: string;
  ref?: Ref<DirectHandle>;
  className?: ClassNameProp<ChipRenderProps>;
  /** The label. */
  children?: ReactNode;
  isDisabled?: boolean;
  /** Makes the label pressable. */
  onPress?: (event: PressEvent) => void;
  /** Adds a remove button after the label. */
  onRemove?: () => void;
}

const CHIP = `${CENTRED} h-4 w-fit rounded-full bg-secondary text-secondary-foreground data-[disabled]:bg-muted data-[disabled]:text-muted-foreground`;
/** A pressable piece of a chip: the label, or the remove button. */
const PRESSABLE = `${CENTRED} h-4 rounded-full data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-accent data-[pressed]:text-accent-foreground`;

/** A compact labelled mark, one row high: a filter, an attachment, a picked value. */
export function Chip(props: ChipProps): ReactElement {
  const { className, children, isDisabled = false, onPress, onRemove } = props;
  const refProp = useRefProp(props);
  const ring = focusRing(useControl("small"));
  const { locale } = useLocale();
  // A chip is its fill alone: where 16 colours lose it, brackets give the shape.
  const lost = useLostFills();
  const pressable = lost ? `${PRESSABLE} ${LOST_HOVER}` : PRESSABLE;
  const resolved = useRenderProps<ChipRenderProps>({
    className,
    children,
    values: { isDisabled },
    defaultClassName: lost ? cn(CHIP, "relative rounded-none") : CHIP,
  });
  const label =
    onPress === undefined
      ? createElement(
          "span",
          { className: "grow px-2 text-center whitespace-nowrap" },
          resolved.children,
        )
      : createElement(Button, {
          slot: null,
          isDisabled,
          onPress,
          look: `${pressable} grow px-2 ${ring}`,
          children: createElement("span", { className: "whitespace-nowrap" }, resolved.children),
        });
  const remove = chipString(locale, "remove");
  const removal =
    onRemove === undefined
      ? null
      : createElement(
          Button,
          {
            slot: null,
            isDisabled,
            onPress: onRemove,
            "aria-label": typeof children === "string" ? `${remove} ${children}` : remove,
            look: `${pressable} pe-2 ${ring}`,
          },
          createElement(Icon, { name: "close" }),
        );
  const parts = createElement(Fragment, null, label, removal);
  return createElement(
    "div",
    toIntrinsicProps({
      ...forwardedAttributes(props),
      id: props.id,
      "aria-label": props["aria-label"],
      ...resolved,
      ...refProp,
      children: undefined,
      "data-slot": "chip",
    }),
    lost ? bracketed(parts, true) : parts,
  );
}
