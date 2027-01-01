import { describe, expect, it } from "vitest";
import { StdioInputFraming } from "../../src/host/stdio-framing.ts";
import { inputArrivalRanges, MAX_INPUT_CHUNK_BYTES } from "../../src/host/stdio-utils.ts";
import { TerminalInputDecoder } from "../../src/host/terminal-input-decoder.ts";
import { required } from "../public-facade-fixtures.ts";
import { requireInputBytes, textBytes } from "./stdio-support.ts";

const CTRL_C = "\u0003";
const PASTE = "\u001b[200~";
const PASTE_END = "\u001b[201~";
const LIMIT_MS = 5_000;
const ARROWS = "\u001b[B".repeat(100);

/** A terminal and an app behind it that reads when told to, as the parser sees it. */
class SlowApp {
  #now = 0;
  readonly #framing = new StdioInputFraming({ now: () => this.#now });
  readonly #parser = new TerminalInputDecoder();

  type(...chunks: readonly string[]): this {
    for (const chunk of chunks) this.#framing.acceptChunk(textBytes(chunk), "open");
    return this;
  }

  resize(): this {
    this.#framing.enqueue({ outcome: "resize", columns: 90, rows: 30 }, "open");
    return this;
  }

  wait(ms: number): this {
    this.#now += ms;
    return this;
  }

  /** One read: the text, pastes and keys in it. */
  async read(): Promise<string[]> {
    const result = await this.#framing.read("open");
    if (result.outcome === "resize") return ["resize"];
    const input = requireInputBytes(result);
    const seen: string[] = [];
    for (const { start, end, arrivedAtMs } of inputArrivalRanges(input)) {
      let rest = input.subarray(start, end);
      while (rest.byteLength > 0) {
        const fed = this.#parser.feed(rest, { atMs: required(arrivedAtMs) });
        for (const event of fed.events) {
          if (event.type === "text") seen.push(event.text);
          else if (event.type === "paste") seen.push(`paste:${event.text}`);
          else if (event.type === "key") seen.push([...event.modifiers, event.key].join("+"));
          else if (event.type !== "error") seen.push(event.type);
        }
        rest = fed.remainder;
      }
    }
    return seen;
  }

