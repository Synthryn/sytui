import { watch as nodeWatch } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeStyleDiagnostic, type StyleCompileDiagnostic } from "@sytui/core";
import { redactedCauseMetadata, type ContractErrorCode } from "@sytui/spec";
import { loadEmbeddedStyleBundle, type EmbeddedStyleBundleLoadOptions } from "./style-bundle.ts";

const MAX_STYLE_BUNDLE_BYTES = 8 * 1024 * 1024;
const MAX_WATCH_EVENTS = 256;
const MAX_DIAGNOSTICS = 16;
const DEFAULT_DEBOUNCE_MS = 200;
const DEFAULT_WATCH: StyleBundleWatch = (path, options, listener) =>
  nodeWatch(path, options, (eventType, filename) => listener(eventType, filename));
const RELOAD_CODES = Object.freeze({
  watch: "SYTUI_STYLE_BUNDLE_WATCH_FAILED",
  load: "SYTUI_STYLE_BUNDLE_LOAD_FAILED",
  decode: "SYTUI_STYLE_BUNDLE_DECODE_FAILED",
  publish: "SYTUI_STYLE_BUNDLE_PUBLISH_FAILED",
  invalidate: "SYTUI_STYLE_BUNDLE_INVALIDATE_FAILED",
}) satisfies Readonly<Record<StyleBundleReloadPhase, ContractErrorCode>>;

type ArtifactPath = string | URL;
type Timer = ReturnType<typeof setTimeout>;

export interface StyleBundleReloadContext {
  readonly artifactPath: string;
  readonly generation: number;
}

export type StyleBundleDecoder<Value> = (
  bytes: Uint8Array,
  context: StyleBundleReloadContext,
) => Value | Promise<Value>;

export interface StyleBundlePublication {
  /** Apply the prepared value. */
  readonly commit: () => void | Promise<void>;
  /** Restore the previously accepted value after a failed transaction. */
  readonly rollback: () => void | Promise<void>;
}

export type StyleBundlePublisher<Value> = (
  value: Value,
  context: StyleBundleReloadContext,
) => StyleBundlePublication | Promise<StyleBundlePublication>;

export type StyleBundleReloadPhase = "decode" | "invalidate" | "load" | "publish" | "watch";

export type StyleBundleReloadDiagnostic = StyleCompileDiagnostic &
  Readonly<{
    readonly artifactPath: string;
    readonly generation: number;
    readonly reloadPhase: StyleBundleReloadPhase;
  }>;

export interface StyleBundleWatcherSnapshot<Value> {
  readonly accepted: Value | null;
  readonly acceptedGeneration: number | null;
  readonly diagnostics: readonly StyleBundleReloadDiagnostic[];
  readonly generation: number;
  readonly stopped: boolean;
}

export interface StyleBundleWatcherOptions<Value> {
  /** Build output to watch. The companion JSON metadata is watched too. */
  readonly artifactPath: ArtifactPath;
  readonly metadataPath?: ArtifactPath;
  /** The native-backed loader is used unless a test/host supplies a loader. */
  readonly load?: (options: EmbeddedStyleBundleLoadOptions) => Uint8Array | Promise<Uint8Array>;
  /** Decode after the complete bundle has passed loader admission. */
  readonly decoder: StyleBundleDecoder<Value>;
  /** Publish atomically, then invalidate the existing application facade. */
  readonly publisher: StyleBundlePublisher<Value>;
  readonly invalidate: () => void | Promise<void>;
  readonly onDiagnostic?: (diagnostic: StyleBundleReloadDiagnostic) => void | Promise<void>;
  /** Alias for integrations that already use `onError` terminology. */
  readonly onError?: (diagnostic: StyleBundleReloadDiagnostic) => void | Promise<void>;
  readonly debounceMs?: number;
  /** Injectable for deterministic tests; defaults to `fs.watch`. */
  readonly watch?: StyleBundleWatch;
}

