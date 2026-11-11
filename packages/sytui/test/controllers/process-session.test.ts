import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import {
  ProcessSession,
  type ProcessSessionChild,
  type ProcessSessionCommand,
  type ProcessSessionReadable,
  type ProcessSessionScheduler,
  type ProcessSessionTimer,
  type ProcessSessionWritable,
} from "../../src/controllers/process-session.ts";

class FakeStream extends EventEmitter implements ProcessSessionReadable, ProcessSessionWritable {
  paused = false;
  destroyed = false;
  writes: Uint8Array[] = [];
  writeResult = true;

  write(chunk: Uint8Array): boolean {
    this.writes.push(new Uint8Array(chunk));
    return this.writeResult;
  }

  pause(): this {
    this.paused = true;
    return this;
  }

  resume(): this {
    this.paused = false;
    return this;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

class FakeChild extends EventEmitter implements ProcessSessionChild {
  readonly stdin = new FakeStream();
  readonly stdout = new FakeStream();
  readonly stderr = new FakeStream();
  readonly kills: string[] = [];
  killBehavior: Array<boolean | Error> = [true, true];
  killed = false;

  kill(signal?: "SIGTERM" | "SIGKILL"): boolean {
    this.kills.push(signal ?? "SIGTERM");
    this.killed = true;
    const behavior = this.killBehavior.shift() ?? true;
    if (behavior instanceof Error) throw behavior;
    return behavior;
  }
}

class ManualScheduler implements ProcessSessionScheduler {
  readonly callbacks: Array<{ callback: () => void; cancelled: boolean }> = [];

  schedule(callback: () => void, _delayMs: number): ProcessSessionTimer {
    const entry = { callback, cancelled: false };
    this.callbacks.push(entry);
    return {
      cancel: (): void => {
        entry.cancelled = true;
      },
    };
  }

  runNext(): void {
    const entry = this.callbacks.shift();
    if (entry !== undefined && !entry.cancelled) entry.callback();
  }
}

function command(executable = "tool"): ProcessSessionCommand {
  return { executable, args: ["--test"] };
}

function ignoreError(): void {
  return;
}

function childAt(children: readonly FakeChild[], index = 0): FakeChild {
  return children[index];
}

function createSessionForChild(child: FakeChild, scheduler?: ManualScheduler): ProcessSession {
  return new ProcessSession({ spawn: () => child, scheduler });
}

function createHarness(
  options: {
    readonly children?: FakeChild[];
    readonly scheduler?: ManualScheduler;
    readonly limits?: {
      readonly maxOutputBytes?: number;
      readonly maxBufferedOutputBytes?: number;
    };
  } = {},
): { readonly session: ProcessSession; readonly children: FakeChild[] } {
  const children = options.children ?? [];
  const session = new ProcessSession({
    spawn: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    scheduler: options.scheduler,
    limits: options.limits,
  });
  return { session, children };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("ProcessSession", () => {
  it("starts, retains stdout/stderr, and drains bounded output", async () => {
    const harness = createHarness();
    const started = await harness.session.start(command());
    const child = harness.children[0];
    expect(child).toBeDefined();
    expect(started).toMatchObject({
      kind: "process-session",
      state: "running",
      generation: 1n,
      childActive: true,
      readersActive: true,
    });

    child?.stdout.emit("data", Uint8Array.of(1, 2));
    child?.stderr.emit("data", "err");

    expect(harness.session.snapshot).toMatchObject({
      stdoutBytes: 2,
      stderrBytes: 3,
      outputBytes: 5,
      bufferedOutputBytes: 5,
    });
    expect(harness.session.drainOutput()).toEqual([
      { generation: 1n, stream: "stdout", bytes: Uint8Array.of(1, 2) },
      { generation: 1n, stream: "stderr", bytes: Uint8Array.of(101, 114, 114) },
    ]);

    child?.emit("exit", 0, null);
    await expect(harness.session.waitForExit()).resolves.toMatchObject({
      state: "exited",
      childActive: false,
      readersActive: false,
      exit: { code: 0, signal: null },
    });
  });

  it("reports stdin backpressure and resumes writes after drain", async () => {
    const harness = createHarness();
    await harness.session.start(command());
    const child = childAt(harness.children);
    child.stdin.writeResult = false;

    expect(harness.session.write("input")).toMatchObject({
      status: "blocked",
      bytes: 5,
      snapshot: { inputBackpressured: true },
    });
    expect(() => harness.session.write("later")).toThrow("input-backpressure");

    child.stdin.emit("drain");
    expect(harness.session.snapshot.inputBackpressured).toBe(false);
    child.stdin.writeResult = true;
    expect(harness.session.write("later").status).toBe("accepted");
    child.emit("exit", 0, null);
    await harness.session.waitForExit();
  });

  it("does not write empty input or grow the drain listener", async () => {
    const harness = createHarness();
    await harness.session.start(command());
    const child = childAt(harness.children);
    child.stdin.writeResult = false;

    expect(harness.session.write("")).toMatchObject({ status: "accepted", bytes: 0 });
    expect(harness.session.write(Uint8Array.of())).toMatchObject({ status: "accepted", bytes: 0 });
    expect(child.stdin.writes).toHaveLength(0);

    harness.session.write("first");
    expect(child.stdin.listenerCount("drain")).toBe(1);
    expect(() => harness.session.write("second")).toThrow("input-backpressure");
    expect(child.stdin.listenerCount("drain")).toBe(1);
    child.stdin.emit("drain");
    expect(child.stdin.listenerCount("drain")).toBe(0);
    child.emit("exit", 0, null);
    await harness.session.waitForExit();
  });

  it("supervises asynchronous stdin errors and removes the generation listener", async () => {
    const first = new FakeChild();
    const second = new FakeChild();
    const children = [first, second];
    let generation = 0;
    const session = new ProcessSession({
      spawn: () => {
        const child = children[generation];
        generation += 1;
        return child;
      },
    });

    await session.start(command("first"));
    expect(first.stdin.listenerCount("error")).toBe(1);
    first.emit("exit", 0, null);
    await session.waitForExit();
    expect(first.stdin.listenerCount("error")).toBe(0);

    await session.restart(command("second"));
    first.stdin.on("error", ignoreError);
    first.stdin.emit("error", new Error("late EPIPE"));
    first.stdin.removeListener("error", ignoreError);
    expect(session.snapshot).toMatchObject({ state: "running", generation: 2n });
    queueMicrotask(() => second.stdin.emit("error", new Error("EPIPE")));
    await flush();
    expect(session.snapshot).toMatchObject({
      state: "stopping",
      error: { code: "process-failure" },
    });
    second.emit("exit", null, "SIGTERM");
    await session.waitForExit();
    expect(second.stdin.listenerCount("error")).toBe(0);
  });

  it("rejects oversized strings and byte chunks before copying them", async () => {
    const child = new FakeChild();
    const session = new ProcessSession({
      spawn: () => child,
      limits: { maxInputBytes: 8, maxOutputBytes: 8, maxBufferedOutputBytes: 8 },
    });
    await session.start(command());
    const encode = vi.spyOn(TextEncoder.prototype, "encode");

    expect(() => session.write("123456789")).toThrow("input-limit");
    expect(encode).not.toHaveBeenCalled();
    child.emit("exit", null, "SIGTERM");
    await session.waitForExit();
    encode.mockRestore();

    const outputChild = new FakeChild();
    const outputSession = createSessionForChild(outputChild);
    await outputSession.start(command());
    outputChild.stdout.emit("data", new Uint8Array(65_537));
    expect(outputSession.snapshot).toMatchObject({
      state: "stopping",
      outputBytes: 0,
      error: { code: "buffer-limit" },
    });
    outputChild.emit("exit", null, "SIGTERM");
    await outputSession.waitForExit();
  });

  it.each([
    ["returns false", false],
    ["throws", new Error("kill failed")],
  ])("retains ownership after SIGTERM %s", async (_label, firstKill) => {
    const scheduler = new ManualScheduler();
    const child = new FakeChild();
    child.killBehavior = [firstKill, false];
    const session = createSessionForChild(child, scheduler);
    await session.start(command());

    const cancellation = session.cancel();
    await flush();
    expect(session.snapshot).toMatchObject({
      state: "stopping",
      childActive: true,
      cleanupPending: true,
      error: { code: "cleanup-failure" },
    });
    expect(child.listenerCount("exit")).toBe(1);

    scheduler.runNext();
    expect(child.kills).toEqual(["SIGTERM", "SIGKILL"]);
    scheduler.runNext();
    await expect(cancellation).resolves.toMatchObject({
      state: "failed",
      childActive: true,
      error: { code: "cleanup-timeout" },
      exit: null,
    });
    expect(child.listenerCount("exit")).toBe(1);

    child.emit("close", null, null);
    await expect(session.waitForExit()).resolves.toMatchObject({
      state: "failed",
      childActive: false,
      readersActive: false,
    });
    expect(child.listenerCount("exit")).toBe(0);
  });

  it("pauses both output readers at the buffer limit and resumes after draining", async () => {
    const harness = createHarness({ limits: { maxOutputBytes: 8, maxBufferedOutputBytes: 4 } });
    await harness.session.start(command());
    const child = childAt(harness.children);

    child.stdout.emit("data", Uint8Array.of(1, 2, 3, 4));
    expect(child.stdout.paused).toBe(true);
    expect(child.stderr.paused).toBe(true);
    expect(harness.session.snapshot.backpressured).toBe(true);

    expect(harness.session.drainOutput(2)).toHaveLength(1);
    expect(child.stdout.paused).toBe(false);
    expect(child.stderr.paused).toBe(false);
    expect(harness.session.snapshot.backpressured).toBe(false);

    child.emit("exit", 0, null);
    await flush();
  });

  it("cancels with bounded escalation and removes child readers", async () => {
    const scheduler = new ManualScheduler();
    const harness = createHarness({ scheduler });
    await harness.session.start(command());
    const child = childAt(harness.children);

    const cancellation = harness.session.cancel();
    await flush();
    expect(child.kills).toEqual(["SIGTERM"]);
    expect(harness.session.snapshot).toMatchObject({
      state: "stopping",
      childActive: true,
      readersActive: false,
    });
    expect(child.stdout.destroyed).toBe(false);
    expect(child.stderr.destroyed).toBe(false);

    scheduler.runNext();
    expect(child.kills).toEqual(["SIGTERM", "SIGKILL"]);
    child.emit("exit", null, "SIGKILL");

    await expect(cancellation).resolves.toMatchObject({
      state: "exited",
      childActive: false,
      readersActive: false,
      exit: { signal: "SIGKILL" },
    });
    expect(child.listenerCount("exit")).toBe(0);
    expect(child.stdout.listenerCount("data")).toBe(0);
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);
  });

  it("restarts with a fresh generation and ignores the old child", async () => {
    const first = new FakeChild();
    const second = new FakeChild();
    const children = [first, second];
    let index = 0;
    const session = new ProcessSession({
      spawn: () => {
        const child = children[index];
        index += 1;
        return child;
      },
    });
    await session.start(command("first"));
    first.emit("exit", 0, null);
    await session.waitForExit();

    const restarted = await session.restart(command("second"));
    expect(restarted).toMatchObject({ state: "running", generation: 2n });
    first.stdout.emit("data", Uint8Array.of(9));
    second.stdout.emit("data", Uint8Array.of(2));
    expect(session.drainOutput()).toEqual([
      { generation: 2n, stream: "stdout", bytes: Uint8Array.of(2) },
    ]);
    second.emit("exit", 0, null);
    await session.waitForExit();
  });

  it("stops on output-limit pressure and closes without waiting for a drain", async () => {
    const scheduler = new ManualScheduler();
    const harness = createHarness({
      scheduler,
      limits: { maxOutputBytes: 4, maxBufferedOutputBytes: 4 },
    });
    await harness.session.start(command());
    const child = childAt(harness.children);

    child.stdout.emit("data", Uint8Array.of(1, 2, 3, 4));
    child.stdout.emit("data", Uint8Array.of(5));
    await flush();
    expect(harness.session.snapshot).toMatchObject({ state: "stopping", childActive: true });

    const closing = harness.session.close();
    await flush();
    scheduler.runNext();
    child.emit("exit", null, "SIGKILL");
    await expect(closing).resolves.toMatchObject({
      state: "closed",
      childActive: false,
      readersActive: false,
      error: { code: "output-limit" },
    });
    expect(harness.session.drainOutput()).toHaveLength(1);
  });

  it("finalizes a child that ignores both termination signals", async () => {
    const scheduler = new ManualScheduler();
    const harness = createHarness({ scheduler });
    await harness.session.start(command());
    const child = childAt(harness.children);

    const closing = harness.session.close();
    await flush();
    scheduler.runNext();
    scheduler.runNext();

    await expect(closing).resolves.toMatchObject({
      state: "failed",
      childActive: true,
      readersActive: false,
      error: { code: "cleanup-timeout" },
      cleanupPending: true,
      exit: null,
    });
    expect(child.listenerCount("exit")).toBe(1);
    child.emit("exit", null, "SIGKILL");
    await expect(harness.session.waitForExit()).resolves.toMatchObject({
      state: "closed",
      childActive: false,
      readersActive: false,
      exit: { signal: "SIGKILL" },
    });
    expect(child.listenerCount("exit")).toBe(0);
  });

  it("latches an abort signal that is already aborted before construction", async () => {
    const controller = new AbortController();
    controller.abort();
    const children: FakeChild[] = [];
    const session = new ProcessSession({
      spawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      signal: controller.signal,
    });

    await expect(session.start(command())).rejects.toMatchObject({ code: "aborted" });
    expect(session.snapshot).toMatchObject({ aborted: true, state: "idle", generation: 0n });
    expect(children).toHaveLength(0);
  });

  it("latches an abort signal received while idle", async () => {
    const controller = new AbortController();
    const children: FakeChild[] = [];
    const session = new ProcessSession({
      spawn: () => {
        const child = new FakeChild();
        children.push(child);
        return child;
      },
      signal: controller.signal,
    });
    controller.abort();
    await flush();

    await expect(session.start(command())).rejects.toMatchObject({ code: "aborted" });
    expect(session.snapshot).toMatchObject({ aborted: true, state: "idle", generation: 0n });
    expect(children).toHaveLength(0);
  });

  it("rechecks a latched abort before a queued restart launches", async () => {
    const controller = new AbortController();
    const scheduler = new ManualScheduler();
    const first = new FakeChild();
    const second = new FakeChild();
    let index = 0;
    const session = new ProcessSession({
      spawn: () => {
        const child = [first, second][index];
        index += 1;
        return child;
      },
      scheduler,
      signal: controller.signal,
    });
    await session.start(command("first"));
    const restart = session.restart(command("second"));
    await flush();
    controller.abort();
    first.emit("exit", 0, null);

    await expect(restart).rejects.toMatchObject({ code: "aborted" });
    expect(session.snapshot).toMatchObject({
      aborted: true,
      generation: 1n,
      childActive: false,
      state: "exited",
    });
    expect(index).toBe(1);
    expect(second.listenerCount("exit")).toBe(0);
  });
});
