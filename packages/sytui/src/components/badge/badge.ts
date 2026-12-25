import { createElement, type ReactElement, type ReactNode } from "react";
import { toIntrinsicProps, useRenderProps } from "../shared/props-render.ts";
import { variants, type VariantProps } from "../shared/variants.ts";
import { useDrawing } from "../../react/root-context.ts";
import { CENTRED, fillLabel } from "../shared/control.ts";

const badge = variants({
  base: `${CENTRED} h-4 w-fit rounded-full px-2`,
  variants: {
    variant: {
      default: "bg-primary text-primary-foreground",
      secondary: "bg-secondary text-secondary-foreground",
      destructive: "bg-destructive text-destructive-foreground",
      outline: "bg-muted text-foreground",
    },
  },
  defaults: { variant: "default" },
});

export interface BadgeProps extends VariantProps<typeof badge> {
  className?: string;
  children?: ReactNode;
}

/** A short status word. It is read, not pressed. */
export function Badge({ variant, className, children }: BadgeProps): ReactElement {
  const drawing = useDrawing();
  const resolved = useRenderProps({
    className,
    children,
    values: {},
    defaultClassName: badge({ variant }),
  });
  return createElement(
    "div",
    toIntrinsicProps({ ...resolved, children: fillLabel(resolved.children as ReactNode, drawing) }),
  );
}
