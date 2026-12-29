import { createElement, type ReactElement, type ReactNode } from "react";
import { toIntrinsicProps, useRenderProps } from "../shared/props-render.ts";

export interface CardProps {
  className?: string;
  children?: ReactNode;
}

/** A styled element with `data-slot`; a `className` string adds to its classes and a function replaces them. */
export const part = (name: string, tag: "div" | "span", defaultClassName: string) => {
  const Part = ({ className, children }: CardProps): ReactElement => {
    const resolved = useRenderProps({ className, children, values: {}, defaultClassName });
    return createElement(tag, toIntrinsicProps({ ...resolved, "data-slot": name }));
  };
  Part.displayName = name;
  return Part;
};

/** A raised surface for one subject: `CardHeader`, `CardContent` and `CardFooter` inside, one free row between them. */
export const Card = part(
  "card",
  "div",
  "flex flex-col gap-4 rounded-xl border border-border bg-card px-4 py-4 text-foreground",
);
export const CardHeader = part("card-header", "div", "flex flex-col");
export const CardTitle = part("card-title", "span", "font-bold text-foreground");
export const CardDescription = part("card-description", "span", "text-muted-foreground");
export const CardContent = part("card-content", "div", "flex flex-col gap-4");
/** Actions at the end, like a dialog's. */
export const CardFooter = part(
  "card-footer",
  "div",
  "flex flex-row items-center justify-end gap-[2ch]",
);
export const DialogHeader = part("dialog-header", "div", "flex flex-col");
export const DialogDescription = part("dialog-description", "span", "text-muted-foreground");
export const DialogFooter = part(
  "dialog-footer",
  "div",
  "flex flex-row items-center justify-end gap-[2ch]",
);
