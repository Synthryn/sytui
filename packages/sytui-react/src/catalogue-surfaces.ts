import type { ReactNode } from "react";
import type * as Native from "@sytui/ui";
import { bind } from "./catalogue.ts";

export type AvatarProps = Omit<Native.AvatarProps, "icon" | "badge"> & {
  readonly icon?: ReactNode;
  readonly badge?: ReactNode;
};

export const Avatar = bind<AvatarProps>("Avatar", ["icon", "badge"]);
type CellFallbackSlot<Props> = Omit<Props, "cellFallback"> & {
  /** Content shown on the cell route; React nodes are lowered to the authored fallback. */
  readonly cellFallback?: ReactNode;
};

export const Image = bind<Native.ImageProps>("Image");
export const Canvas = bind<CellFallbackSlot<Native.CanvasProps>>("Canvas", ["cellFallback"]);
export const Icon = bind<CellFallbackSlot<Native.IconProps>>("Icon", ["cellFallback"]);
export const Chart = bind<CellFallbackSlot<Native.ChartProps>>(
  "Chart",
  ["cellFallback"],
  ["interaction", "selection", "points", "series", "model"],
);
export const Sparkline = bind<Native.SparklineProps>("Sparkline", [], ["series", "values"]);
export const TerminalSurface = bind<Native.TerminalSurfaceProps>(
  "TerminalSurface",
  [],
  ["frame", "surface", "selection", "nativeAdmission"],
);
export const Inspector = bind<Native.InspectorProps>("Inspector", [], ["items", "sections"]);
export const LogViewer = bind<Native.LogViewerProps>("LogViewer", [], ["selection", "filter"]);
export const Transcript = bind<Native.TranscriptProps>(
  "Transcript",
  [],
  ["selection", "renderRecord", "renderAttachment", "groupBy", "records", "entries"],
);
export const ProcessView = bind<Native.ProcessViewProps>(
  "ProcessView",
  [],
  ["snapshot", "output", "outputChunks", "logController", "filter", "selection"],
);
export const AgentStream = bind<Native.AgentStreamProps>("AgentStream", [], ["partController"]);
export const StructuredToolParts = bind<Native.StructuredToolPartsProps>("StructuredToolParts");
export const ApprovalQueue = bind<Native.ApprovalQueueProps>("ApprovalQueue");
export const QuestionQueue = bind<Native.QuestionQueueProps>("QuestionQueue");
export const PromptCompletion = bind<Native.PromptCompletionProps>("PromptCompletion");
export const PromptHistory = bind<Native.PromptHistoryProps>("PromptHistory");
export const PromptTools = bind<Native.PromptToolsProps>(
  "PromptTools",
  [],
  ["completion", "history"],
);
export const CompactActions = bind<Native.CompactActionsProps>(
  "CompactActions",
  [],
  ["drawerController"],
);
export const ThemePicker = bind<Native.ThemePickerProps>("ThemePicker");