export interface StyleBundleWatch {
  (
    path: string,
    options: Readonly<{ readonly persistent: boolean }>,
    listener: (eventType: string, filename: string | Uint8Array | null) => void,
  ): StyleBundleWatcherHandle;
}

export interface StyleBundleWatcherHandle {
  close(): void;
  on(event: "error", listener: (cause: unknown) => void): unknown;
}

export interface StyleBundleWatcher<Value> {
  readonly ready: Promise<void>;
  readonly snapshot: StyleBundleWatcherSnapshot<Value>;
  readonly diagnostics: readonly StyleBundleReloadDiagnostic[];
  readonly lastDiagnostic: StyleBundleReloadDiagnostic | null;
  whenIdle(): Promise<void>;
  stop(): void;
  dispose(): void;
  close(): void;
}

/** Watch a development bundle without replacing the mounted semantic source. */
export function createStyleBundleWatcher<Value>(
  options: StyleBundleWatcherOptions<Value>,
): StyleBundleWatcher<Value> {
  return new StyleBundleWatcherImpl(options);
}

class StyleBundleWatcherImpl<Value> implements StyleBundleWatcher<Value> {
  readonly #artifactPath: string;
  readonly #metadataPath: string;
  readonly #load: NonNullable<StyleBundleWatcherOptions<Value>["load"]>;
  readonly #decoder: StyleBundleDecoder<Value>;
  readonly #publisher: StyleBundlePublisher<Value>;
  readonly #invalidate: StyleBundleWatcherOptions<Value>["invalidate"];
  readonly #onDiagnostic: StyleBundleWatcherOptions<Value>["onDiagnostic"];
  readonly #debounceMs: number;
  readonly #watch: StyleBundleWatch;
  readonly #watchers: StyleBundleWatcherHandle[] = [];
  #generation = 0;
  #accepted: Value | null = null;
  #acceptedGeneration: number | null = null;
  #diagnostics: StyleBundleReloadDiagnostic[] = [];
  #timer: Timer | null = null;
  #timerBarrier: Promise<void> | null = null;
  #resolveTimerBarrier: (() => void) | null = null;
  #eventCount = 0;
  #stopped = false;
  #queue: Promise<void> = Promise.resolve();

  constructor(options: StyleBundleWatcherOptions<Value>) {
    this.#artifactPath = pathString(options.artifactPath);
    this.#metadataPath = pathString(
      options.metadataPath ?? siblingMetadataPath(this.#artifactPath),
    );
    this.#load = options.load ?? ((loadOptions) => loadEmbeddedStyleBundle(loadOptions));
    this.#decoder = options.decoder;
    this.#publisher = options.publisher;
    this.#invalidate = options.invalidate;
    this.#onDiagnostic = options.onDiagnostic ?? options.onError;
    this.#debounceMs = validDebounce(options.debounceMs);
    this.#watch = options.watch ?? DEFAULT_WATCH;
    this.#openWatchers();
    this.#enqueue();
  }

  get ready(): Promise<void> {
    return this.whenIdle();
  }

