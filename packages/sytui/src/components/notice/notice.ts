import { createElement, type ReactElement, type ReactNode } from "react";
import { cn } from "../../jsx/class-names.ts";
import { usePixelLayout } from "../../react/root-context.ts";
import { part } from "../card/card.ts";
import { Icon, type IconName } from "../icon/icon.ts";
import { toIntrinsicProps, useRenderProps } from "../shared/props-render.ts";
import { variants, type VariantProps } from "../shared/variants.ts";

const notice = variants({
  base: "flex flex-row items-start gap-2 rounded-lg border bg-card px-2 text-foreground",
  variants: {
    tone: {
      neutral: "border-border",
      info: "border-primary",
      success: "border-success",
      warning: "border-warning",
      destructive: "border-destructive",
    },
  },
  defaults: { tone: "neutral" },
});

type Tone = NonNullable<VariantProps<typeof notice>["tone"]>;

const MARKS: Readonly<Record<Tone, { icon: IconName | null; color: string }>> = {
  neutral: { icon: null, color: "text-muted-foreground" },
  info: { icon: "info", color: "text-primary" },
  success: { icon: "check", color: "text-success" },
  warning: { icon: "warning", color: "text-warning" },
  destructive: { icon: "error", color: "text-destructive" },
};

export interface NoticeProps extends VariantProps<typeof notice> {
  className?: string | ((values: { defaultClassName: string | undefined }) => string);
  /** `NoticeTitle`, `NoticeDescription` or any other content. */
  children?: ReactNode;
  /** The mark before the content; `null` draws none. Unset, the tone chooses it. */
  icon?: IconName | null;
}

/** A message that stays in the page. `warning` and `destructive` are announced as alerts, the rest as status. */
export function Notice({ tone = "neutral", icon, className, children }: NoticeProps): ReactElement {
  // With `layout: "pixels"` the border takes no row or column of its own: padding stands for them.
  const room = usePixelLayout() ? " px-3 py-3" : "";
  const resolved = useRenderProps({
    className,
    children,
    values: {},
    defaultClassName: cn(notice({ tone }), room),
  });
  const mark = MARKS[tone];
  const name = icon === undefined ? mark.icon : icon;
  return createElement(
    "div",
    toIntrinsicProps({
      ...resolved,
      children: undefined,
      role: tone === "warning" || tone === "destructive" ? "alert" : "status",
      "data-slot": "notice",
      "data-tone": tone,
    }),
    name === null ? null : createElement(Icon, { name, className: mark.color }),
    createElement("div", { className: "flex min-w-0 flex-1 flex-col" }, resolved.children),
  );
}

export const NoticeTitle = part("notice-title", "span", "font-bold");
export const NoticeDescription = part("notice-description", "span", "text-muted-foreground");
