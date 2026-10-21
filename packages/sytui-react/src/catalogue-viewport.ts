import type { ReactNode } from "react";
import type * as Native from "@sytui/ui";
import { bind } from "./catalogue.ts";

export type BadgeProps = Omit<Native.BadgeProps, "icon"> & { readonly icon?: ReactNode };
export type StatusBarProps = Omit<Native.StatusBarProps, "left" | "center" | "right"> & {
  readonly left?: ReactNode;
  readonly center?: ReactNode;
  readonly right?: ReactNode;
};

export const Alert = bind<Native.AlertProps>("Alert");
export const AsciiHeading = bind<Native.AsciiHeadingProps>("AsciiHeading");
export const Badge = bind<BadgeProps>("Badge", ["icon"]);
export const CodeBlock = bind<Native.CodeBlockProps>("CodeBlock", [], ["highlighter"]);
export const Diff = bind<Native.DiffProps>("Diff");
export const Divider = bind<Native.DividerProps>("Divider");
export const Gauge = bind<Native.GaugeProps>("Gauge");
export const KeyHint = bind<Native.KeyHintProps>("KeyHint");
export const KeyboardLegend = bind<Native.KeyboardLegendProps>("KeyboardLegend");
export const Markdown = bind<Native.MarkdownProps>("Markdown", [], ["highlighter"]);
export const Meter = bind<Native.MeterProps>("Meter");
export const Progress = bind<Native.ProgressProps>("Progress");
export const QRCode = bind<Native.QRCodeProps>("QRCode");
export const RichText = bind<Native.RichTextProps>("RichText");
export const RichTextBlocks = bind<Native.RichTextBlocksProps>("RichTextBlocks");
export const StatusBar = bind<StatusBarProps>("StatusBar", ["left", "center", "right"]);
