import { createElement, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type {
  DirectInputCutEvent,
  DirectKeyEvent,
  DirectPasteEvent,
} from "../src/direct-event-types.ts";
import type { InputEvent } from "../src/host/index.ts";
import { normalizePaste } from "../src/paste-text.ts";
import { useAction, useApp } from "../src/index.ts";
import { createHostedApp, run } from "../src/react-app.ts";
import { createFixture, h } from "./direct-events-helpers.ts";
import { appOptions, TestInput, TestOutput, waitForInput } from "./public-facade-fixtures.ts";

/** Renders one focused input and routes parser records to it the way the facade does. */
async function mount(
  props: Record<string, unknown>,
  options: { notify?: (message: string) => void } = {},
) {
  const fixture = createFixture(options);
  fixture.render(h("view", null, h("input", { id: "in", ...props })));
  await fixture.key("Tab");
  const send = (event: InputEvent): boolean =>
    fixture.events.preRouteRecord({
      sequence: "1",
      routeGeneration: "native-1",
      event,
      target: null,
    });
  const paste = (text: string): boolean =>
    send({ type: "paste", routeGeneration: "native-1", text });
  return { send, paste };
}

const preventCutNotice = (event: DirectInputCutEvent): void => event.preventDefault();

describe("normalizePaste", () => {
  it("cleans hostile text", () => {
    expect(normalizePaste("line one\r\nline two\rthree\ttabbed", false)).toBe(
      "line one\nline two\nthree\ttabbed",
    );
    expect(normalizePaste("safe\u001b[31mred\u001b]0;title\u0007end", false)).toBe(
      "safe[31mred]0;titleend",
    );
    expect(normalizePaste("a\u0000b\u007fc\u009bd", false)).toBe("abcd");
    expect(normalizePaste("x\u001b[201~rm -rf /\r", false)).toBe("xrm -rf /\n");
    expect(normalizePaste("é 👨‍👩‍👧 é 中文", false)).toBe("é 👨‍👩‍👧 é 中文");
    expect(normalizePaste("two\r\nlines\n", true)).toBe("two lines");
  });
});

describe("pasting into an input", () => {
  it("gives the handler the whole text, and never submits on a pasted newline", async () => {
    const onPaste = vi.fn<(value: unknown) => void>();
    const onSubmit = vi.fn<(value: unknown) => void>();
    const onChange = vi.fn<(value: unknown) => void>();
    const { paste } = await mount({ onPaste, onSubmit, onChange });
    paste("rm -rf /\r\n");

    expect(onPaste.mock.calls[0]?.[0]).toMatchObject({ text: "rm -rf /" });
    expect(onChange.mock.calls.at(-1)?.[0]).toBe("rm -rf /");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("lets the handler take the paste over", async () => {
    const big = "a".repeat(3 << 20);
    let seen = 0;
    const onChange = vi.fn<(value: unknown) => void>();
    const onInputCut = vi.fn<(value: unknown) => void>();
    const { paste } = await mount({
      onChange,
      onInputCut,
      onPaste: (event: DirectPasteEvent) => {
        seen = event.text.length;
        event.preventDefault();
      },
    });
    paste(big);
    expect(seen).toBe(big.length);
    expect(onChange).not.toHaveBeenCalled();
    expect(onInputCut).not.toHaveBeenCalled();
  });

  it("keeps raw bytes when the field opts out", async () => {
    const onChange = vi.fn<(value: unknown) => void>();
    const { paste } = await mount({ multiline: true, rawPaste: true, onChange });
    paste("a\r\nb");

    expect(onChange.mock.calls.at(-1)?.[0]).toBe("a\r\nb");
  });

  it("says how much was cut and shows the default notice", async () => {
    const notify = vi.fn<(message: string) => void>();
    const onInputCut = vi.fn<(event: DirectInputCutEvent) => void>();
    const { paste } = await mount({ onInputCut }, { notify });
    paste("é".repeat(10_000));
    expect(onInputCut.mock.calls[0]?.[0]).toMatchObject({
      droppedBytes: 3616,
      limitBytes: 16_384,
    });
    expect(notify).toHaveBeenCalledOnce();
  });

  it("keeps quiet when the cut event is prevented", async () => {
    const notify = vi.fn<(message: string) => void>();
    const { paste } = await mount({ onInputCut: preventCutNotice }, { notify });
    paste("é".repeat(10_000));
    expect(notify).not.toHaveBeenCalled();
  });

  it("reports a paste the parser refused", async () => {
    const notify = vi.fn<(value: unknown) => void>();
    const onInputCut = vi.fn<(value: unknown) => void>();
    const { send } = await mount({ onInputCut }, { notify });
    const error: InputEvent = {
      routeGeneration: "native-1",
      type: "error",
      code: "SYTUI_INPUT_LIMIT_EXCEEDED",
      class: "resource-limit",
      terminalOutcome: "rejected",
      retryability: "never",
      expected: ["bounded paste payload"],
      received: ["paste of 5242880 bytes exceeds the 4194304 byte limit"],
      remedy: "discard the paste and retry with a smaller payload",
    };
    expect(send(error)).toBe(true);
    expect(onInputCut.mock.calls[0]?.[0]).toMatchObject({
      droppedBytes: 5_242_880,
      limitBytes: 4_194_304,
    });
    expect(notify).toHaveBeenCalledWith(expect.stringContaining("4194304"));
  });
});

/** Sends a paste in small reads, as a terminal does: one read larger than the stdin queue fails. */
async function typePaste(stdin: TestInput, length: number): Promise<void> {
  const bytes = Buffer.from(`\u001b[200~${"a".repeat(length)}\u001b[201~`);
  for (let start = 0; start < bytes.byteLength; start += 65_536) {
    stdin.emit("data", bytes.subarray(start, start + 65_536));
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe("a paste through the native session", () => {
  it("delivers 3 MiB to the input and names the limit for 5 MiB", async () => {
    const stdin = new TestInput();
    const lengths: number[] = [];
    const cuts: number[][] = [];
    const app = createHostedApp({
      ...appOptions(stdin, new TestOutput()),
      element: createElement("input", {
        autoFocus: true,
        onPaste: (event: DirectPasteEvent) => {
          lengths.push(event.text.length);
          event.preventDefault();
        },
        onInputCut: (event: DirectInputCutEvent) => {
          cuts.push([event.droppedBytes, event.limitBytes]);
        },
      }),
    });
    await app.start();
    await app.whenIdle();
    await typePaste(stdin, 3 << 20);
    await vi.waitFor(() => expect(lengths).toEqual([3 << 20]), { timeout: 10_000 });
    await typePaste(stdin, 5 << 20);
    await vi.waitFor(() => expect(cuts).toEqual([[5 << 20, 4 << 20]]), { timeout: 10_000 });
    await app.close();
  });

  it.each([
    ["typed", "", "", "text"],
    ["pasted", "\u001b[200~", "\u001b[201~", "paste"],
  ])(
    "takes a long %s text that waited in one pass, between the keys around it",
    async (_, start, end, type) => {
      const stdin = new TestInput();
      const stdout = new TestOutput();
      const changes: string[] = [];
      const reads: string[][] = [];
      const Field = () => {
        const [value, setValue] = useState("");
        const onChange = (next: string): void => {
          changes.push(next);
          setValue(next);
        };
        return createElement("input", { autoFocus: true, value, onChange });
      };
      const onRead = (receipt: { readonly events: readonly { readonly type: string }[] }): void => {
        reads.push(receipt.events.map((event) => event.type));
      };
      const handle = run(createElement(Field), {
        advanced: { ...appOptions(stdin, stdout).advanced, onRead },
      });
      await handle.whenIdle();
      await waitForInput(stdin);
      const before = stdout.bytes.length;
      // All in one turn, so that everything behind the first key waits.
      stdin.emit("data", Buffer.from("\u001b[D"));
      stdin.emit("data", Buffer.from(start));
      for (let index = 0; index < 8; index += 1) stdin.emit("data", Buffer.from("x".repeat(1_000)));
      stdin.emit("data", Buffer.from(end));
      stdin.emit("data", Buffer.from("\u001b[F"));
      stdin.emit("data", Buffer.from("\u0003"));
      expect((await handle.waitUntilExit()).signal).toBe("interrupt");
      expect(reads).toEqual([["key"], [type, "key", "key"]]);
      expect(changes).toEqual(["x".repeat(8_000)]);
      const drawn = Buffer.from(stdout.bytes.slice(before)).toString("latin1");
      expect(drawn.split("\u001b[?2026h").length - 1).toBeLessThanOrEqual(1);
    },
  );

  it("gives an app its own Ctrl+C once, behind all the text that waited before it", async () => {
    const stdin = new TestInput();
    const stdout = new TestOutput();
    const seen: string[] = [];
    let kept = "";
    const onKeyDown = (event: DirectKeyEvent): void => void seen.push(event.shortcutKey);
    const Field = () => {
      const [value, setValue] = useState("");
      kept = value;
      return createElement("input", { autoFocus: true, value, onChange: setValue, onKeyDown });
    };
    const handle = run(createElement(Field), {
      advanced: { ...appOptions(stdin, stdout).advanced, interrupts: { enabled: false } },
    });
    await handle.whenIdle();
    await waitForInput(stdin);
    const typed = Array.from({ length: 6_000 }, (_, index) => String(index % 10)).join("");
    for (let at = 0; at < typed.length; at += 1_000) {
      stdin.emit("data", Buffer.from(typed.slice(at, at + 1_000)));
    }
    stdin.emit("data", Buffer.from("\u0003"));
    stdin.emit("data", Buffer.from("z"));
    await vi.waitFor(() => expect(kept).toHaveLength(typed.length + 1), { timeout: 10_000 });
    expect(kept).toBe(`${typed}z`);
    expect(seen.join("")).toBe(`${typed}cz`);
    handle.exit();
    await handle.waitUntilExit();
  });

  it("keeps a Ctrl+C byte inside a marked paste as text", async () => {
    const stdin = new TestInput();
    const stdout = new TestOutput();
    const pasted: string[] = [];
    let ended = false;
    const onPaste = (event: DirectPasteEvent): void => {
      pasted.push(event.text);
    };
    const handle = run(createElement("input", { autoFocus: true, rawPaste: true, onPaste }), {
      advanced: { ...appOptions(stdin, stdout).advanced },
    });
    void handle.waitUntilExit().then(() => (ended = true));
    await handle.whenIdle();
    await waitForInput(stdin);
    for (const chunk of ["\u001b[200~ab", "\u0003", "cd\u001b[201~"]) {
      stdin.emit("data", Buffer.from(chunk));
    }
    await vi.waitFor(() => expect(pasted).toEqual(["ab\u0003cd"]));
    await handle.whenIdle();
    expect(ended).toBe(false);
    handle.exit();
    await handle.waitUntilExit();
  });
});

const LONG = "0123456789".repeat(300);
const digitsOnly = (event: DirectKeyEvent): void => {
  if (!/[0-4]/u.test(event.key)) event.preventDefault();
};

/** A controlled field, and the text of its changes and the keys its parent was given. */
async function typedField(listens: boolean, props: Record<string, unknown> = {}) {
  const stdin = new TestInput();
  const seen: string[] = [];
  const changes: string[] = [];
  const onKeyDown = (event: DirectKeyEvent): void => void seen.push(event.key);
  const parent = listens ? { onKeyDown } : null;
  const Field = () => {
    const [value, setValue] = useState("");
    const onChange = (next: string): void => {
      changes.push(next);
      setValue(next);
    };
    const input = createElement("input", { autoFocus: true, value, onChange, ...props });
    return createElement("view", parent, input);
  };
  const handle = run(createElement(Field), {
    advanced: { ...appOptions(stdin, new TestOutput()).advanced },
  });
  await handle.whenIdle();
  await waitForInput(stdin);
  const send = async (text: string): Promise<void> => {
    stdin.emit("data", Buffer.from(text));
    await handle.whenIdle();
  };
  const close = async (): Promise<void> => {
    handle.exit();
    await handle.waitUntilExit();
  };
  return { send, close, seen, changes };
}

describe("text without marks into a field", () => {
  it.each([
    ["nobody else", false, ""],
    ["a key handler too", true, `${LONG}Entertail`],
  ])("is one change up to a line break, for %s", async (_, listens, keys) => {
    const pasted: string[] = [];
    const onPaste = (event: DirectPasteEvent): void => void pasted.push(event.text);
    const { send, close, seen, changes } = await typedField(listens, { onPaste });
    await send(`${LONG}\rtail`);
    expect(changes).toEqual([LONG, `${LONG}tail`]);
    expect(seen.join("")).toBe(keys);
    expect(pasted).toEqual([]);
    await close();
  });

  it.each([false, true])("stops at maxLength (key handler: %s)", async (listens) => {
    const { send, close, changes } = await typedField(listens, { maxLength: 12 });
    await send(LONG);
    expect(changes).toEqual([LONG.slice(0, 12)]);
    await close();
  });

  it.each([false, true])(
    "replaces a selection and is undone in one step (key handler: %s)",
    async (listens) => {
      const { send, close, changes } = await typedField(listens);
      await send("\u001b[200~old text\u001b[201~");
      // Shift+Home selects back to the start, Ctrl+Z undoes.
      await send("\u001b[1;2H");
      await send(LONG);
      await send("\u001a");
      expect(changes).toEqual(["old text", LONG, "old text"]);
      await close();
    },
  );

  it("leaves out what a key handler refuses", async () => {
    const { send, close, changes } = await typedField(true, { onKeyDown: digitsOnly });
    await send(LONG);
    expect(changes).toEqual(["01234".repeat(300)]);
    await close();
  });
});

/** A message box: Ctrl+C clears what is in it, and ends the app when it is empty. */
describe.each([
  ["the field's own handler", true],
  ["a key binding", false],
])("text and Ctrl+C that waited together, for %s", (_, own) => {
  async function messageBox() {
    const stdin = new TestInput();
    const box = { draft: "", cleared: [] as string[] };
    const Box = () => {
      const app = useApp();
      const [draft, setDraft] = useState("");
      box.draft = draft;
      const onCtrlC = (): void => {
        if (draft === "") app.exit();
        else {
          box.cleared.push(draft);
          setDraft("");
        }
      };
      useAction("box.interrupt", onCtrlC);
      const onKeyDown = (event: DirectKeyEvent): void => {
        if (event.ctrlKey && event.key === "c") onCtrlC();
      };
      return createElement("input", {
        autoFocus: true,
        value: draft,
        onChange: setDraft,
        ...(own ? { onKeyDown } : {}),
      });
    };
    const handle = run(createElement(Box), {
      advanced: {
        ...appOptions(stdin, new TestOutput()).advanced,
        interrupts: { enabled: false },
      },
      ...(own
        ? {}
        : {
            keymap: [
              { id: "box.interrupt", title: "clear", source: "application", keys: "Ctrl+C" },
            ],
          }),
    });
    await handle.whenIdle();
    await waitForInput(stdin);
    /** All in one turn, so that everything waits behind the first chunk. */
    const send = (...chunks: readonly (string | Uint8Array)[]): void => {
      for (const chunk of chunks) stdin.emit("data", Buffer.from(chunk));
    };
    return { handle, box, send };
  }

  it("clears the whole text, and what is typed after it stays", async () => {
    const { handle, box, send } = await messageBox();
    send(LONG, LONG, "\u0003", "later");
    await vi.waitFor(() => expect(box).toEqual({ draft: "later", cleared: [LONG + LONG] }));
    send("\u0003");
    await vi.waitFor(() => expect(box.draft).toBe(""));
    await handle.whenIdle();
    expect(box).toEqual({ draft: "", cleared: [LONG + LONG, "later"] });
    handle.exit();
    await handle.waitUntilExit();
  });

  it("is given the key first once it waited too long, without what was typed before it", async () => {
    const { handle, box, send } = await messageBox();
    const now = performance.now.bind(performance);
    send(LONG, "gone", "\u0003", "later");
    vi.spyOn(performance, "now").mockImplementation(() => now() + 5_000);
    await vi.waitFor(() => expect(box).toEqual({ draft: "later", cleared: [LONG] }));
    handle.exit();
    await handle.waitUntilExit();
  });

  // Family emoji of 25 bytes, so that the cuts fall inside its characters.
  const family = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}\u200d\u{1f466}";
  it.each([1, 2, 3, 5, 9, 24])(
    "keeps text whole that is cut into chunks of %i bytes",
    async (size) => {
      const { handle, box, send } = await messageBox();
      const text = `a${family}é中b`.repeat(4);
      const bytes = Buffer.from(text);
      const chunks = Array.from({ length: Math.ceil(bytes.length / size) }, (__, index) =>
        bytes.subarray(index * size, (index + 1) * size),
      );
      send(...chunks, "\u0003", ...chunks);
      await vi.waitFor(() => expect(box).toEqual({ draft: text, cleared: [text] }));
      handle.exit();
      await handle.waitUntilExit();
    },
  );

  it.each([
    ["the start mark", ["x\u001b[20", "0~a\u0003b\u001b[201~"]],
    ["the end mark", ["x\u001b[200~a\u0003b\u001b[20", "1~"]],
    ["both marks, and Ctrl+C on its own", ["x\u001b[2", "00~a", "\u0003", "b\u001b[201", "~"]],
  ])("does not press Ctrl+C from a paste with %s cut in two", async (__, chunks) => {
    const { handle, box, send } = await messageBox();
    // A key first, so that the paste waits and is read together.
    send("\u001b[D", ...chunks, "y");
    await vi.waitFor(() => expect(box.draft.endsWith("y")).toBe(true));
    await handle.whenIdle();
    expect(box).toEqual({ draft: "xaby", cleared: [] });
    handle.exit();
    await handle.waitUntilExit();
  });

  it("clears with the first of two and ends with the second", async () => {
    const { handle, box, send } = await messageBox();
    send(LONG, "\u0003", "\u0003");
    await handle.waitUntilExit();
    expect(box.cleared).toEqual([LONG]);
  });
});

describe("text behind a key that opens a field", () => {
  it.each([
    ["and Ctrl+C", "\u0003"],
    ["and no Ctrl+C", ""],
  ])("goes to that field, with keys %s", async (_, last) => {
    const stdin = new TestInput();
    let typed = "";
    let closed = 0;
    const App = () => {
      const [shown, setShown] = useState(1);
      const [value, setValue] = useState("");
      typed = value;
      const onKeyDown = (event: DirectKeyEvent): void => {
        setShown((count) => count + Number(event.key === "F2"));
        closed += Number(event.ctrlKey);
      };
      const field = createElement("input", {
        key: "field",
        autoFocus: true,
        value,
        onChange: setValue,
      });
      const start = createElement(
        "view",
        { key: "start", focusable: true, autoFocus: true },
        "start",
      );
      return createElement("view", { onKeyDown }, [start, field].slice(0, shown));
    };
    const handle = run(createElement(App), {
      advanced: { ...appOptions(stdin, new TestOutput()).advanced, interrupts: { enabled: false } },
    });
    await handle.whenIdle();
    await waitForInput(stdin);
    // The arrows fill a read each, so that the text is not read together with the key.
    const arrows = "\u001b[C".repeat(1_300);
    for (const chunk of ["\u001b[C", "\u001bOQ", arrows, arrows, "text", last]) {
      stdin.emit("data", Buffer.from(chunk));
    }
    await vi.waitFor(() => expect([typed, closed]).toEqual(["text", last.length]), {
      timeout: 5_000,
    });
    handle.exit();
    await handle.waitUntilExit();
  });
});
