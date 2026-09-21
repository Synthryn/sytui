import type { ProcessSessionSnapshot } from "@sytui/controllers";
import type { UISemantics } from "@sytui/jsx";

import type { TextProps } from "./controls.ts";
import { boundedText, MAX_PROCESS_VIEW_STATUS_LENGTH } from "./process-view-validation.ts";
import type { ProcessViewStatus } from "./process-view-model.ts";

export function resolveProcessStatus(
  snapshot: ProcessSessionSnapshot | undefined,
  requested: ProcessViewStatus | undefined,
): ProcessViewStatus {
  if (requested !== undefined) return requested;
  if (snapshot === undefined) return "idle";
  if (snapshot.stopReason === "restart") return "restarting";
  if (snapshot.stopReason === "cancelled" && snapshot.state !== "running") return "cancelled";
  if (snapshot.state === "stopping") {
    if (snapshot.stopReason === "cancelled") return "cancelled";
    if (snapshot.stopReason === "failed") return "failed";
    if (snapshot.stopReason === "close") return "closed";
  }
  return snapshot.state;
}

export const resolveOutputStatus = (
  processStatus: ProcessViewStatus,
  outputCount: number,
): "error" | "loading" | "ready" =>
  processStatus === "starting" || processStatus === "restarting"
    ? "loading"
    : processStatus === "failed" && outputCount === 0
      ? "error"
      : "ready";

export function outputEmptyLabel(status: ProcessViewStatus, supplied: string | undefined): string {
  if (supplied !== undefined)
    return boundedText(supplied, MAX_PROCESS_VIEW_STATUS_LENGTH, "no process output");
  switch (status) {
    case "cancelled":
      return "process cancelled before output";
    case "closed":
      return "process closed without output";
    case "exited":
      return "process exited without output";
    case "failed":
      return "process failed without output";
    case "idle":
    case "starting":
    case "stopping":
    case "running":
    case "restarting":
      return "no process output";
  }
}

export function outputLoadingLabel(
  status: ProcessViewStatus,
  supplied: string | undefined,
): string {
  if (supplied !== undefined)
    return boundedText(supplied, MAX_PROCESS_VIEW_STATUS_LENGTH, "starting process...");
  return status === "restarting" ? "restarting process..." : "starting process...";
}

export function outputErrorLabel(
  snapshot: ProcessSessionSnapshot | undefined,
  supplied: string | undefined,
): string {
  if (supplied !== undefined)
    return boundedText(supplied, MAX_PROCESS_VIEW_STATUS_LENGTH, "process unavailable");
  const code = snapshot?.error?.code;
  return code === undefined ? "process failed" : `process failed: ${code}`;
}

export function processSummary(
  processStatus: ProcessViewStatus,
  snapshot: ProcessSessionSnapshot | undefined,
): string {
  const parts = [`status: ${processStatus}`];
  if (snapshot === undefined) return parts[0];
  if (snapshot.generation > 0n) parts.push(`generation ${snapshot.generation.toString(10)}`);
  if (snapshot.outputBytes > 0) parts.push(`${String(snapshot.outputBytes)} output bytes`);
  if (snapshot.exit !== null) {
    parts.push(
      snapshot.exit.signal === null
        ? `exit ${snapshot.exit.code === null ? "unknown" : String(snapshot.exit.code)}`
        : `signal ${snapshot.exit.signal}`,
    );
  }
  if (snapshot.error !== null) parts.push(`error ${snapshot.error.code}`);
  return parts.join(" · ");
}

export function processSemantics(
  source: UISemantics | undefined,
  label: string,
  processStatus: ProcessViewStatus,
  summary: string,
): UISemantics {
  return {
    ...source,
    role: "region",
    name: source?.name ?? label,
    value: source?.value ?? processStatus,
    description: source?.description ?? summary,
  };
}

export function statusDescription(
  snapshot: ProcessSessionSnapshot | undefined,
): string | undefined {
  if (snapshot?.error !== null && snapshot?.error !== undefined) {
    return `error: ${snapshot.error.code}`;
  }
  if (snapshot?.exit !== null && snapshot?.exit !== undefined) {
    return snapshot.exit.signal === null
      ? `exit code ${snapshot.exit.code === null ? "unknown" : String(snapshot.exit.code)}`
      : `signal ${snapshot.exit.signal}`;
  }
  return undefined;
}

export const statusTone = (status: ProcessViewStatus, noColor: boolean): TextProps["tone"] =>
  noColor
    ? "default"
    : status === "running" || status === "exited"
      ? "success"
      : status === "failed"
        ? "danger"
        : status === "starting" || status === "restarting"
          ? "accent"
          : "muted";

export const liveForStatus = (status: ProcessViewStatus): UISemantics["live"] =>
  status === "failed" ? "assertive" : status === "running" ? "polite" : "off";
