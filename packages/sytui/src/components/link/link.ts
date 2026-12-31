import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useDrawing, useOpenLinks } from "../../react/root-context.ts";
import { pressEndsDrag } from "../../runtime/press-drag.ts";
import { openAddress } from "../../terminal-services/open-address.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "../shared/events.ts";
import { useFocusable } from "../shared/focus.ts";
import { useHover } from "../shared/hover.ts";
import { usePress, type NoClickProps } from "../shared/press.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

export interface LinkRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  /** The link points at the current location: `aria-current` is set. */
  isCurrent: boolean;
}

export interface LinkProps extends RenderProps<LinkRenderProps>, NoClickProps {
  id?: string;
  /**
   * The address. A terminal that opens hyperlinks gets it with the text (`hyperlinks` run option);
   * without an `onPress` a press opens a web or mail address on this machine (not over SSH),
   * unless the `openLinks` run option is off.
   */
  href?: string;
  isDisabled?: boolean;
  autoFocus?: boolean;
  excludeFromTabOrder?: boolean;
  /** Marks the link as the current location (`"page"`, `"step"`, ...); `"false"` unmarks it. */
  "aria-current"?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  onPress?: (event: PressEvent) => void;
  onPressStart?: (event: PressEvent) => void;
  onPressEnd?: (event: PressEvent) => void;
  onPressChange?: (isPressed: boolean) => void;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  onFocusChange?: (isFocused: boolean) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
  slot?: string | null;
  ref?: Ref<DirectHandle> | undefined;
}

export const LinkContext = createSlotContext<LinkProps, DirectHandle>();

/** Default utilities (theme tokens only). */
const LINK_CLASS_NAME =
  "inline text-ring underline data-[current]:font-bold data-[current]:no-underline data-[disabled]:text-muted-foreground";
/** Text in cells is as wide as its cells, so a fill behind it fits the words. */
const CELL_STATES_CLASS_NAME =
  "data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-accent data-[pressed]:text-accent-foreground data-[focus-visible]:bg-ring data-[focus-visible]:text-ring-foreground";
/** Pixel text is narrower than its cells: a fill would stick out past the words, so only the words are marked. */
const PIXEL_STATES_CLASS_NAME =
  "data-[hovered]:text-foreground data-[pressed]:text-muted-foreground data-[focus-visible]:underline data-[focus-visible]:decoration-double data-[focus-visible]:font-bold data-[focus-visible]:text-foreground";

/** A pressable `link`: Enter or a click presses it, Space does not. */
export function Link(props: LinkProps): ReactElement {
  const [merged, ref] = useContextProps(props, LinkContext);
  const { isDisabled = false } = merged;
  const current = merged["aria-current"];
  const isCurrent = current !== undefined && current !== "false";
  const { hoverProps, isHovered } = useHover({ ...merged, isDisabled });
  // The host presses on Space as well as Enter; a link is Enter-only, so Space is stopped here.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === " " || event.key.toLowerCase() === "space") event.preventDefault();
    if (merged.onKeyDown === undefined) event.continuePropagation();
    else merged.onKeyDown(event);
  };
  const drawsText = useDrawing() === "pixels";
  const { href: address, onPress } = merged;
  const openLinks = useOpenLinks();
  const opensItself = openLinks && onPress === undefined && address !== undefined;
  const { pressProps, isPressed } = usePress({
    ...merged,
    isDisabled,
    ...(opensItself
      ? {
          onPress: () => {
            if (!pressEndsDrag()) openAddress(address);
          },
        }
      : {}),
  });
  const {
    focusableProps,
    ref: focusRef,
    isFocused,
    isFocusVisible,
  } = useFocusable({ ...merged, isDisabled, onKeyDown, ref });
  const values: LinkRenderProps = {
    isHovered,
    isPressed,
    isFocused,
    isFocusVisible,
    isDisabled,
    isCurrent,
  };
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName: `${LINK_CLASS_NAME} ${drawsText ? PIXEL_STATES_CLASS_NAME : CELL_STATES_CLASS_NAME}`,
  });
  // A disabled link keeps no address, so the terminal cannot open it either.
  const href = isDisabled ? undefined : merged.href;
  return createElement(
    href === undefined ? "div" : "a",
    toIntrinsicProps(
      {
        id: merged.id,
        href,
        "aria-current": current,
        "aria-label": merged["aria-label"],
        "aria-labelledby": merged["aria-labelledby"],
        "aria-describedby": merged["aria-describedby"],
        ...(isCurrent ? { "data-current": "true" } : {}),
        ...resolved,
        ...hoverProps,
        ...pressProps,
        ...focusableProps,
        role: "link",
        ref: focusRef,
      },
      ["href"],
    ),
  );
}
