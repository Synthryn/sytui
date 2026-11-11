import { createElement, useState, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useHover } from "../shared/hover.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";
import { useEvent } from "../shared/utils.ts";

export interface GroupRenderProps extends RenderValues {
  isHovered: boolean;
  isFocusWithin: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
}

export interface GroupProps extends RenderProps<GroupRenderProps> {
  id?: string;
  isDisabled?: boolean;
  isInvalid?: boolean;
  /** A group publishes to accessibility only with a name. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  slot?: string | null;
  ref?: Ref<DirectHandle>;
}

export const GroupContext = createSlotContext<GroupProps, DirectHandle>();

export const GROUP_CLASS_NAME = "flex";

/** Lays out related controls as one `group`; tracks hover and focus-within for its styling. */
export function Group(props: GroupProps): ReactElement {
  const [merged, ref] = useContextProps(props, props.ref, GroupContext);
  const { isDisabled = false, isInvalid = false } = merged;
  const { hoverProps, isHovered } = useHover({ isDisabled });
  const [within, setWithin] = useState(false);
  const onFocusWithin = useEvent(() => setWithin(true));
  const onBlurWithin = useEvent(() => setWithin(false));
  const values: GroupRenderProps = {
    isHovered,
    isFocusWithin: within && !isDisabled,
    isDisabled,
    isInvalid,
  };
  const resolved = useRenderProps({ ...merged, values, defaultClassName: GROUP_CLASS_NAME });
  return createElement(
    "view",
    toIntrinsicProps({
      ...merged,
      ...resolved,
      ...hoverProps,
      onFocusWithin,
      onBlurWithin,
      role: "group",
      ref,
    }),
  );
}
