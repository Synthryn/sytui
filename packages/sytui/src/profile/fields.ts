import type { LogValue } from "../core/logging.ts";
import type { NativeCompletionReceipt, NativePixelCaches } from "../host/index.ts";
import type { ComponentTiming } from "../react/index.ts";

export interface ProfileSummary {
  readonly frames: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly idleCpuPercent: number | null;
  readonly slowest: readonly ComponentTiming[];
}

export const round = (value: number): number => Math.round(value * 1000) / 1000;
const micros = (value: number): number => round(value / 1000);

export function componentFields(component: ComponentTiming): LogValue {
  return { name: component.name, renders: component.renders, self_ms: round(component.selfMs) };
}

export function nativeFields(receipt: NativeCompletionReceipt): LogValue {
  return {
    apply_ms: micros(receipt.applyMicros),
    style_ms: micros(receipt.styleMicros),
    layout_ms: micros(receipt.layoutMicros),
    composition_ms: micros(receipt.compositionMicros),
    damage_ms: micros(receipt.damageMicros),
    output_ms: micros(receipt.outputMicros),
    receipt_ms: micros(receipt.receiptMicros),
    scheduling_ms: micros(receipt.schedulingMicros),
    total_ms: micros(receipt.totalMicros),
  };
}

/** Counters since the session started: a frame's own share is the difference to the one before. */
export function cacheFields({ lines, glyphs, rasters }: NativePixelCaches): LogValue {
  return { lines: { ...lines }, glyphs: { ...glyphs }, rasters: { ...rasters } };
}

export function formatSummary(summary: ProfileSummary): string {
  const slowest = summary.slowest
    .map((c) => `${c.name} ${round(c.selfMs)}ms x${c.renders}`)
    .join(", ");
  return [
    `sytui profile: ${summary.frames} frames, p50 ${summary.p50Ms}ms, p95 ${summary.p95Ms}ms, max ${summary.maxMs}ms`,
    `  idle cpu: ${summary.idleCpuPercent === null ? "n/a" : `${summary.idleCpuPercent}%`}`,
    `  slowest components: ${slowest === "" ? "none measured" : slowest}`,
  ].join("\n");
}

/** The `p`-th percentile (0..1) of already sorted values; 0 when there are none. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

export function cpuMicros(): number {
  const { user, system } = process.cpuUsage();
  return user + system;
}

export function topComponents(
  components: Iterable<ComponentTiming>,
  count: number,
): ComponentTiming[] {
  return [...components].toSorted((a, b) => b.selfMs - a.selfMs).slice(0, count);
}
