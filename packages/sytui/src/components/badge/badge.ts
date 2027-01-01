import { cn } from "../../jsx/class-names.ts";
import { Children, createElement, type ReactElement, type ReactNode, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useRefProp } from "../shared/utils.ts";
import { forwardedAttributes, toIntrinsicProps, useRenderProps } from "../shared/props-render.ts";
import { variants, type VariantProps } from "../shared/variants.ts";
import { CENTRED } from "../shared/control.ts";
import { bracketed } from "../shared/brackets.ts";
import { useLostFills } from "../shared/lost-fills.ts";

const badge = variants({
  // One row, but text an element in the badge breaks into lines makes it taller instead of hiding it.
  base: `${CENTRED} min-h-4 w-fit rounded-full px-2`,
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

const LINE_BREAKS = /[\n\v\f\r\u0085\u2028\u2029][\s\u0085]*/gu;

/** The badge's own text on one line: a blank for each line break, as a browser draws it. */
function onOneLine(children: ReactNode): ReactNode {
  return Children.map(children, (child) =>
    typeof child === "string" ? child.replace(LINE_BREAKS, " ") : child,
  );
}

/** A short status word. It is read, not pressed. */
export function Badge(props: BadgeProps): ReactElement {
  const { variant, className } = props;
  const children = onOneLine(props.children);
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
