import { createElement, type ReactElement } from "react";
import { cn } from "../../jsx/class-names.ts";
import { part } from "../card/card.ts";
import { Icon, type IconProps } from "../icon/icon.ts";

/** What stands where there is nothing to list: an icon, a title, a description and what to do next, centred. */
export const EmptyState = part(
  "empty-state",
  "div",
  "flex flex-col items-center justify-center px-4 py-4 text-center text-foreground",
);
export const EmptyStateTitle = part("empty-state-title", "span", "font-bold");
/** Inline text like the title, so that pixel text is centred between cells as well as on them. */
export const EmptyStateDescription = part(
  "empty-state-description",
  "span",
  "max-w-[52ch] text-muted-foreground",
);
/** The buttons or links, one free row below the text. */
export const EmptyStateAction = part(
  "empty-state-action",
  "div",
  "flex flex-row items-center justify-center gap-[2ch] pt-4",
);

/** `Icon` in the muted colour. */
export function EmptyStateIcon(props: IconProps): ReactElement {
  const { className } = props;
  return createElement(Icon, {
    ...props,
    className: typeof className === "function" ? className : cn("text-muted-foreground", className),
  });
}
