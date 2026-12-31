import { createElement, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { DirectInputCutEvent, DirectPasteEvent } from "../src/direct-event-types.ts";
import type { InputEvent } from "../src/host/index.ts";
import { normalizePaste } from "../src/paste-text.ts";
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
});