  get snapshot(): StyleBundleWatcherSnapshot<Value> {
    return Object.freeze({
      accepted: this.#accepted,
      acceptedGeneration: this.#acceptedGeneration,
      diagnostics: Object.freeze([...this.#diagnostics]),
      generation: this.#generation,
      stopped: this.#stopped,
    });
  }

  get lastDiagnostic(): StyleBundleReloadDiagnostic | null {
    return this.#diagnostics.at(-1) ?? null;
  }

  get diagnostics(): readonly StyleBundleReloadDiagnostic[] {
    return Object.freeze([...this.#diagnostics]);
  }

  async whenIdle(): Promise<void> {
    while (true) {
      const timerBarrier = this.#timerBarrier;
      if (timerBarrier !== null) await timerBarrier;
      const queue = this.#queue;
      await queue;
      if (timerBarrier === this.#timerBarrier && queue === this.#queue) return;
    }
  }

  stop(): void {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#generation += 1;
    this.#clearTimer();
    for (const watcher of this.#watchers.splice(0)) {
      try {
        watcher.close();
      } catch {
        // Closing an already-closed native watcher is harmless.
      }
    }
  }

  dispose(): void {
    this.stop();
  }

  close(): void {
    this.stop();
  }

  #openWatchers(): void {
    const targets = new Map<string, Set<string>>();
    for (const target of [this.#artifactPath, this.#metadataPath]) {
      const directory = dirname(target);
      const names = targets.get(directory) ?? new Set<string>();
      names.add(basename(target));
      targets.set(directory, names);
    }
    try {
      for (const [directory, names] of targets) {
        const watcher = this.#watch(directory, { persistent: true }, (_eventType, filename) => {
          if (this.#stopped) return;
          if (filename !== null && !names.has(filename.toString())) return;
          this.#scheduleReload();
        });
        if (typeof watcher.on === "function") {
          watcher.on("error", (cause: unknown) => {
            if (!this.#stopped) this.#recordDiagnostic(0, "watch", cause);
          });
        }
        this.#watchers.push(watcher);
      }
    } catch (cause: unknown) {
      this.#recordDiagnostic(0, "watch", cause);
      for (const watcher of this.#watchers.splice(0)) {
        try {
          watcher.close();
        } catch {
          // A partially opened watcher is best-effort cleanup.
        }
      }
    }
  }

  #scheduleReload(): void {
    if (this.#stopped || this.#eventCount >= MAX_WATCH_EVENTS) return;
    this.#eventCount += 1;
    this.#clearTimer();
    const barrier = deferred();
    this.#timerBarrier = barrier.promise;
    this.#resolveTimerBarrier = barrier.resolve;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#eventCount = 0;
      this.#resolveTimerBarrier?.();
      this.#resolveTimerBarrier = null;
      this.#timerBarrier = null;
      if (!this.#stopped) this.#enqueue();
    }, this.#debounceMs);
  }

  #clearTimer(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#resolveTimerBarrier?.();
    this.#resolveTimerBarrier = null;
    this.#timerBarrier = null;
  }

  #enqueue(): void {
    if (this.#stopped) return;
    const generation = ++this.#generation;
    this.#queue = this.#queue.then(
      () => this.#loadGeneration(generation),
      () => this.#loadGeneration(generation),
    );
  }

  async #loadGeneration(generation: number): Promise<void> {
    if (!this.#isCurrent(generation)) return;
    const context = Object.freeze({ artifactPath: this.#artifactPath, generation });
    let bytes: Uint8Array;
    try {
      const loaded = await this.#load({
        artifactPath: this.#artifactPath,
        metadataPath: this.#metadataPath,
      });
      if (!(loaded instanceof Uint8Array) || loaded.byteLength > MAX_STYLE_BUNDLE_BYTES) {
        throw new Error("style bundle loader returned an invalid or oversized byte snapshot");
      }
      bytes = new Uint8Array(loaded);
    } catch (cause: unknown) {
      this.#recordIfCurrent(generation, "load", cause);
      return;
    }
    let value: Value;
    try {
      value = await this.#decoder(bytes, context);
    } catch (cause: unknown) {
      this.#recordIfCurrent(generation, "decode", cause);
      return;
    }
    if (!this.#isCurrent(generation)) return;
    let publication: StyleBundlePublication;
    try {
      const prepared = await this.#publisher(value, context);
      if (!isPublication(prepared)) {
        throw new Error("style bundle publisher did not return a publication transaction");
      }
      publication = prepared;
    } catch (cause: unknown) {
      this.#recordIfCurrent(generation, "publish", cause);
      return;
    }
    if (!this.#isCurrent(generation)) {
      await this.#rollback(
        publication,
        generation,
        "publish",
        new Error("stale style bundle generation"),
      );
      return;
    }
    try {
      await publication.commit();
    } catch (cause: unknown) {
      await this.#rollback(publication, generation, "publish", cause);
      return;
    }
    if (!this.#isCurrent(generation)) {
      await this.#rollback(
        publication,
        generation,
        "publish",
        new Error("stale style bundle generation"),
      );
      return;
    }
    try {
      await this.#invalidate();
    } catch (cause: unknown) {
      await this.#rollback(publication, generation, "invalidate", cause);
      return;
    }
    if (!this.#isCurrent(generation)) {
      await this.#rollback(
        publication,
        generation,
        "invalidate",
        new Error("stale style bundle generation"),
      );
      return;
    }
    this.#accepted = value;
    this.#acceptedGeneration = generation;
  }

  #isCurrent(generation: number): boolean {
    return !this.#stopped && generation === this.#generation;
  }

