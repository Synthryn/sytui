import { createElement as h, type ReactElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Autocomplete,
  ComboBox,
  CommandPalette,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Popover,
  TextArea,
  TextField,
} from "../src/components/index.ts";
import { run } from "../src/react-app.ts";
import { TestInputStream, TestOutputStream } from "../src/testing-streams.ts";

class RecordingOutput extends TestOutputStream {
  text = "";

  override write(...arguments_: unknown[]): boolean {
    this.text += String(arguments_[0]);
    return super.write(...arguments_);
  }
}

const exits: (() => Promise<unknown>)[] = [];

const FRUITS = ["Apple", "Banana", "Cherry"];
const DOWN = "\u001b[B";

async function start(screen: ReactElement) {
  const input = new TestInputStream(80, 24);
  const output = new RecordingOutput(80, 24);
  const handle = run(screen, { linear: true, advanced: { input, output } });
  exits.push(async () => {
    handle.exit();
    await handle.waitUntilExit();
  });
  await handle.whenIdle();
  /** What the terminal is written once `keys` are typed and `done` is part of it. */
  const typed = async (keys: string, done: string): Promise<string> => {
    if (keys !== "") output.text = "";
    input.feed(keys);
    await vi.waitFor(() => expect(output.text).toContain(done));
    await handle.whenIdle();
    return output.text;
  };
  return { typed, output };
}

/** How often each row of `FRUITS` is said in `text`. */
const said = (text: string): string[] =>
  text.split("\r\n").filter((line) => FRUITS.some((fruit) => line.startsWith(`${fruit}, `)));

const items = () => FRUITS.map((fruit) => h(ListBoxItem, { key: fruit, id: fruit }, fruit));

function Rows({ field }: { readonly field: boolean }) {
  const [at, setAt] = useState(0);
  const onKeyDown = (event: { key: string; preventDefault: () => void }): void => {
    if (event.key !== "ArrowDown") return;
    event.preventDefault();
    setAt((index) => index + 1);
  };
  // Only the named row changes: nothing else of the rows does.
  const rows = FRUITS.map((fruit, index) =>
    h(
      "div",
      {
        key: fruit,
        id: `row-${index}`,
        role: "option",
        "aria-posinset": index + 1,
        "aria-setsize": FRUITS.length,
      },
      fruit,
    ),
  );
  const active = `row-${at}`;
  if (!field) {
    return h(
      "div",
      {
        tabIndex: 0,
        autoFocus: true,
        role: "listbox",
        "aria-label": "Fruits",
        "aria-activedescendant": active,
        onKeyDown,
      },
      ...rows,
    );
  }
  return h(
    "div",
    { className: "flex flex-col" },
    h(TextArea, {
      "aria-label": "Message",
      autoFocus: true,
      "aria-activedescendant": active,
      onKeyDown,
    }),
    h("div", { role: "listbox", "aria-label": "Commands" }, ...rows),
  );
}

describe("linear mode highlighted rows", () => {
  beforeEach(() => vi.stubEnv("TERM", "xterm-256color"));
  afterEach(async () => {
    await Promise.all(exits.splice(0).map((exit) => exit()));
    vi.unstubAllEnvs();
  });

  it("says the row a ComboBox highlights", async () => {
    const { typed } = await start(
      h(
        ComboBox,
        null,
        h(Label, null, "Fruit"),
        h(Input, { autoFocus: true }),
        h(Popover, null, h(ListBox, null, ...items())),
      ),
    );
    await typed("a", "Fruit: a");
    expect(said(await typed(DOWN, "Apple, "))).toEqual(["Apple, 1 of 2"]);
    expect(said(await typed(DOWN, "Banana, "))).toEqual(["Banana, 2 of 2"]);
  });

  it("says the row an Autocomplete highlights and keeps the typed text", async () => {
    const { typed, output } = await start(
      h(
        Autocomplete,
        null,
        h(TextField, { "aria-label": "Search", autoFocus: true }, h(Input)),
        h(ListBox, { "aria-label": "Fruits" }, ...items()),
      ),
    );
    expect(said(await typed(DOWN, "Apple, "))).toEqual(["Apple, 1 of 3"]);
    await typed("an", "Search: an");
    expect(said(await typed(DOWN, "Banana, "))).toEqual(["Banana, 1 of 1"]);
    await vi.waitFor(() => expect(output.text).toMatch(/Search: an$/u), { timeout: 3000 });
  });

  it("says the first result of a CommandPalette and each one after it once", async () => {
    const source = { id: "f", items: FRUITS.map((fruit) => ({ id: fruit, label: fruit })) };
    const { typed } = await start(h(CommandPalette, { defaultOpen: true, sources: [source] }));
    expect(said(await typed("", "Apple, "))).toEqual(["Apple, 1 of 3"]);
    expect(said(await typed(DOWN, "Banana, "))).toEqual(["Banana, 2 of 3"]);
    // Typing keeps Banana highlighted alone: it is not said again for its new place.
    expect(said(await typed("an", "an"))).toEqual([]);
  });

  it("says an app's own rows while a TextArea keeps the focus", async () => {
    const { typed } = await start(h(Rows, { field: true }));
    expect(said(await typed("", "Apple, "))).toEqual(["Apple, 1 of 3"]);
    await typed("hi", "hi");
    const text = await typed(DOWN, "Banana, ");
    expect(said(text)).toEqual(["Banana, 2 of 3"]);
    expect(await typed("!", "hi!")).toBe("Message: hi!");
  });

  it("says the rows of a plain listbox when only the named row changes", async () => {
    const { typed } = await start(h(Rows, { field: false }));
    expect(await typed("", "Apple, ")).toContain("Fruits, listbox\r\nApple, 1 of 3\r\n");
    expect(await typed(DOWN, "Banana, ")).toBe("Banana, 2 of 3\r\n");
    expect(await typed(DOWN, "Cherry, ")).toBe("Cherry, 3 of 3\r\n");
  });
});
