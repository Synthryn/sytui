import { describe, expect, it, vi } from "vitest";

import {
  createStyleBundleWatcher,
  type StyleBundlePublication,
  type StyleBundlePublisher,
  type StyleBundleWatch,
  type StyleBundleWatcher,
} from "../src/index.ts";

interface WatchFixture {
  readonly emit: (filename?: string) => void;
  readonly close: ReturnType<typeof vi.fn<() => void>>;
  readonly watch: StyleBundleWatch;
}

function watchFixture(): WatchFixture {
  const listeners: Array<(eventType: string, filename: string | Uint8Array | null) => void> = [];
  const close = vi.fn<() => void>();
  const watch = ((
    _path: string,
    _options: Readonly<{ readonly persistent: boolean }>,
    listener: (eventType: string, filename: string | Uint8Array | null) => void,
  ) => {
    listeners.push(listener);
    return { close, on: vi.fn<() => void>() };
  }) as StyleBundleWatch;
  return {
    emit: (filename = "style-bundle.bin") => {
      for (const listener of listeners) listener("change", filename);
    },
    close,
    watch,
  };
}

function decodeInitial(bytes: Uint8Array): string {
  return String(bytes[0]);
}

function publication(): StyleBundlePublication {
  return { commit: () => undefined, rollback: () => undefined };
}

function initialInvalidate(): void {
  return undefined;
}

type Decoder = (bytes: Uint8Array) => string | Promise<string>;

function nextDecoder(decoders: Decoder[]): Decoder {
  const decoder = decoders.shift();
  return decoder ?? (() => "unexpected decoder call");
}

function watcherFixture(
  options: {
    readonly bytes?: number;
    readonly decoder?: (
      bytes: Uint8Array,
      context: { readonly generation: number; readonly artifactPath: string },
    ) => string | Promise<string>;
    readonly publisher?: StyleBundlePublisher<string>;
    readonly invalidate?: () => void | Promise<void>;
    readonly onDiagnostic?: (message: string) => void;
  } = {},
): {
  readonly watcher: StyleBundleWatcher<string>;
  readonly fixture: WatchFixture;
  readonly setBytes: (value: number) => void;
  readonly loads: ReturnType<typeof vi.fn<() => Uint8Array>>;
  readonly published: ReturnType<typeof vi.fn<StyleBundlePublisher<string>>>;
  readonly invalidations: ReturnType<typeof vi.fn<() => void | Promise<void>>>;
  readonly diagnostics: string[];
} {
  const fixture = watchFixture();
  let byte = options.bytes ?? 1;
  const loads = vi.fn<() => Uint8Array>(() => new Uint8Array([byte]));
  const published = vi.fn<StyleBundlePublisher<string>>(options.publisher ?? (() => publication()));
  const invalidations = vi.fn<() => void | Promise<void>>(options.invalidate ?? (() => undefined));
  const diagnostics: string[] = [];
  const watcher = createStyleBundleWatcher({
    artifactPath: "/tmp/style-bundle.bin",
    debounceMs: 10,
    load: loads,
    decoder: options.decoder ?? ((bytes) => String(bytes[0])),
    publisher: (value, context) => published(value, context),
    invalidate: () => invalidations(),
    onDiagnostic: (diagnostic) => {
      diagnostics.push(options.onDiagnostic === undefined ? diagnostic.message : "reported");
      options.onDiagnostic?.(diagnostic.message);
    },
    watch: fixture.watch,
  });
  return {
    watcher,
    fixture,
    setBytes: (value) => {
      byte = value;
    },
    loads,
    published,
    invalidations,
    diagnostics,
  };
}

