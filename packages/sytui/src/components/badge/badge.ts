import { cn } from "../../jsx/class-names.ts";
import { createElement, type ReactElement, type ReactNode, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useRefProp } from "../shared/utils.ts";
import { forwardedAttributes, toIntrinsicProps, useRenderProps } from "../shared/props-render.ts";
import { variants, type VariantProps } from "../shared/variants.ts";
import { CENTRED } from "../shared/control.ts";
import { bracketed } from "../shared/brackets.ts";
import { useLostFills } from "../shared/lost-fills.ts";

const badge = variants({
  base: `${CENTRED} h-4 w-fit rounded-full px-2`,
  variants: {
    variant: {
      default: "bg-primary text-primary-foreground",
      secondary: "bg-secondary text-secondary-foreground",
      destructive: "bg-destructive text-destructive-foreground",
      // One row of cells has no room for a border, so there the muted text without a fill marks it.
      outline:
        "text-foreground cell:text-muted-foreground pixel:inset-ring-1 pixel:inset-ring-border",
    },
  },
  defaults: { variant: "default" },
});

export interface BadgeProps extends VariantProps<typeof badge> {
  id?: string;
  className?: string;
  children?: ReactNode;
  "aria-label"?: string;
  ref?: Ref<DirectHandle>;
}

/** A short status word. It is read, not pressed. */
export function Badge(props: BadgeProps): ReactElement {
  const { variant, className, children } = props;
  const refProp = useRefProp(props);
  // A secondary badge is its fill alone: where 16 colours lose it, brackets give the shape.
  const bare = useLostFills() && variant === "secondary";
  const resolved = useRenderProps({
    className,
    children: bare ? bracketed(children, true) : children,
    values: {},
    defaultClassName: bare ? cn(badge({ variant }), "relative rounded-none") : badge({ variant }),
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...forwardedAttributes(props),
      id: props.id,
      "aria-label": props["aria-label"],
      ...resolved,
      ...refProp,
    }),
  );
}
