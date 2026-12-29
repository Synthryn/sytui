import { EventEmitter } from "node:events";
import { createElement as h, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../src/components/button/button.ts";
import { frameSpeaker } from "../src/linear-output.ts";
import { run } from "../src/react-app.ts";
import { TestInputStream, TestOutputStream } from "../src/testing-streams.ts";
import { mount, unmountAll } from "./components/support.ts";

function Status() {
  const [text, setText] = useState("saved");
  return h(
    "div",
    null,
    h("div", { role: "log", "aria-label": "Reply" }, text),
    h(Button, { onPress: () => setText((value) => `${value} twice`) }, "Again"),
  );
}

describe("linear mode lines", () => {
  afterEach(unmountAll);

  it("speaks focus and only the text a live region gained", async () => {
    const lines: string[] = [];
    const view = await mount(h(Status));
    const speak = frameSpeaker((line) => lines.push(line));
    const frame = () => ({
      revision: "1",
      columns: 80,
      rows: 24,
      focusedNodeId: view.accessibility().focusedNodeId,
      hoveredNodeId: null,
      accessibility: view.accessibility(),
      nodes: [],
    });
    speak(frame());
    await view.user.keyboard("{Tab}");
    speak(frame());
    await view.user.keyboard("{Enter}");
    speak(frame());
    await view.user.keyboard("{Enter}");
    speak(frame());
    expect(lines.slice(-2)).toEqual(["saved twice", "twice"]);
  });
});

class RecordingOutput extends TestOutputStream {
  text = "";

  override write(...arguments_: unknown[]): boolean {
    this.text += String(arguments_[0]);
    return super.write(...arguments_);
  }
}

const statusScreen = (color: string) =>
  h(
    "div",
    { className: color },
    h("div", { role: "status" }, "working"),
    h("div", { role: "log", "aria-label": "Reply" }, "hello"),
  );

describe("linear mode run", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("holds raw mode and bracketed paste while it runs, so Enter reads as Enter", async () => {
    vi.stubEnv("TERM", "xterm-256color");
    const input = new TestInputStream(80, 24);
    const output = new RecordingOutput(80, 24);
    const keys: string[] = [];
    const signals = new EventEmitter();
    const handle = run(
      h("input", { autoFocus: true, onKeyDown: (event: { key: string }) => keys.push(event.key) }),
      {
        linear: true,
        advanced: {
          input,
          output,
          interrupts: {
            jobControl: true,
            jobControlSource: signals,
            jobControlStop: () => undefined,
          },
        },
      },
    );
    await handle.whenIdle();
    expect(input.isRaw).toBe(true);
    expect(output.text).toContain("\u001b[?2004h");
    input.feed("a");
    input.feed("\r");
    await vi.waitFor(() => expect(keys).toEqual(["a", "Enter"]));
    signals.emit("SIGTSTP");
    expect(input.isRaw).toBe(false);
    signals.emit("SIGCONT");
    expect(input.isRaw).toBe(true);
    handle.exit();
    await handle.waitUntilExit();
    expect(input.isRaw).toBe(false);
    expect(output.text.lastIndexOf("\u001b[?2004l")).toBeGreaterThan(
      output.text.lastIndexOf("\u001b[?2004h"),
    );
  });

  it("lists no live text again for a frame that only repaints", async () => {
    const frames: { fullResync: boolean; live: number }[] = [];
    const handle = run(statusScreen("text-red-500"), {
      linear: true,
      advanced: { input: new TestInputStream(80, 24), output: new TestOutputStream(80, 24) },
      onFrameAccessibility: ({ accessibility }) =>
        frames.push({
          fullResync: accessibility.fullResync,
          live: accessibility.liveUpdates.length,
        }),
    });
    await handle.whenIdle();
    frames.length = 0;
    handle.rerender(statusScreen("text-blue-500"));
    await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0));
    await handle.whenIdle();
    expect(frames).toEqual(frames.map(() => ({ fullResync: false, live: 0 })));
    handle.exit();
    await handle.waitUntilExit();
  });
});
