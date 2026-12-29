import type { SliceMutation } from "../jsx/index.ts";
import type { ComponentTiming } from "../react/index.ts";
import type { NativeCompletionReceipt, NativePixelCaches } from "../host/index.ts";
import {
  appendLogRecord,
  logFilePath,
  logSuppressedFailure,
  type LogLevel,
  type LogValue,
} from "../core/logging.ts";
import { matchesKeyChord, type ResolvedProfile } from "./options.ts";
import { OverlayStore } from "./overlay-store.ts";

export type FrameTrigger = "key" | "pointer" | "resize" | "state";

/** The native completion receipt methods of a session. */
interface ProfiledSession {
  readonly enableCompletionReceipts?: () => void;
  readonly completionReceipt?: (transaction: string) => NativeCompletionReceipt | null;
}

interface FrameRecord {
  readonly frame: number;
  readonly transaction: string | null;
  readonly trigger: FrameTrigger;
  readonly startedAt: number;
  readonly publishedAt: number;
  readonly renderMs: number;
  readonly reactRenderMs: number;
  readonly reactCommits: number;
  readonly components: readonly ComponentTiming[];
  readonly ops: number;
  readonly nodes: number;
  readonly encodedBytes: number;
}

export interface ProfileSummary {
  readonly frames: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly idleCpuPercent: number | null;
  readonly slowest: readonly ComponentTiming[];
}

const TOP_COMPONENTS = 8;
const MAX_SAMPLES = 100_000;
const MAX_PENDING = 64;

const round = (value: number): number => Math.round(value * 1000) / 1000;
const micros = (value: number): number => round(value / 1000);

/** The `p`-th percentile (0..1) of already sorted values; 0 when there are none. */
function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)] ?? 0;
}

function cpuMicros(): number {
  const { user, system } = process.cpuUsage();
  return user + system;
}

function topComponents(components: Iterable<ComponentTiming>, count: number): ComponentTiming[] {
  return [...components].toSorted((a, b) => b.selfMs - a.selfMs).slice(0, count);
}

function describeOperations(operations: readonly SliceMutation[]): {
  readonly transaction: string | null;
  readonly ops: number;
  readonly nodes: number;
} {
  const nodes = new Set<bigint>();
  let transaction: string | null = null;
  let ops = 0;
  for (const operation of operations) {
    if (operation.kind === "commit") {
      transaction = operation.transaction.toString(10);
      continue;
    }
    ops += 1;
    if ("handle" in operation) nodes.add(operation.handle.node);
    else if ("child" in operation) nodes.add(operation.child.node);
  }
  return { transaction, ops, nodes: nodes.size };
}

/**
 * Only constructed when profiling is on. Each frame leaves one `sytui.profile.frame` JSONL
 * record, slow frames a `sytui.profile.slow` warning, and `finish` the exit summary.
 */
export class FrameProfiler {
  readonly options: ResolvedProfile;
  readonly overlay: OverlayStore;
  readonly #file: string;
  readonly #pending = new Map<string, FrameRecord>();
  readonly #durations: number[] = [];
  readonly #frameTimes: number[] = [];
  readonly #totals = new Map<string, ComponentTiming>();
  #session: ProfiledSession | null = null;
  #frames = 0;
  /** Earliest activity (input, React render, frame render) since the last frame that carried work. */
  #startedAt: number | null = null;
  #trigger: FrameTrigger = "state";
  #carried = false;
  #renderStart: number | null = null;
  #renderMs = 0;
  #reactRenderMs = 0;
  #reactCommits = 0;
  #components = new Map<string, ComponentTiming>();
  #idleSince: { readonly wall: number; readonly cpu: number } | null;
  #idleWall = 0;
  #idleCpu = 0;

  constructor(options: ResolvedProfile) {
    this.options = options;
    this.#file = options.file ?? logFilePath();
    this.overlay = new OverlayStore(() => this.#overlayLabel());
    this.#idleSince = { wall: performance.now(), cpu: cpuMicros() };
  }

  /** Arms the session's native completion receipts so each frame record carries the native stages. */
  attachSession(session: ProfiledSession): void {
    try {
      session.enableCompletionReceipts?.();
      this.#session = session;
    } catch (error: unknown) {
      logSuppressedFailure("sytui.profile.receipts-unavailable", error);
      this.#session = null;
    }
  }

  /** The first input since the last frame names the frame's trigger and starts its input-to-output clock. */
  input(trigger: FrameTrigger): void {
    this.#wake();
    if (this.#trigger === "state") this.#trigger = trigger;
    this.#touch(performance.now());
  }

  /** True when this key press is the overlay chord; it toggles the overlay and the key is consumed. */
  handleKey(key: string, modifiers: readonly string[]): boolean {
    if (!matchesKeyChord(this.options.overlayKey, key, modifiers)) return false;
    this.overlay.toggle();
    return true;
  }

  /** From the React `Profiler` of the root: a commit's render time and the components it rendered. */
  reactCommit(actualMs: number, components: readonly ComponentTiming[]): void {
    this.#wake();
    this.#touch(performance.now() - actualMs);
    this.#reactRenderMs += actualMs;
    this.#reactCommits += 1;
    for (const component of components) {
      const known = this.#components.get(component.name);
      this.#components.set(component.name, {
        name: component.name,
        renders: (known?.renders ?? 0) + component.renders,
        selfMs: (known?.selfMs ?? 0) + component.selfMs,
      });
    }
  }

