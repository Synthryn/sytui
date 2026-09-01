import { EventEmitter } from "node:events";

import { describe, expect, it } from "vitest";

import {
  ProcessSession,
  type ProcessSessionChild,
  type ProcessSessionCommand,
  type ProcessSessionReadable,
  type ProcessSessionScheduler,
  type ProcessSessionTimer,
  type ProcessSessionWritable,
} from "../src/process-session.ts";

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
  killed = false;

  kill(signal?: "SIGTERM" | "SIGKILL"): boolean {
    this.kills.push(signal ?? "SIGTERM");
    this.killed = true;
    return true;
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

function childAt(children: readonly FakeChild[], index = 0): FakeChild {
  return children[index];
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
    expect(child.stdout.destroyed).toBe(true);
    expect(child.stderr.destroyed).toBe(true);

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
      state: "closed",
      childActive: false,
      readersActive: false,
      error: { code: "cleanup-timeout" },
      exit: { signal: "SIGKILL" },
    });
    expect(child.listenerCount("exit")).toBe(0);
  });
});