  async readAll(): Promise<string[]> {
    const seen: string[] = [];
    while (this.#framing.hasQueuedInput) seen.push(...(await this.read()));
    return seen;
  }
}

const INTERRUPT = "ctrl+c";

describe("a Ctrl+C behind more input than the app gets through", () => {
  it("keeps its place until it is overdue", async () => {
    const app = new SlowApp().type("before", CTRL_C, "after").wait(LIMIT_MS - 1);
    expect(await app.readAll()).toEqual(["before", INTERRUPT, "after"]);
  });

  it.each([
    ["the byte", CTRL_C],
    ["a key report", "\u001b[99;5u"],
    ["a repeat", "\u001b[99;5:2u"],
    ["a key report with Num Lock on", "\u001b[99;133u"],
    ["the key in another layout", "\u001b[1089::99;5u"],
  ])("is read next once it is overdue: %s", async (_, key) => {
    const app = new SlowApp().type("before", `more${key}after`, "last").wait(LIMIT_MS);
    const seen = await app.readAll();
    expect(seen.slice(1)).toEqual(["after", "last"]);
    expect(seen[0]).toMatch(/^ctrl\+.$/u);
  });

  it("overtakes input that one chunk brought and one read cannot hold", async () => {
    const app = new SlowApp()
      .type(`${"x".repeat(MAX_INPUT_CHUNK_BYTES * 2)}${CTRL_C}after`)
      .wait(LIMIT_MS);
    expect(await app.readAll()).toEqual([INTERRUPT, "after"]);
  });

  it.each([
    ["a release", "\u001b[99;5:3u"],
    ["the plain key", "\u001b[99;1u"],
  ])("is not seen in %s", async (_, key) => {
    const app = new SlowApp().type("before", key).wait(LIMIT_MS);
    expect((await app.readAll())[0]).toBe("before");
  });

  it("does not wait for one long read of an app that is slow", async () => {
    const app = new SlowApp().type(ARROWS);
    await app.read();
    app.wait(10_000).type(ARROWS, ARROWS, CTRL_C).wait(1);
    expect(await app.read()).toHaveLength(100);
    app.wait(LIMIT_MS);
    expect(await app.read()).toEqual([INTERRUPT]);
  });

  it("is not seen in a marked paste, whole or still arriving, however it is split", async () => {
    const whole = new SlowApp().type(`a${PASTE}1${CTRL_C}2`, `3${PASTE_END}b`).wait(LIMIT_MS);
    expect(await whole.readAll()).toEqual(["a", expect.stringMatching(/^paste:1.*23$/su), "b"]);

    const arriving = new SlowApp().type("a\u001b[20");
    expect(await arriving.read()).toEqual(["a"]);
    arriving
      .type("0~1", CTRL_C)
      .wait(LIMIT_MS - 1)
      .type("2")
      .wait(1);
    expect(await arriving.readAll()).toEqual([]);
    arriving.type(PASTE_END);
    expect(await arriving.readAll()).toEqual([expect.stringMatching(/^paste:1.*2$/su)]);
  });

  it("leaves the rest of a paste that the app has begun to read", async () => {
    const app = new SlowApp().type(`${PASTE}1`);
    await app.read();
    app.type(`2${PASTE_END}gone`, `gone${CTRL_C}after`).wait(LIMIT_MS);
    expect(await app.readAll()).toEqual(["paste:12", INTERRUPT, "after"]);
  });

  it("is read behind a paste that lost its end", async () => {
    const app = new SlowApp().type("gone", `${PASTE}gone`).wait(LIMIT_MS);
    app.type(CTRL_C, "after").wait(LIMIT_MS);
    expect(await app.readAll()).toEqual([INTERRUPT, "after"]);

    const reading = new SlowApp().type(`${PASTE}1`);
    await reading.read();
    reading.wait(LIMIT_MS).type(CTRL_C, "after").wait(LIMIT_MS);
    expect(await reading.readAll()).toEqual([INTERRUPT, "after"]);
  });

  it.each([
    ["a key", "\u001b[1;"],
    ["a key of the keypad", "\u001bO"],
    ["an answer", "\u001b_Gi=1"],
  ])("is not taken for the rest of half %s", async (_, half) => {
    for (const key of [CTRL_C, "\u001b[99;5u"]) {
      const unread = new SlowApp().type(half, key).wait(LIMIT_MS);
      expect((await unread.readAll()).at(-1)).toMatch(/c$/u);

      const read = new SlowApp().type(half);
      await read.read();
      read.type(`gone${key}`).wait(LIMIT_MS);
      const seen = await read.readAll();
      expect(seen.at(-1)).toMatch(/c$/u);
      expect(seen).not.toContain("gone");
    }
  });

  it("is read each time it was pressed", async () => {
    const app = new SlowApp().type("gone", CTRL_C, CTRL_C, "after").wait(LIMIT_MS);
    expect(await app.readAll()).toEqual([INTERRUPT, INTERRUPT, "after"]);
  });

  it("drops neither a resize nor what the terminal says by itself", async () => {
    const app = new SlowApp()
      .type("gone\u001b[O", "gone\u001b_Gi=7;OK\u001b\\\u001b[<0;3;3M\u001b[<0;3;3m")
      .resize()
      .type(`gone${CTRL_C}`)
      .wait(LIMIT_MS);
    const seen = [...(await app.read()), ...(await app.readAll())];
    expect(seen[0]).toBe("resize");
    expect(seen.slice(1, -1)).toHaveLength(3);
    expect(seen).not.toContain("gone");
    expect(seen.at(-1)).toBe(INTERRUPT);
  });
});
