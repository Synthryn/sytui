import type { SliceMutation } from "../jsx/index.ts";
import type { ComponentTiming, DirectRoot } from "../react/index.ts";
import type { NativeCompletionReceipt } from "../host/index.ts";
import {
  appendLogRecord,
  logFilePath,
  logSuppressedFailure,
  type LogLevel,
  type LogValue,
} from "../core/logging.ts";
import { InputCauses, type FrameCause } from "./causes.ts";
import {
  cacheFields,
  componentFields,
  formatSummary,
  cpuMicros,
  nativeFields,
  percentile,
  round,
  topComponents,
  type ProfileSummary,
} from "./fields.ts";
import { matchesKeyChord, type FrameTrigger, type ResolvedProfile } from "./options.ts";
import { describeOperations } from "./operations.ts";
import { OverlayStore } from "./overlay-store.ts";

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

const TOP_COMPONENTS = 8;
const MAX_SAMPLES = 100_000;
const MAX_PENDING = 64;

/**
 * Only constructed when profiling is on. Each frame leaves one `sytui.profile.frame` JSONL
 * record, slow frames a `sytui.profile.slow` warning, and `finish` the exit summary. With
 * `observedOnly` the observer gets the frames and nothing else leaves.
 */
export class FrameProfiler {
  readonly options: ResolvedProfile;
  readonly overlay: OverlayStore;
  #file: string | undefined;
  readonly #now: () => number;
  readonly #causes = new InputCauses(() => this.#root?.pendingWork() ?? 0);
  readonly #pending = new Map<string, FrameRecord>();
  readonly #durations: number[] = [];
  readonly #frameTimes: number[] = [];
  readonly #totals = new Map<string, ComponentTiming>();
  #root: Pick<DirectRoot, "pendingWork"> | null = null;
  #session: ProfiledSession | null = null;
  #frames = 0;
  /** The earliest render, React's or the frame's, since the last frame. */
  #startedAt: number | null = null;
  /** `#startedAt` before the frame that is being rendered. */
  #startedBefore: number | null = null;
  #renderStart: number | null = null;
  #rendering = false;
  #renderMs = 0;
  #reactRenderMs = 0;
  #reactCommits = 0;
  #components = new Map<string, ComponentTiming>();
  /** The newest frame that only an inspector changed. */
  #inspected: string | null = null;
  #idleSince: { readonly wall: number; readonly cpu: number } | null;
  #idleWall = 0;
  #idleCpu = 0;

  constructor(options: ResolvedProfile) {
    this.options = options;
    this.#now = options.now ?? (() => performance.now());
    this.#file = options.file;
    this.overlay = new OverlayStore(() => this.#overlayLabel());
    this.#idleSince =
      options.observedOnly === true ? null : { wall: this.#now(), cpu: cpuMicros() };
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

  /** Learns from `root` when a commit asks for a frame and what React has still to render. */
  watch(root: Pick<DirectRoot, "pendingWork" | "subscribe">): void {
    this.#root = root;
    root.subscribe(() => this.requested());
  }

  /** The app asked for a frame. */
  requested(): void {
    // What a frame finds to do while it renders is in that frame, and no input's doing.
    if (!this.#rendering) this.#causes.requested();
  }

  /** The terminal has a new size. */
  resized(): void {
    this.#wake();
    this.#causes.resized(this.#now());
  }

  /**
   * An input event reaches the app. `trigger` is null for one that names no frame, `arrivedAt` is
   * when the terminal sent it and `node` what it went to, where those are known.
   */
  handling(
    trigger: "key" | "pointer" | null,
    arrivedAt: number | undefined,
    node: bigint | null,
  ): void {
    const now = this.#now();
    const { observer } = this.options;
    if (trigger === null) this.#causes.begin(null);
    else {
      this.#wake();
      const target = node === null ? null : (observer?.targetOf(node) ?? null);
      this.#causes.begin({ trigger, startedAt: now, target });
    }
    observer?.handling(arrivedAt ?? now);
  }

  /** The oldest event being handled is done; `draws` when the host draws a frame for it by itself. */
  handled(draws: boolean): void {
    this.#causes.end(draws);
    this.options.observer?.handled();
  }

  /** True when this key press is the overlay chord; it toggles the overlay and the key is consumed. */
  handleKey(key: string, modifiers: readonly string[]): boolean {
    if (this.options.observedOnly === true) return false;
    if (!matchesKeyChord(this.options.overlayKey, key, modifiers)) return false;
    this.overlay.toggle();
    return true;
  }

  /** From the React `Profiler` of the root: a commit's render time and the components it rendered. */
  reactCommit(actualMs: number, components: readonly ComponentTiming[]): void {
    this.#wake();
    this.#touch(this.#now() - actualMs);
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
    this.#rendering = true;
    this.#renderStart = this.#now();
    this.#startedBefore = this.#startedAt;
    this.#touch(this.#renderStart);
  }

  #touch(at: number): void {
    this.#startedAt = Math.min(this.#startedAt ?? at, at);
  }

  renderEnd(): void {
    this.#rendering = false;
    if (this.#renderStart !== null) this.#renderMs += this.#now() - this.#renderStart;
  }

  /** The frame's encoded mutations are staged for the native session. */
  published(operations: readonly SliceMutation[], encodedBytes: number): void {
    const now = this.#now();
    const { inspector } = this.options;
    const { transaction, ops, nodes, foreign } = describeOperations(
      operations,
      (node) => inspector?.owns(node) === true,
    );
    if (foreign > 0 && nodes === 0 && this.#reactCommits === 0) {
      // Not the app's frame, though one the app asked for without a change is in it.
      this.#causes.settle(true);
      this.#inspected = transaction;
      this.#startedAt = this.#startedBefore;
      this.#renderStart = null;
      this.#renderMs = 0;
      return;
    }
    const { trigger, startedAt, target }: FrameCause = this.#causes.take(
      ops === 0 && this.#reactCommits === 0,
    ) ?? { trigger: "state", startedAt: this.#startedAt ?? now, target: null };
    this.options.observer?.published({
      transaction,
      trigger,
      startedAt,
      target,
      publishedAt: now,
      ops,
    });
    const record: FrameRecord = {
      frame: (this.#frames += 1),
      transaction,
      trigger,
      startedAt,
      publishedAt: now,
      renderMs: this.#renderMs,
      reactRenderMs: this.#reactRenderMs,
      reactCommits: this.#reactCommits,
      components: [...this.#components.values()],
      ops,
      nodes,
      encodedBytes,
    };
    this.#startedAt = null;
    this.#renderStart = null;
    this.#renderMs = 0;
    this.#reactRenderMs = 0;
    this.#reactCommits = 0;
    this.#components = new Map();
    if (this.options.observedOnly === true) return;
    if (this.#session === null || transaction === null) {
      this.#emit(record, null, null);
      return;
    }
    this.#pending.set(transaction, record);
    this.#evictOverflow();
  }

  /** A native commit was accepted: its frame's record is complete. */
  applied(transaction: string): void {
    if (transaction === this.#inspected) return;
    const now = this.#now();
    this.options.observer?.applied(transaction, now);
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
    if (this.options.observedOnly === true) return summary;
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
    this.#idleWall += this.#now() - this.#idleSince.wall;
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
    const now = this.#now();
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
    // The default path makes its folder, so it is asked for only when something goes there.
    this.#file ??= logFilePath();
    appendLogRecord(this.#file, level, event, fields);
  }
}