  #recordIfCurrent(generation: number, phase: StyleBundleReloadPhase, cause: unknown): void {
    if (this.#isCurrent(generation)) this.#recordDiagnostic(generation, phase, cause);
  }

  #recordDiagnostic(generation: number, reloadPhase: StyleBundleReloadPhase, cause: unknown): void {
    const causeMessage = safeCauseMessage(cause);
    const diagnostic = Object.freeze({
      ...normalizeStyleDiagnostic({
        phase: "runtime",
        code: RELOAD_CODES[reloadPhase],
        kind: reloadPhase === "load" || reloadPhase === "watch" ? "source" : "value",
        ...(causeMessage === undefined ? {} : { message: causeMessage }),
        expected: ["a complete style bundle reload transaction"],
        received: [cause instanceof Error ? cause.name : "<unknown>"],
        remedy: "repair the style bundle boundary and retry the reload",
        context: {
          generation: String(generation),
          cause: redactedCauseMetadata(cause),
        },
      }),
      artifactPath: this.#artifactPath,
      generation,
      reloadPhase,
    });
    this.#diagnostics.push(diagnostic);
    if (this.#diagnostics.length > MAX_DIAGNOSTICS) this.#diagnostics.shift();
    if (this.#stopped) return;
    try {
      const report = this.#onDiagnostic?.(diagnostic);
      if (report !== undefined) void Promise.resolve(report).catch(() => undefined);
    } catch {
      // Diagnostics must not make the watcher or host process fail.
    }
  }

  async #rollback(
    publication: StyleBundlePublication,
    generation: number,
    reloadPhase: StyleBundleReloadPhase,
    cause: unknown,
  ): Promise<void> {
    try {
      await publication.rollback();
    } catch (rollbackCause: unknown) {
      this.#recordDiagnostic(
        generation,
        reloadPhase,
        new AggregateError([cause, rollbackCause], "style bundle publication rollback failed"),
      );
      return;
    }
    this.#recordIfCurrent(generation, reloadPhase, cause);
  }
}

function pathString(path: ArtifactPath): string {
  if (path instanceof URL) return resolve(fileURLToPath(path));
  return resolve(path);
}

function siblingMetadataPath(artifactPath: string): string {
  const name = basename(artifactPath);
  return join(
    dirname(artifactPath),
    name === "style-bundle.bin" ? "style-bundle.json" : `${name}.json`,
  );
}

function validDebounce(value: number | undefined): number {
  if (value === undefined) return DEFAULT_DEBOUNCE_MS;
  if (!Number.isSafeInteger(value) || value < 0 || value > 60_000) {
    throw new RangeError("style bundle watcher debounceMs must be an integer from 0 through 60000");
  }
  return value;
}

function isPublication(value: unknown): value is StyleBundlePublication {
  if (value === null || typeof value !== "object") return false;
  return (
    typeof Reflect.get(value, "commit") === "function" &&
    typeof Reflect.get(value, "rollback") === "function"
  );
}

function safeCauseMessage(cause: unknown): string | undefined {
  if (cause instanceof Error) return cause.message;
  if (typeof cause === "string") return cause;
  try {
    return String(cause);
  } catch {
    return undefined;
  }
}

function deferred(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
} {
  let settle: (() => void) | undefined;
  const promise = new Promise<void>((_resolve) => {
    settle = _resolve;
  });
  return {
    promise,
    resolve: () => {
      settle?.();
    },
  };
}
