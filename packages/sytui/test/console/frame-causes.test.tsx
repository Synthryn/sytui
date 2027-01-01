import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, startTransition, useState, type ReactElement } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { FrameRecord } from "../../src/console/schema.ts";
import { createTimingSource } from "../../src/console/timing.ts";
import { FrameProfiler, resolveProfile, type ResolvedProfile } from "../../src/profile/index.ts";
import { framesIn, timedApp, type TimedApp } from "./timed-app.ts";

const ENTER = "\r";
const nodeHandle = (node: bigint) => ({ session: 1n, node, generation: 1n });
const CLICK = "\u001b[<0;2;1M\u001b[<0;2;1m";

/** The clock of the profiler: it moves only where a test says so. */
let now = 0;
let show: (text: string) => void = () => undefined;
let onKey: (key: string) => void = () => undefined;
let onClick: () => void = () => undefined;

function Page(): ReactElement {
  const [text, setText] = useState("Pay");
  show = setText;
  return (
    <button onClick={() => onClick()} onKeyDown={(event) => onKey(event.key)}>
      {text}
    </button>
  );
}

function Notice(): ReactElement {
  const [isOpen, setOpen] = useState(true);
  return (
    <button onClick={() => setOpen(false)} key={String(isOpen)}>
      {isOpen ? "Close" : "Gone"}
    </button>
  );
}

/** What it took of the injected clock; what React measures itself is real and far under 50 ms. */
const causes = (frames: readonly FrameRecord[]): (readonly [string, number])[] =>
  frames.map(({ cause, jsMs }) => [cause, Math.floor(jsMs / 50) * 50]);

async function started(own: ResolvedProfile | null = null, page = <Page />): Promise<TimedApp> {
  return timedApp(page, own, createTimingSource({ now: () => now }));
}

/** The frames after the first that changed something. */
async function changed(app: TimedApp): Promise<FrameRecord[]> {
  return framesIn(await app.settled())
    .slice(1)
    .filter(({ ops }) => ops > 0);
}

