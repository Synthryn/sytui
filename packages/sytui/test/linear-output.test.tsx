import { EventEmitter } from "node:events";
import { createElement as h, type ReactElement, type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Button,
  Dialog,
  DialogTrigger,
  Heading,
  Modal,
  ModalOverlay,
  Text,
} from "../src/components/index.ts";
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
          remote: false,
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

  it.each(["1", "true"])("is on with SYTUI_LINEAR=%s", async (value) => {
    vi.stubEnv("SYTUI_LINEAR", value);
    vi.stubEnv("TERM", "xterm-256color");
    const output = new RecordingOutput(80, 24);
    const handle = run(h(Button, { autoFocus: true }, "Go"), {
      advanced: { input: new TestInputStream(80, 24), output, remote: false },
    });
    await handle.whenIdle();
    expect(output.text).toContain("Go, button\r\n");
    handle.exit();
    await handle.waitUntilExit();
  });

  it("refuses a value of SYTUI_LINEAR it cannot read", async () => {
    vi.stubEnv("SYTUI_LINEAR", "yes");
    const handle = run(h(Button, null, "Go"), {
      advanced: {
        input: new TestInputStream(80, 24),
        output: new TestOutputStream(80, 24),
        remote: false,
      },
    });
    await expect(handle.waitUntilExit()).rejects.toThrow(/SYTUI_LINEAR/u);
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

function Prompt({ reply = "" }: { readonly reply?: string }) {
  const [value, setValue] = useState("");
  const [said, setSaid] = useState(reply);
  const onKeyDown = (event: { key: string }): void => {
    if (event.key === "ArrowUp") setValue("earlier\u001b]0;x\u0007\nprompt");
    if (event.key === "ArrowDown") setSaid("working");
    if (event.key === "Enter") setValue("");
  };
  return h(
    "div",
    null,
    h("div", { role: "log", "aria-label": "Reply" }, said),
    h("input", {
      "aria-label": "Prompt",
      autoFocus: true,
      value,
      onKeyDown,
      onChange: setValue,
    }),
    h("input", { "aria-label": "Token", type: "password" }),
  );
}

describe("linear mode echo", () => {
  const exits: (() => Promise<unknown>)[] = [];
  beforeEach(() => vi.stubEnv("TERM", "xterm-256color"));
  afterEach(async () => {
    await Promise.all(exits.splice(0).map((exit) => exit()));
    vi.unstubAllEnvs();
  });

  async function start(tty = true) {
    const input = new TestInputStream(80, 24);
    const output = new RecordingOutput(80, 24);
    if (!tty) Object.defineProperty(output, "isTTY", { value: false });
    const handle = run(h(Prompt), { linear: true, advanced: { input, output, remote: false } });
    exits.push(async () => {
      handle.exit();
      await handle.waitUntilExit();
    });
    await handle.whenIdle();
    /** What the terminal is written once `keys` are typed and `done` is part of it. */
    const typed = async (keys: string, done: string): Promise<string> => {
      output.text = "";
      input.feed(keys);
      await vi.waitFor(() => expect(output.text).toContain(done));
      await handle.whenIdle();
      return output.text;
    };
    return { output, typed, handle };
  }

  it("shows the focused field's name and then each character as typed", async () => {
    const { output, typed } = await start();
    expect(output.text).toContain("Prompt, textbox\r\nPrompt: ");
    expect(await typed("h", "h")).toBe("h");
    expect(await typed("i", "i")).toBe("i");
    expect(await typed("\u007f", "\b")).toBe("\b \b");
  });

  it("rewrites the line for any other change and filters controls", async () => {
    const { typed } = await start();
    await typed("ab", "ab");
    expect(await typed("\u001b[H\u001b[3~", "b")).toBe("\r\u001b[KPrompt: b");
    expect(await typed("\u001b[A", "prompt")).toBe("\r\u001b[KPrompt: earlier ]0;x  prompt");
  });

  it("starts a new line where the terminal cannot rewrite one", async () => {
    vi.stubEnv("TERM", "dumb");
    const { typed } = await start();
    await typed("ab", "ab");
    expect(await typed("\u001b[H\u001b[3~", "b")).toBe("\r\nPrompt: b");
  });

  it("writes the field's line again only once nothing has been said for a moment", async () => {
    const { typed, output } = await start();
    await typed("ab", "ab");
    expect(await typed("\u001b[B", "working")).toBe("\r\nworking\r\n");
    await vi.waitFor(() => expect(output.text).toBe("\r\nworking\r\nPrompt: ab"), {
      timeout: 3000,
    });
  });

  it("writes the field's line at once when the person types after a spoken line", async () => {
    const { typed } = await start();
    await typed("ab", "ab");
    await typed("\u001b[B", "working");
    expect(await typed("c", "abc")).toBe("Prompt: abc");
  });

  it("does not repeat an unchanged line for a field focus leaves", async () => {
    const { typed } = await start();
    await typed("ab", "ab");
    await typed("\u001b[B", "working");
    expect(await typed("\t", "hidden")).toBe("Token, textbox\r\nToken: hidden\r\n");
  });

  it("ends the line on Enter", async () => {
    const { typed } = await start();
    await typed("ab", "ab");
    expect(await typed("\r", "Prompt: ")).toBe("\r\nPrompt: ");
  });

  it("keeps a password out of the accessibility tree", async () => {
    const view = await mount(
      h("input", { "aria-label": "Token", type: "password", value: "secret", onChange: () => {} }),
    );
    const field = view.accessibility().nodes.find((node) => node.role === "textbox");
    expect(field).toMatchObject({ redacted: true, value: null });
    await unmountAll();
  });

  it("says once that a password is hidden and never shows it or its length", async () => {
    const { typed } = await start();
    expect(await typed("\t", "hidden")).toBe("\r\nToken, textbox\r\nToken: hidden\r\n");
    const frames = await typed("secret\r\u001b[Z", "Prompt: ");
    expect(frames).toBe("Prompt, textbox\r\nPrompt: ");
  });

  it("gives a pipe whole lines, on Enter and when focus leaves", async () => {
    const { output, typed } = await start(false);
    output.text = "";
    expect(await typed("one\r", "one")).toBe("Prompt: one\r\n");
    expect(await typed("two\t", "hidden")).toBe(
      "Prompt: two\r\nToken, textbox\r\nToken: hidden\r\n",
    );
  });
});

const deleteScreen = (body: ReactNode, role: "dialog" | "alertdialog" = "dialog") =>
  h(
    DialogTrigger,
    null,
    h(Button, { autoFocus: true }, "Open"),
    h(
      ModalOverlay,
      null,
      h(
        Modal,
        null,
        h(
          Dialog,
          { role, ...(role === "alertdialog" ? { "aria-describedby": "why" } : {}) },
          h(Heading, { slot: "title" }, "Delete file?"),
          body,
          h(Button, null, "More"),
        ),
      ),
    ),
  );

/** The lines written from opening the dialog with Enter until Escape has closed it. */
async function openAndClose(screen: ReactElement): Promise<string[]> {
  const input = new TestInputStream(80, 24);
  const output = new RecordingOutput(80, 24);
  const handle = run(screen, { linear: true, advanced: { input, output } });
  await handle.whenIdle();
  output.text = "";
  input.feed("\r");
  await vi.waitFor(() => expect(output.text).toContain("More, button"));
  input.feed("\u001b");
  await vi.waitFor(() => expect(output.text).toContain("Open, button"));
  await handle.whenIdle();
  handle.exit();
  await handle.waitUntilExit();
  return output.text.split("\r\n").filter((line) => line !== "" && !line.startsWith("\u001b"));
}

describe("linear mode dialogs", () => {
  beforeEach(() => vi.stubEnv("TERM", "xterm-256color"));
  afterEach(() => vi.unstubAllEnvs());

  it("says a dialog's name and text once, then the control, then where focus returns", async () => {
    const body = h(
      "div",
      null,
      h("p", null, "It cannot be ", h("strong", null, "undone"), "."),
      h(Text, { slot: "description" }, "The copy stays."),
    );
    expect(await openAndClose(deleteScreen(body))).toEqual([
      "Delete file?, dialog",
      "It cannot be undone. The copy stays.",
      "More, button",
      "Open, button",
    ]);
  });

  it("says the description a dialog names in place of its whole text", async () => {
    const body = h("div", null, h("p", { id: "why" }, "This removes it."), h("p", null, "Details"));
    expect(await openAndClose(deleteScreen(body, "alertdialog"))).toEqual([
      "Delete file?, alertdialog",
      "This removes it.",
      "More, button",
      "Open, button",
    ]);
  });

  it("leaves a live region to be said as one, and keeps a section's heading", async () => {
    const body = h(
      "div",
      null,
      h("div", { role: "alert" }, "Session expired"),
      h("div", { role: "status" }, "3 tries left"),
      h(
        "section",
        { "aria-labelledby": "zone" },
        h("h3", { id: "zone" }, "Danger zone"),
        h("p", null, "Body text"),
      ),
      h("p", { id: "name" }, "Your name"),
      h("input", { "aria-labelledby": "name", disabled: true }),
    );
    expect(await openAndClose(deleteScreen(body))).toEqual(
      expect.arrayContaining(["Danger zone Body text"]),
    );
  });
});
