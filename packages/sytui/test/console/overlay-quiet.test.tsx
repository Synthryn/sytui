import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useState } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Text } from "../../src/components/text/text.ts";
import { OverlayStore } from "../../src/console/overlay-store.ts";
import { TextSelectionController } from "../../src/controllers/index.ts";
import { resolveProfile } from "../../src/profile/index.ts";
import { closeConsoled, consoled, KEYS, mouse, type ConsoledApp } from "./overlay-app.tsx";

/** An app that writes down all it is told. */
function Recorder({ told }: { readonly told: string[] }) {
  const [text, setText] = useState("");
  return (
    <main
      className="flex flex-col w-full"
      onKeyDown={(event) => void told.push(`down ${event.key}`)}
      onKeyUp={(event) => void told.push(`up ${event.key}`)}
    >
      <input
        autoFocus
        aria-label="Note"
        value={text}
        onChange={(next: string) => {
          told.push(`text ${next}`);
          setText(next);
        }}
      />
      <button
        className="hover:bg-red-700 w-[10ch]"
        onPress={() => void told.push("pressed")}
        onPointerDown={() => void told.push("pointer down")}
        onPointerUp={() => void told.push("pointer up")}
        onWheel={() => void told.push("wheel")}
      >
        Save
      </button>
      <div data-testid="lines" className="h-[3lh] overflow-y-auto flex flex-col">
        {Array.from({ length: 9 }, (_line, index) => (
          <p key={index} className="shrink-0">{`line ${index}`}</p>
        ))}
      </div>
    </main>
  );
}

const overlayIsOpen = (app: ConsoledApp): boolean =>
  app.seen().at(-1)?.includes("Esc close") === true;

/** Records without the number of the frame they come from. */
const still = (records: readonly object[]) => records.map((one) => ({ ...one, frame: null }));

const page = (word: string) => (
  <main className="flex flex-col">
    <p>{word}</p>
    <p>{`second ${word}`}</p>
  </main>
);

describe.skipIf(process.platform === "win32")("the app under the element inspector", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    await closeConsoled();
  });

  it("gets no key, text, paste, click or wheel", async () => {
    const told: string[] = [];
    const app = await consoled(<Recorder told={told} />);
    await app.type(KEYS.toggle);
    expect(overlayIsOpen(app)).toBe(true);

    await app.type("a");
    await app.type("\u001b[98;1:1u");
    await app.type("\u001b[98;1:3u");
    await app.type("\u001b[200~pasted\u001b[201~");
    await app.type("\r");
    await app.type(mouse("press", 2, 1));
    await app.type(mouse("release", 2, 1));
    await app.type(KEYS.tab);
    await app.type(mouse("wheel", 2, 3));
    await app.type(KEYS.escape);

    expect(overlayIsOpen(app)).toBe(false);
    expect(told).toEqual([]);
    await app.type("x");
    expect(told).toContain("text x");
  });

  it("finds focus, hover, scrolling and screen as they were", async () => {
    const app = await consoled(<Recorder told={[]} />);
    await app.type(mouse("wheel", 2, 3));
    await app.type(mouse("move", 2, 1));
    const before = app.seen();
    const hovered = app.ground(8, 1);
    expect(before.join("\n")).not.toContain("line 0");
    const [, ...elements] = await app.ask("inspect");

    await app.type(KEYS.toggle);
    await app.type(mouse("move", 2, 3));
    await app.type(KEYS.tab);
    await app.type(KEYS.pageDown);
    await app.type(KEYS.toggle);

    expect(app.seen()).toEqual(before);
    expect(app.ground(8, 1)).toBe(hovered);
    const [, ...after] = await app.ask("inspect");
    expect(still(after)).toEqual(still(elements));
  });

  it("keeps its text selection, also under the panel", async () => {
    const selection = new TextSelectionController({ active: true });
    const app = await consoled(
      <div className="flex flex-col">
        {["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"].map(
          (line) => (
            <Text key={line} selectable>
              {line}
            </Text>
          ),
        )}
      </div>,
      { columns: 40, rows: 8, selection },
    );
    selection.pointer({ action: "press", button: "primary", column: 0, row: 1 });
    selection.pointer({ action: "move", button: "primary", column: 5, row: 6 });
    selection.pointer({ action: "release", button: "primary", column: 5, row: 6 });
    const copied = selection.copy();
    expect(copied).toContain("third");

    await app.type(KEYS.toggle);
    expect(overlayIsOpen(app)).toBe(true);
    await app.type(KEYS.tab);
    await app.type(mouse("press", 2, 2));
    await app.type(mouse("release", 2, 2));
    await app.type(KEYS.escape);

    expect(selection.copy()).toBe(copied);
  });

  it("hears the end of what began with it, and not of what began with the inspector", async () => {
    const told: string[] = [];
    const app = await consoled(<Recorder told={told} />);

    await app.type("\u001b[97;1:1u");
    await app.type(KEYS.toggle);
    await app.type("\u001b[97;1:3u");
    expect(told).toContain("up a");

    told.length = 0;
    await app.type("\u001b[98;1:1u");
    await app.type(KEYS.escape);
    await app.type("\u001b[98;1:3u");
    expect(told).toEqual([]);

    // In the middle of a press it does not open.
    await app.type(mouse("press", 2, 1));
    await app.type(KEYS.toggle);
    expect(overlayIsOpen(app)).toBe(false);
    await app.type(mouse("release", 2, 1));
    expect(told).toEqual(expect.arrayContaining(["pointer down", "pointer up", "pressed"]));
  });

  it("goes on when the inspector fails, which then stays closed", async () => {
    const told: string[] = [];
    const app = await consoled(<Recorder told={told} />);
    vi.spyOn(OverlayStore.prototype, "open").mockImplementationOnce(() => {
      throw new Error("broken");
    });
    const before = app.seen();

    await app.type(KEYS.toggle);
    await app.type(KEYS.toggle);

    expect(app.seen()).toEqual(before);
    await app.type("x");
    expect(told).toContain("text x");
    const printed = await app.ask("console");
    expect(printed).toContainEqual(
      expect.objectContaining({ message: 'sytui.console.failed error="overlay"' }),
    );
  });
});