describe("the input a frame is drawn for", () => {
  beforeEach(() => {
    now = 1000;
    onKey = () => undefined;
    onClick = () => undefined;
  });

  it("is the click, not keys seconds before it whose handler threw", async () => {
    const app = await started();
    onKey = () => {
      throw new Error("no such order");
    };
    onClick = () => {
      now += 100;
      show("Paid");
    };
    await app.type("x");
    now += 1000;
    await app.type("y");
    now += 4000;
    await app.type(CLICK);
    expect(causes(await changed(app))).toEqual([["pointer", 100]]);
  });

  it("is not a key that changed nothing", async () => {
    const app = await started();
    await app.type("x");
    now += 4000;
    show("Later");
    expect(causes(await changed(app))).toEqual([["state", 0]]);
  });

  it("is not a handler that failed on the press of a button, whose own frame is empty", async () => {
    const app = await started();
    onClick = () => {
      throw new Error("no such order");
    };
    await app.type("\u001b[A");
    const [, , pressed] = framesIn(await app.type(ENTER));
    expect(pressed).toMatchObject({ cause: "key", ops: 0 });
    now += 4000;
    show("Later");
    expect(causes(await changed(app))).toEqual([["state", 0]]);
  });

  it("is the first of two keys drawn in one frame", async () => {
    const app = await started();
    const typed: string[] = [];
    onKey = (key) => {
      now += 100;
      typed.push(key);
      show(typed.join(""));
    };
    await app.type("\u001b[A\u001b[B");
    expect(typed).toHaveLength(2);
    expect(causes(await changed(app))).toEqual([["key", 200]]);
  });

  it("is not a key before those that changed nothing in the same read", async () => {
    const app = await started();
    // The first key after the start shows where the focus is, which is a frame of its own.
    await app.type("\u001b[A");
    const acts = [() => undefined, () => show("Down")];
    onKey = () => {
      now += 100;
      acts.shift()?.();
    };
    await app.type("\u001b[A\u001b[B");
    expect(causes(await changed(app))).toEqual([["key", 100]]);
  });

  it("is none for state set after the handler waited", async () => {
    const app = await started();
    const answer = Promise.withResolvers<void>();
    onKey = () => {
      void (async () => {
        await answer.promise;
        show("Answered");
      })();
    };
    await app.type("x");
    now += 4000;
    answer.resolve();
    expect(causes(await changed(app))).toEqual([["state", 0]]);
  });

  it("is the key whose transition React draws in a later frame", async () => {
    const app = await started();
    onKey = () => {
      now += 100;
      startTransition(() => show("Moved"));
    };
    await app.type("x");
    const frames = framesIn(await app.settled()).slice(1);
    expect(frames.length).toBeGreaterThan(1);
    expect(causes(await changed(app))).toEqual([["key", 100]]);

    now += 4000;
    show("Later");
    expect(causes(await changed(app)).at(-1)).toEqual(["state", 0]);
  });

  it("is over when only the frame of an inspector came after it", () => {
    const profile = createTimingSource({ now: () => now }).profile(null);
    const causesSeen: string[] = [];
    const profiler = new FrameProfiler({
      ...profile,
      observer: {
        targetOf: () => null,
        handling: () => undefined,
        handled: () => undefined,
        applied: () => undefined,
        published: ({ trigger, startedAt }) => void causesSeen.push(`${trigger} ${startedAt}`),
      },
      inspector: {
        element: <Page />,
        input: {
          preRouteEvent: () => false,
          preRouteRecord: () => false,
          preRouteKey: () => false,
        },
        owns: () => true,
      },
    });
    profiler.handling("key", undefined, null);
    profiler.requested();
    profiler.handled(false);
    profiler.renderBegin();
    profiler.renderEnd();
    profiler.published([{ kind: "remove", parent: nodeHandle(1n), child: nodeHandle(2n) }], 0);
    now += 4000;
    profiler.renderBegin();
    profiler.renderEnd();
    profiler.published([], 0);
    expect(causesSeen).toEqual(["state 5000"]);
  });

  it("is the key of a frame that only restyles the focused element", async () => {
    const app = await started(
      null,
      createElement("view", {
        tabIndex: 0,
        className: "h-full w-full focus-visible:bg-red-500",
        onKeyDown: (event: { preventDefault: () => void }) => event.preventDefault(),
      }),
    );
    expect(framesIn(await app.type("\u001b[A")).at(-1)).toMatchObject({ frame: 2, cause: "key" });
  });

  it("leaves the app's own profile with the same cause and time", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-causes-"));
    onTestFinished(() => rmSync(directory, { recursive: true }));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    onTestFinished(() => stderr.mockRestore());
    const file = join(directory, "own.jsonl");
    const app = await started(resolveProfile({ file }, undefined));
    await app.type("x");
    now += 4000;
    show("Later");
    await app.settled();
    await app.close();
    app.finish();
    const log = readFileSync(file, "utf8");
    expect(log).toMatch(/"frame":2,.*"trigger":"state"/u);
    const slowest = /"frame_max_ms":([\d.]+)/u.exec(log)?.[1];
    expect(Number(slowest)).toBeLessThan(1000);
  });
});

describe("the target of a frame", () => {
  beforeEach(() => {
    now = 1000;
    onKey = () => undefined;
    onClick = () => undefined;
  });

  it("is the element the key or the click went to, as it was named before", async () => {
    const app = await started();
    onKey = () => show("Typed");
    onClick = () => show("Clicked");
    await app.type("x");
    await app.type(CLICK);
    show("Later");
    const targets = (await changed(app)).map(({ target }) => target);
    expect(targets).toEqual([
      { id: targets[0]?.id, name: "Pay" },
      { id: targets[0]?.id, name: "Typed" },
      null,
    ]);
    expect(targets[0]?.id).toMatch(/^\d+$/u);
  });

  it("is still named when the click takes the element away", async () => {
    const app = await started(null, <Notice />);
    await app.type(CLICK);
    expect((await changed(app)).at(-1)?.target?.name).toBe("Close");
  });

  it("never holds what was typed", async () => {
    const app = await started(null, createElement("input", { defaultValue: "" }));
    await app.type("secret");
    await app.type("more");
    const frames = await changed(app);
    expect(frames.at(-1)?.target?.id).toMatch(/^\d+$/u);
    expect(JSON.stringify(frames)).not.toMatch(/secret|more/u);
  });
});
