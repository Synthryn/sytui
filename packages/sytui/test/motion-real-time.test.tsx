import { createElement as h, type ReactElement } from "react";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDirectAppAssembly } from "../src/direct-app-assembly.ts";
import { createSourceApp } from "../src/host-app.ts";
import { observedHeadlessNativeSession } from "../src/native-public-bridge.ts";
import { TestInputStream, TestOutputStream } from "../src/testing-streams.ts";
import { createUser } from "../src/testing-user.ts";

// Unlike `render()` this never freezes the motion clock: frames come only from the native motion
// wake, as in a real terminal. The first cell's SGR parameters are the colour sample.

let written = "";
const ESC = String.fromCharCode(27);
const FIRST_CELL = new RegExp(`${ESC}\\[1;1H${ESC}\\[([0-9;]*)m`, "gu");
const decoder = new TextDecoder();

/** Every distinct style the first cell was painted with since the previous call. */
function paints(): string[] {
  const seen = [...written.matchAll(FIRST_CELL)].map((match) => match[1] ?? "");
  written = "";
  return [...new Set(seen)];
}

const scene = (classes: string): ReactElement =>
  h(
    "view",
    { className: "w-[640px] h-[384px] bg-zinc-800 text-zinc-400" },
    h(
      "view",
      { className: `w-[160px] h-[64px] ${classes}`, role: "region", "aria-label": "probe" },
      h("text", {}, "x"),
    ),
  );

async function realTime(
  classes: string,
  body: (control: { readonly hover: () => Promise<void> }) => Promise<void>,
): Promise<void> {
  const input = new TestInputStream(80, 24);
  const output = new TestOutputStream(80, 24);
  const assembly = createDirectAppAssembly({});
  await assembly.ready;
  assembly.render(scene(classes));
  const app = createSourceApp({
    advanced: {
      nativeSession: observedHeadlessNativeSession(() => undefined),
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      output,
      resourceProfile: {
        profileId: "sytui-testing",
        revision: "0.1" as const,
        outputBytes: 1_048_576,
        terminalOperations: 4_096,
        writeBoundaries: 4_096,
      },
    },
    actions: assembly.actionRegistry,
    source: assembly.source,
  });
  const running = app.run();
  running.catch(() => undefined);
  try {
    while (input.listenerCount("data") === 0) await sleep(5);
    await app.whenIdle();
    const user = createUser(
      input,
      output,
      () => app.whenIdle(),
      async () => void (await app.invalidate()),
      {
        advanceClock: () => undefined,
        frame: () => Promise.resolve(),
      },
    );
    await body({
      hover: () => user.pointer({ column: 1, row: 1, action: "move" }),
    });
  } finally {
    assembly.unmount();
    await app.close();
    await running;
  }
}

describe("native motion in real time", () => {
  beforeEach(() => {
    written = "";
    vi.spyOn(TestOutputStream.prototype, "write").mockImplementation((...args: unknown[]) => {
      const [bytes] = args;
      if (typeof bytes === "string") written += bytes;
      else if (bytes instanceof Uint8Array) written += decoder.decode(bytes);
      return true;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps painting animate-pulse frames without any advanceTime", async () => {
    await realTime("bg-red-500 animate-pulse", async () => {
      paints();
      await sleep(600);
      expect(paints().length).toBeGreaterThan(2);
    });
  });

  it("runs a hover colour transition through intermediate colours, then schedules nothing", async () => {
    await realTime(
      "bg-red-500 hover:bg-blue-500 transition-colors duration-200 ease-linear",
      async ({ hover }) => {
        paints();
        await hover();
        await sleep(600);
        // The hover colour alone is one paint; a real-time run adds in-between steps.
        expect(paints().length).toBeGreaterThan(2);
        await sleep(300);
        expect(written).toBe("");
      },
    );
  });
});
