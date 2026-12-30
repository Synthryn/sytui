import { createElement as h, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Button,
  Checkbox,
  FieldError,
  Input,
  Label,
  Link,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  ListLayout,
  Popover,
  Radio,
  RadioGroup,
  Select,
  SelectValue,
  Slider,
  SliderThumb,
  SliderTrack,
  TextField,
  Tree,
  TreeItem,
  TreeItemContent,
  Virtualizer,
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

async function start(screen: ReactElement) {
  const input = new TestInputStream(80, 24);
  const output = new RecordingOutput(80, 24);
  const handle = run(screen, { linear: true, advanced: { input, output } });
  exits.push(async () => {
    handle.exit();
    await handle.waitUntilExit();
  });
  await handle.whenIdle();
  /** The lines written since `keys` were typed, once one of them holds `done`. */
  const lines = async (keys: string, done: string): Promise<string[]> => {
    if (keys !== "") output.text = "";
    input.feed(keys);
    await vi.waitFor(() => expect(output.text).toContain(done));
    await handle.whenIdle();
    return output.text
      .replaceAll("\u001b[?2004h", "")
      .replaceAll("\u001b[?2004l", "")
      .split("\r\n")
      .filter((line) => line !== "" && !line.startsWith("\u001b"));
  };
  return { lines };
}

const column = (...children: ReactNode[]) => h("div", { className: "flex flex-col" }, ...children);
const item = (id: string, ...children: ReactNode[]) =>
  h(TreeItem, { key: id, id, textValue: id }, h(TreeItemContent, null, id), ...children);
const ARROW_RIGHT = "\u001b[C";
const ARROW_DOWN = "\u001b[B";

describe("linear mode control states", () => {
  beforeEach(() => vi.stubEnv("TERM", "xterm-256color"));
  afterEach(async () => {
    await Promise.all(exits.splice(0).map((exit) => exit()));
    vi.unstubAllEnvs();
  });

  it("says a slider's value, and one line for a key held down", async () => {
    const { lines } = await start(
      h(Slider, { defaultValue: 30, "aria-label": "vol" }, h(SliderTrack, null, h(SliderThumb))),
    );
    expect(await lines("", "vol")).toEqual(["vol, slider, 30"]);
    expect(await lines(ARROW_RIGHT, "31")).toEqual(["31"]);
    expect(await lines(ARROW_RIGHT.repeat(8), "39")).toEqual(["39"]);
  });

  it("says mixed, required, invalid with its error once, read-only and current", async () => {
    const { lines } = await start(
      column(
        h(Checkbox, { isIndeterminate: true, autoFocus: true }, "All"),
        h(
          TextField,
          { isRequired: true, isInvalid: true },
          h(Label, null, "Name"),
          h(Input),
          h(FieldError, null, "Name is missing"),
        ),
        h(TextField, { isReadOnly: true }, h(Label, null, "Id"), h(Input)),
        h(Checkbox, { isRequired: true, isInvalid: true }, "Terms"),
        h(Link, { "aria-current": "page", href: "#home" }, "Home"),
        h(
          Select,
          { isRequired: true, isInvalid: true, "aria-label": "Size" },
          h(Button, null, h(SelectValue)),
          h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "s" }, "Small"))),
        ),
        h(
          RadioGroup,
          { "aria-label": "Plan", isRequired: true, isInvalid: true },
          h(Radio, { value: "free" }, "Free"),
        ),
      ),
    );
    expect(await lines("", "All")).toContain("All, checkbox, mixed");
    // The first key after the autofocus; Space leaves a mixed box as it is.
    expect(await lines(" \t", "Name: ")).toEqual([
      "Name, textbox, required, invalid",
      "Name is missing",
      "Name: ",
    ]);
    expect(await lines("\t", "Id: ")).toContain("Id, textbox, read-only");
    expect(await lines("\t", "Terms")).toEqual(["Terms, checkbox, required, invalid"]);
    expect(await lines("\t", "Home")).toEqual(["Home, link, current page"]);
    expect(await lines("\t", "combobox")).toEqual([
      expect.stringMatching(/combobox, required, invalid$/u),
    ]);
    expect(await lines("\t", "radio")).toEqual(["Free, radio, required, invalid"]);
  });

  it("says where an item of a list or a tree stands", async () => {
    const { lines } = await start(
      column(
        h(
          ListBox,
          { "aria-label": "Food", autoFocus: "first" },
          h(ListBoxItem, { id: "bread" }, "Bread"),
          h(
            ListBoxSection,
            { "aria-label": "Fruit" },
            h(ListBoxItem, { id: "apple" }, "Apple"),
            h(ListBoxItem, { id: "pear" }, "Pear"),
          ),
        ),
        h(
          Tree,
          { "aria-label": "Files", defaultExpandedKeys: ["src"] },
          item("src", item("a.ts")),
          item("doc"),
        ),
      ),
    );
    expect(await lines("", "Bread")).toContain("Bread, option, 1 of 1");
    expect(await lines(ARROW_DOWN, "Apple")).toEqual(["Apple, option, 1 of 2"]);
    expect(await lines("\t", "src")).toEqual(["src, treeitem, expanded, level 1, 1 of 2"]);
    expect(await lines(ARROW_DOWN, "a.ts")).toEqual(["a.ts, treeitem, level 2, 1 of 1"]);
  });

  it("counts the rows a windowed list has not mounted", async () => {
    const rows = Array.from({ length: 500 }, (_, at) =>
      h(ListBoxItem, { key: at, id: at }, `Item ${at + 1}`),
    );
    const { lines } = await start(
      h(
        Virtualizer,
        { layout: ListLayout, layoutOptions: { rowHeight: 1 } },
        h(ListBox, { "aria-label": "Many", className: "h-6", autoFocus: "first" }, ...rows),
      ),
    );
    expect(await lines("", "Item 1,")).toContain("Item 1, option, 1 of 500");
    expect(await lines("\u001b[F", "Item 500")).toEqual(["Item 500, option, 500 of 500"]);
  });
});