  renderBegin(): void {
    this.#wake();
    this.#renderStart = performance.now();
    this.#touch(this.#renderStart);
  }

  #touch(at: number): void {
    this.#startedAt = Math.min(this.#startedAt ?? at, at);
  }

  renderEnd(): void {
    if (this.#renderStart !== null) this.#renderMs += performance.now() - this.#renderStart;
  }

  /** The frame's encoded mutations are staged for the native session. */
  published(operations: readonly SliceMutation[], encodedBytes: number): void {
    const now = performance.now();
    const { transaction, ops, nodes } = describeOperations(operations);
    const record: FrameRecord = {
      frame: (this.#frames += 1),
      transaction,
      trigger: this.#trigger,
      startedAt: this.#startedAt ?? now,
      publishedAt: now,
      renderMs: this.#renderMs,
      reactRenderMs: this.#reactRenderMs,
      reactCommits: this.#reactCommits,
      components: [...this.#components.values()],
      ops,
      nodes,
      encodedBytes,
    };
    // A frame without changes leaves its input pending once: the change it caused lands in the next frame.
    const empty = ops === 0 && this.#reactCommits === 0;
    if (empty && this.#trigger !== "state" && !this.#carried) this.#carried = true;
    else {
      this.#startedAt = null;
      this.#trigger = "state";
      this.#carried = false;
    }
    this.#renderStart = null;
    this.#renderMs = 0;
    this.#reactRenderMs = 0;
    this.#reactCommits = 0;
    this.#components = new Map();
    if (this.#session === null || transaction === null) {
      this.#emit(record, null, null);
      return;
    }
    this.#pending.set(transaction, record);
    this.#evictOverflow();
  }

  /** A native commit was accepted: its frame's record is complete. */
  applied(transaction: string): void {
    const now = performance.now();
    // A commit that has no record of its own (an overlay's) closes the newest one made before it.
    const key = this.#pending.has(transaction)
      ? transaction
      : this.#newestPendingBelow(transaction);
    if (key === null) return;
    const done = this.#pending.get(key);
    if (done === undefined) return;
    this.#pending.delete(key);
    let receipt: NativeCompletionReceipt | null = null;
    try {
      receipt = this.#session?.completionReceipt?.(transaction) ?? null;
    } catch (error: unknown) {
      logSuppressedFailure("sytui.profile.receipt-failed", error);
    }
    // Older transactions never reached the native session (an aborted frame); report them without it.
    for (const [older, stale] of this.#pending) {
      if (BigInt(older) < BigInt(key)) {
        this.#pending.delete(older);
        this.#emit(stale, null, null);
      }
    }
    this.#emit(done, receipt, now);
  }

  #newestPendingBelow(transaction: string): string | null {
    let newest: string | null = null;
    for (const key of this.#pending.keys()) {
      if (BigInt(key) >= BigInt(transaction)) continue;
      if (newest === null || BigInt(key) > BigInt(newest)) newest = key;
    }
    return newest;
  }

  /** Writes the exit summary (log and stderr) once the terminal is restored. */
  finish(): ProfileSummary {
    for (const stale of this.#pending.values()) this.#emit(stale, null, null);
    this.#pending.clear();
    this.overlay.dispose();
    this.#wake();
    const sorted = this.#durations.toSorted((a, b) => a - b);
    const summary: ProfileSummary = {
      frames: this.#frames,
      p50Ms: round(percentile(sorted, 0.5)),
      p95Ms: round(percentile(sorted, 0.95)),
      maxMs: round(sorted.at(-1) ?? 0),
      idleCpuPercent:
        this.#idleWall > 0 ? round((this.#idleCpu / 1000 / this.#idleWall) * 100) : null,
      slowest: topComponents(this.#totals.values(), 5).map((entry) => ({
        ...entry,
        selfMs: round(entry.selfMs),
      })),
    };
    this.#write("info", "sytui.profile.summary", {
      frames: summary.frames,
      frame_p50_ms: summary.p50Ms,
      frame_p95_ms: summary.p95Ms,
      frame_max_ms: summary.maxMs,
      idle_cpu_percent: summary.idleCpuPercent,
      slowest_components: summary.slowest.map(componentFields),
    });
    process.stderr.write(`${formatSummary(summary)}\n`);
    return summary;
  }

  #wake(): void {
    if (this.#idleSince === null) return;
    this.#idleWall += performance.now() - this.#idleSince.wall;
    this.#idleCpu += cpuMicros() - this.#idleSince.cpu;
    this.#idleSince = null;
  }

  #evictOverflow(): void {
    for (const [key, stale] of this.#pending) {
      if (this.#pending.size <= MAX_PENDING) return;
      this.#pending.delete(key);
      this.#emit(stale, null, null);
    }
  }

  #emit(
    record: FrameRecord,
    receipt: NativeCompletionReceipt | null,
    appliedAt: number | null,
  ): void {
    const jsMs = record.publishedAt - record.startedAt;
    const totalMs = appliedAt === null ? null : appliedAt - record.startedAt;
    const frameMs = totalMs ?? jsMs;
    if (this.#durations.length < MAX_SAMPLES) this.#durations.push(frameMs);
    for (const component of record.components) {
      const known = this.#totals.get(component.name);
      this.#totals.set(component.name, {
        name: component.name,
        renders: (known?.renders ?? 0) + component.renders,
        selfMs: (known?.selfMs ?? 0) + component.selfMs,
      });
    }
    const now = performance.now();
    this.#frameTimes.push(now);
    while ((this.#frameTimes[0] ?? now) < now - 1000) this.#frameTimes.shift();
    this.#idleSince = { wall: now, cpu: cpuMicros() };
    const components = topComponents(record.components, TOP_COMPONENTS);
    this.#write("info", "sytui.profile.frame", {
      frame: record.frame,
      transaction: record.transaction,
      trigger: record.trigger,
      total_ms: totalMs === null ? null : round(totalMs),
      js_ms: round(jsMs),
      render_ms: round(record.renderMs),
      react_render_ms: round(record.reactRenderMs),
      react_commits: record.reactCommits,
      components_rendered: record.components.reduce((sum, c) => sum + c.renders, 0),
      components: components.map(componentFields),
      ops: record.ops,
      nodes: record.nodes,
      encoded_bytes: record.encodedBytes,
      native: receipt === null ? null : nativeFields(receipt),
      output_bytes: receipt?.outputBytes ?? null,
      caches: receipt === null || receipt.caches === null ? null : cacheFields(receipt.caches),
    });
    if (frameMs > this.options.budgetMs) {
      this.#write("warn", "sytui.profile.slow", {
        frame: record.frame,
        trigger: record.trigger,
        frame_ms: round(frameMs),
        budget_ms: this.options.budgetMs,
        top_components: components.slice(0, 3).map(componentFields),
        ops: record.ops,
        nodes: record.nodes,
      });
    }
  }

  #overlayLabel(): string {
    const sorted = this.#durations.slice(-100).toSorted((a, b) => a - b);
    const last = this.#durations.at(-1) ?? 0;
    return `${last.toFixed(1)}ms p95 ${percentile(sorted, 0.95).toFixed(1)}ms ${this.#frameTimes.length}fps`;
  }

  #write(level: LogLevel, event: string, fields: Readonly<Record<string, LogValue>>): void {
    appendLogRecord(this.#file, level, event, fields);
  }
}

function componentFields(component: ComponentTiming): LogValue {
  return { name: component.name, renders: component.renders, self_ms: round(component.selfMs) };
}

function nativeFields(receipt: NativeCompletionReceipt): LogValue {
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
function cacheFields({ lines, glyphs, rasters }: NativePixelCaches): LogValue {
  return { lines: { ...lines }, glyphs: { ...glyphs }, rasters: { ...rasters } };
}

function formatSummary(summary: ProfileSummary): string {
  const slowest = summary.slowest
    .map((c) => `${c.name} ${round(c.selfMs)}ms x${c.renders}`)
    .join(", ");
  return [
    `sytui profile: ${summary.frames} frames, p50 ${summary.p50Ms}ms, p95 ${summary.p95Ms}ms, max ${summary.maxMs}ms`,
    `  idle cpu: ${summary.idleCpuPercent === null ? "n/a" : `${summary.idleCpuPercent}%`}`,
    `  slowest components: ${slowest === "" ? "none measured" : slowest}`,
  ].join("\n");
}