describe("style bundle watcher", () => {
  it("loads initially, debounces changes, and preserves the mounted value", async () => {
    vi.useFakeTimers();
    const state = watcherFixture();
    await state.watcher.ready;

    expect(state.watcher.snapshot.accepted).toBe("1");
    expect(state.published).toHaveBeenCalledTimes(1);
    expect(state.invalidations).toHaveBeenCalledTimes(1);

    state.setBytes(2);
    state.fixture.emit();
    state.fixture.emit();
    await vi.advanceTimersByTimeAsync(9);
    expect(state.loads).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await state.watcher.whenIdle();

    expect(state.watcher.snapshot.accepted).toBe("2");
    expect(state.loads).toHaveBeenCalledTimes(2);
    expect(state.invalidations).toHaveBeenCalledTimes(2);
    state.watcher.dispose();
    vi.useRealTimers();
  });

  it("retains the last accepted bundle across failure and recovers", async () => {
    vi.useFakeTimers();
    let decode = decodeInitial;
    const state = watcherFixture({
      decoder: (bytes) => decode(bytes),
    });
    await state.watcher.ready;
    decode = () => {
      throw new Error("bad style source");
    };
    state.setBytes(2);
    state.fixture.emit();
    await vi.advanceTimersByTimeAsync(10);
    await state.watcher.whenIdle();

    expect(state.watcher.snapshot.accepted).toBe("1");
    expect(state.watcher.lastDiagnostic?.reloadPhase).toBe("decode");
    expect(state.watcher.lastDiagnostic?.phase).toBe("runtime");
    expect(state.watcher.lastDiagnostic?.error.code).toBe("SYTUI_STYLE_BUNDLE_DECODE_FAILED");
    expect(state.diagnostics).toEqual(["bad style source"]);

    decode = (bytes) => String(bytes[0]);
    state.setBytes(3);
    state.fixture.emit();
    await vi.advanceTimersByTimeAsync(10);
    await state.watcher.whenIdle();
    expect(state.watcher.snapshot.accepted).toBe("3");
    expect(state.invalidations).toHaveBeenCalledTimes(2);
    state.watcher.dispose();
    vi.useRealTimers();
  });

  it("redacts secret and terminal-control text in canonical diagnostics", async () => {
    vi.useFakeTimers();
    const state = watcherFixture({
      decoder: () => {
        throw new Error("password=sk_live_secret\u001b]0;private\u0007");
      },
    });
    await state.watcher.ready;

    const diagnostic = state.watcher.lastDiagnostic;
    expect(diagnostic?.reloadPhase).toBe("decode");
    expect(diagnostic?.error.code).toBe("SYTUI_STYLE_BUNDLE_DECODE_FAILED");
    expect(diagnostic?.message).toBe("<redacted>");
    expect(diagnostic?.error.cause).toMatchObject({ kind: "error", redacted: true });
    expect(JSON.stringify(diagnostic)).not.toContain("sk_live_secret");
    expect(JSON.stringify(diagnostic)).not.toContain("\u001b");
    state.watcher.dispose();
    vi.useRealTimers();
  });

  it("does not publish a stale asynchronous generation", async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<string>();
    const decodeResults: Decoder[] = [() => first.promise, (bytes) => String(bytes[0])];
    const state = watcherFixture({
      decoder: (bytes) => nextDecoder(decodeResults)(bytes),
    });

    state.fixture.emit();
    await vi.advanceTimersByTimeAsync(10);
    state.setBytes(2);
    state.fixture.emit();
    await vi.advanceTimersByTimeAsync(10);
    first.resolve("stale");
    await state.watcher.whenIdle();

    expect(state.published).toHaveBeenCalledWith("2", expect.anything());
    expect(state.published).not.toHaveBeenCalledWith("stale", expect.anything());
    state.watcher.dispose();
    vi.useRealTimers();
  });

  it("reports stale rollback failures with their original generation", async () => {
    vi.useFakeTimers();
    const commitStarted = Promise.withResolvers<void>();
    const commitGate = Promise.withResolvers<void>();
    const rollbackFailure = new Error("stale rollback failed");
    const publisher = vi
      .fn<StyleBundlePublisher<string>>()
      .mockReturnValueOnce(publication())
      .mockReturnValueOnce({
        commit: async () => {
          commitStarted.resolve();
          await commitGate.promise;
        },
        rollback: () => {
          throw rollbackFailure;
        },
      })
      .mockReturnValue(publication());
    const state = watcherFixture({
      publisher,
    });
    await state.watcher.ready;

    state.setBytes(2);
    state.fixture.emit();
    await vi.advanceTimersByTimeAsync(10);
    await commitStarted.promise;

    state.setBytes(3);
    state.fixture.emit();
    await vi.advanceTimersByTimeAsync(10);
    commitGate.resolve();
    await state.watcher.whenIdle();

    const diagnostic = state.watcher.lastDiagnostic;
    expect(state.watcher.snapshot.accepted).toBe("3");
    expect(state.watcher.snapshot.acceptedGeneration).toBe(3);
    expect(diagnostic?.generation).toBe(2);
    expect(diagnostic?.reloadPhase).toBe("publish");
    expect(diagnostic?.message).toBe("style bundle publication rollback failed");
    expect(diagnostic?.error.generation).toBe("2");
    expect(diagnostic?.error.received).toEqual(["AggregateError"]);
    expect(diagnostic?.error.cause).toMatchObject({ kind: "error", redacted: true });
    expect(state.diagnostics).toEqual(["style bundle publication rollback failed"]);
    state.watcher.dispose();
    vi.useRealTimers();
  });

  it("retains disposed rollback failures without calling diagnostics after stop", async () => {
    vi.useFakeTimers();
    const commitStarted = Promise.withResolvers<void>();
    const commitGate = Promise.withResolvers<void>();
    const rollbackFailure = new Error("disposed rollback failed");
    const publisher = vi
      .fn<StyleBundlePublisher<string>>()
      .mockReturnValueOnce(publication())
      .mockReturnValueOnce({
        commit: async () => {
          commitStarted.resolve();
          await commitGate.promise;
        },
        rollback: () => {
          throw rollbackFailure;
        },
      });
    const state = watcherFixture({ publisher });
    await state.watcher.ready;

    state.setBytes(2);
    state.fixture.emit();
    await vi.advanceTimersByTimeAsync(10);
    await commitStarted.promise;

    state.watcher.dispose();
    commitGate.resolve();
    await state.watcher.whenIdle();

    const diagnostic = state.watcher.lastDiagnostic;
    expect(state.watcher.snapshot.accepted).toBe("1");
    expect(state.watcher.snapshot.acceptedGeneration).toBe(1);
    expect(diagnostic?.generation).toBe(2);
    expect(diagnostic?.reloadPhase).toBe("publish");
    expect(diagnostic?.message).toBe("style bundle publication rollback failed");
    expect(diagnostic?.error.generation).toBe("2");
    expect(diagnostic?.error.received).toEqual(["AggregateError"]);
    expect(state.diagnostics).toEqual([]);
    vi.useRealTimers();
  });

  it("rolls back external publication when invalidation fails", async () => {
    vi.useFakeTimers();
    let external = "old";
    let rollbackCalls = 0;
    const prepared: StyleBundlePublication = {
      commit: () => {
        external = "new";
      },
      rollback: () => {
        rollbackCalls += 1;
        external = "old";
      },
    };
    let invalidate = initialInvalidate;
    const state = watcherFixture({
      publisher: () => prepared,
      invalidate: () => invalidate(),
    });
    await state.watcher.ready;
    expect(state.watcher.snapshot.accepted).toBe("1");
    expect(external).toBe("new");

    invalidate = () => {
      throw new Error("invalidate failed");
    };
    state.setBytes(2);
    state.fixture.emit();
    await vi.advanceTimersByTimeAsync(10);
    await state.watcher.whenIdle();

    expect(state.watcher.snapshot.accepted).toBe("1");
    expect(external).toBe("old");
    expect(rollbackCalls).toBe(1);
    expect(state.watcher.lastDiagnostic?.reloadPhase).toBe("invalidate");
    expect(state.watcher.lastDiagnostic?.error.code).toBe("SYTUI_STYLE_BUNDLE_INVALIDATE_FAILED");
    expect(state.diagnostics).toEqual(["invalidate failed"]);
    state.watcher.dispose();
    vi.useRealTimers();
  });

  it("rolls back a partially committed publication failure", async () => {
    vi.useFakeTimers();
    let external = "old";
    let rollbackCalls = 0;
    const prepared: StyleBundlePublication = {
      commit: () => {
        external = "new";
        throw new Error("commit failed");
      },
      rollback: () => {
        rollbackCalls += 1;
        external = "old";
      },
    };
    const state = watcherFixture({ publisher: () => prepared });
    await state.watcher.ready;

    expect(external).toBe("old");
    expect(rollbackCalls).toBe(1);
    expect(state.watcher.snapshot.accepted).toBeNull();
    expect(state.watcher.lastDiagnostic?.reloadPhase).toBe("publish");
    expect(state.diagnostics).toEqual(["commit failed"]);
    state.watcher.dispose();
    vi.useRealTimers();
  });

  it("swallows callback failures and stops all post-dispose work", async () => {
    vi.useFakeTimers();
    const gate = Promise.withResolvers<string>();
    const state = watcherFixture({
      decoder: () => gate.promise,
      onDiagnostic: () => {
        throw new Error("diagnostic callback failed");
      },
    });
    state.watcher.dispose();
    gate.resolve("late");
    await state.watcher.whenIdle();
    expect(state.published).not.toHaveBeenCalled();
    expect(state.invalidations).not.toHaveBeenCalled();
    expect(state.fixture.close).toHaveBeenCalledTimes(1);
    state.watcher.stop();
    expect(state.fixture.close).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