describe.skipIf(process.platform === "win32")(
  "the commands while the element inspector is open",
  () => {
    afterEach(closeConsoled);

    it("answer inspect and screen as if it were not there", async () => {
      const app = await consoled(<Recorder told={[]} />, { columns: 60, rows: 12 });
      const folder = mkdtempSync(join(tmpdir(), "sytui-overlay-"));
      onTestFinished(() => rmSync(folder, { recursive: true }));
      const answers = async () => {
        const elements = await app.ask("inspect");
        const screen = await app.ask("screen", "--svg", join(folder, "screen.svg"), "--force");
        expect(elements.length).toBeGreaterThan(3);
        expect(screen).toHaveLength(2);
        return {
          records: [...elements, ...screen].map((record) => ({ ...record, frame: null })),
          picture: readFileSync(join(folder, "screen.svg"), "utf8").replace(/frame \d+/u, "frame"),
        };
      };
      const before = await answers();

      await app.type(KEYS.toggle);
      expect(overlayIsOpen(app)).toBe(true);
      expect(await answers()).toEqual(before);
      await app.type(KEYS.tab);
      expect(await answers()).toEqual(before);
      await app.type(KEYS.escape);
      expect(await answers()).toEqual(before);
    });

    it("show what the app draws beside it and after it", async () => {
      const app = await consoled(page("before"), { columns: 60 });
      const text = async (): Promise<unknown> => (await app.ask("screen"))[1]?.["text"];
      await app.type(KEYS.toggle);

      await app.rerender(page("after"));
      expect(await text()).toEqual(expect.arrayContaining(["after", "second after"]));

      await app.type(KEYS.escape);
      expect(await text()).toEqual(expect.arrayContaining(["after", "second after"]));
    });

    it("count only the frames of the app", async () => {
      const app = await consoled(<Recorder told={[]} />);
      const frames = async () => (await app.ask("frames")).filter(({ type }) => type === "frame");
      await app.type("a");
      const before = await frames();

      await app.type(KEYS.toggle);
      await app.type(KEYS.tab);
      await app.type(mouse("move", 2, 3));
      await app.type(KEYS.escape);
      expect(await frames()).toEqual(before);

      await app.type("b");
      const after = await frames();
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after.length).toBeGreaterThan(before.length);
      expect(after.at(-1)).toMatchObject({ cause: "key", columns: 80 });
    });

    it("leaves f12 to the profiler of the app", async () => {
      const profile = resolveProfile(true, undefined);
      const app = await consoled(<p>Hello</p>, { profile });

      await app.type(KEYS.toggle);
      expect(overlayIsOpen(app)).toBe(true);
      await app.type("\u001b[24~");
      await app.type(KEYS.escape);
      expect(app.seen().filter((line) => line !== "")).toEqual(["Hello"]);

      await app.type("\u001b[24~");
      expect(app.seen()[0]).toMatch(/^Hello .*fps/u);
    });
  },
);
