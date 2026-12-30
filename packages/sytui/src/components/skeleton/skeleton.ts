import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { useRefProp } from "../shared/utils.ts";
import { useFewColors } from "../../react/root-context.ts";
import { forwardedAttributes, toIntrinsicProps, useRenderProps } from "../shared/props-render.ts";

export interface SkeletonProps {
  /** Adds the size and shape of the content it stands for. */
  className?: string;
  ref?: Ref<DirectHandle>;
}

/** A pulsing block in the place of content that is still loading; still under reduced motion. */
export function Skeleton(props: SkeletonProps): ReactElement {
  const refProp = useRefProp(props);
  const fewColors = useFewColors();
  const resolved = useRenderProps({
    className: props.className,
    values: {},
    // Lighter than `muted`, which a card hardly differs from; in 16 colours both are the page's.
    defaultClassName: `h-4 shrink-0 rounded-md ${fewColors ? "bg-border" : "bg-secondary"} animate-pulse`,
  });
  return createElement(
    "div",
    toIntrinsicProps({
      ...forwardedAttributes(props),
      ...resolved,
      ...refProp,
      "aria-hidden": true,
    }),
  );
}
