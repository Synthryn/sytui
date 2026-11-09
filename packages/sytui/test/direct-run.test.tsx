/** @jsxImportSource @sytui/react */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { createElement, useState, type ReactElement } from "react";
import { Button, Input } from "@sytui/react";
import { TextInputController } from "@sytui/controllers";
import { decodeSliceMutationCommit, type SliceMutation } from "@sytui/jsx";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDirectAppAssembly } from "../src/direct-app-assembly.ts";
import { createSourceApp } from "../src/host-app.ts";
import { createHostedApp } from "../src/react-app.ts";
import type { SytuiRenderRoot } from "../src/facade-types.ts";
import {
  appOptions,
  stripAnsiCsi,
  TestInput,
  TestOutput,
  waitForFrames,
  waitForInput,
} from "./public-facade-fixtures.tsx";

const directories: string[] = [];

function logFile(): string {
  const directory = mkdtempSync(join(tmpdir(), "sytui-direct-run-"));
  directories.push(directory);
  const path = join(directory, "events.jsonl");
  vi.stubEnv("SYTUI_LOG", `trace,file=${path}`);
  return path;
}

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return createElement(
    "view",
    { onPress: () => setCount(count + 1), className: "p-1" },
    createElement("text", null, `count ${count}`),
  );
}

function Field(): ReactElement {
  const [value, setValue] = useState("");
  return createElement(
    "view",
    null,
    createElement("input", { value, placeholder: "type", onChange: setValue }),
  );
}

function screen(output: TestOutput): string {
  return stripAnsiCsi(new TextDecoder().decode(Uint8Array.from(output.bytes)));
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 8; turn += 1) await setImmediate();
}

/** A hosted app on the direct path whose every frame's native mutations are recorded. */
function recordedApp(element: ReactElement, input: TestInput, output: TestOutput) {
  const assembly = createDirectAppAssembly({});
  const batches: SliceMutation[][] = [];
  const direct = assembly.source.direct;
  if (direct === undefined) throw new Error("the assembly has no direct host");
  const renderRoot: SytuiRenderRoot = (root, context) => {
    const frame = direct.renderRoot(root, context);
    if (frame.direct !== undefined) {
      batches.push([...decodeSliceMutationCommit(frame.direct.encoded).operations]);
    }
    return frame;
  };
  const source = { ...assembly.source, direct: { ...direct, renderRoot } };
  const app = createSourceApp({
    ...appOptions(input, output),
    actions: assembly.actionRegistry,
    source,
  });
  assembly.render(element);
  return { app, batches };
}

describe("direct run", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });

  it("renders a counter and re-renders it with a one-op text update after Enter", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const { app, batches } = recordedApp(createElement(Counter), input, output);
    try {
      await app.start();
      await waitForInput(input);
      expect(screen(output)).toContain("count 0");
      const frames = app.snapshot.framesWritten;
      const before = batches.length;
      input.emit("data", "\r");
      await waitForFrames(app, frames + 1);
      await settle();
      const updates = batches
        .slice(before)
        .map((batch) => batch.filter((op) => op.kind !== "commit"))
        .filter((ops) => ops.length > 0);
      expect(updates).toHaveLength(1);
      expect(updates[0]).toEqual([expect.objectContaining({ kind: "set-text", text: "count 1" })]);
    } finally {
      await app.close();
    }
  });

  it("writes one startup frame when initial focus lands on a bound input and a styled button", async () => {
    const output = new TestOutput();
    const controller = new TextInputController({ value: "draft" });
    const app = createHostedApp({
      ...appOptions(new TestInput(), output),
      element: createElement(
        "view",
        null,
        <Input id={1n} controller={controller} label="message" />,
        <Button id={2n} label="go" />,
      ),
    });
    try {
      const started = await app.start();
      await app.whenIdle();
      expect(started.framesWritten).toBe(1);
      expect(app.snapshot.framesWritten).toBe(1);
      expect(controller.snapshot.focused).toBe(true);
    } finally {
      await app.close();
    }
  });

  it("renders a catalogue Button beside intrinsic views and fires its onAction", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const actions: string[] = [];
    const app = createHostedApp({
      ...appOptions(input, output),
      element: createElement(
        "view",
        null,
        createElement("text", null, "intrinsic row"),
        <Button label="Save it" onAction={() => void actions.push("save")} />,
      ),
    });
    try {
      await app.start();
      await waitForInput(input);
      expect(screen(output)).toContain("intrinsic row");
      expect(screen(output)).toContain("Save it");
      input.emit("data", "\r");
      await settle();
      expect(actions).toEqual(["save"]);
    } finally {
      await app.close();
    }
  });

  it("logs one warning for an unsupported class token and renders the rest", async () => {
    const path = logFile();
    const output = new TestOutput();
    const app = createHostedApp({
      ...appOptions(new TestInput(), output),
      element: createElement(
        "view",
        { className: "p-1 unknown-class" },
        createElement("text", null, "still renders"),
      ),
    });
    try {
      await app.start();
      await app.invalidate();
      const warnings = readFileSync(path, "utf8")
        .trim()
        .split("\n")
        .filter((line) => line.includes("sytui.style.unsupported"));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("unknown-class");
      expect(screen(output)).toContain("still renders");
    } finally {
      await app.close();
    }
  });

  it("types into a controlled input", async () => {
    const input = new TestInput();
    const output = new TestOutput();
    const { app, batches } = recordedApp(createElement(Field), input, output);
    try {
      await app.start();
      await waitForInput(input);
      input.emit("data", "h");
      input.emit("data", "i");
      await app.whenIdle();
      expect(batches.flat()).toContainEqual(
        expect.objectContaining({ kind: "set-text", text: "hi" }),
      );
    } finally {
      await app.close();
    }
  });

  it("re-lowers a catalogue input when its controller changes without a React update", async () => {
    const controller = new TextInputController();
    const output = new TestOutput();
    const app = createHostedApp({
      ...appOptions(new TestInput(), output),
      element: <Input controller={controller} label="Message" />,
    });
    try {
      await app.start();
      const frames = app.snapshot.framesWritten;
      expect(
        controller.dispatch({ kind: "command", commandId: "input.insert", text: "external" }).ok,
      ).toBe(true);
      await app.whenIdle();
      expect(app.snapshot.framesWritten).toBeGreaterThan(frames);
      expect(screen(output)).toContain("external");
    } finally {
      await app.close();
    }
  });
});
