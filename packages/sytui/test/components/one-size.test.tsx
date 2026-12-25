import {
  createElement as h,
  type FunctionComponent,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it } from "vitest";
import * as library from "../../src/components/index.ts";
import type { DirectHandle } from "../../src/react/index.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

/**
 * The rule of the library: a size name means one height for every control, and a label stands in
 * the middle of its control, whatever the author adds. This renders every control in every size and
 * reads the screen back. A new control joins by one line in CONTROLS.
 */
const {
  Button,
  ToggleButton,
  TextField,
  Input,
  Select,
  SelectValue,
  Popover,
  ListBox,
  ListBoxItem,
  Tabs,
  TabList,
  Tab,
  TagGroup,
  TagList,
  Tag,
  Toolbar,
  Disclosure,
  DisclosurePanel,
} = library;

type Size = "small" | "default" | "large" | "icon";
interface Specimen {
  /** The control with a size, a word and a class. The props are loose so that the file also runs on a library without them. */
  readonly make: (props: Record<string, unknown>, word: string) => ReactElement;
  /** `middle`: the word is centred in both directions; `start`: from top to bottom only. */
  readonly label: "middle" | "start";
  readonly word: string;
}
type Loose = FunctionComponent<Record<string, unknown>>;
const isElementType = (component: unknown): component is Loose =>
  component !== null && (typeof component === "function" || typeof component === "object");
/** The component with its props unchecked. */
function any(component: unknown): Loose {
  if (!isElementType(component)) throw new Error("not a component");
  return component;
}
const CONTROLS: Readonly<Record<string, Specimen>> = {
  Button: { label: "middle", word: "Save", make: (props, word) => h(any(Button), props, word) },
  ToggleButton: {
    label: "middle",
    word: "Bold",
    make: (props, word) => h(any(ToggleButton), props, word),
  },
  Tab: {
    label: "middle",
    word: "Home",
    make: ({ size, className }, word) =>
      h(
        Tabs,
        { defaultSelectedKey: "a" },
        h(any(TabList), { "aria-label": "t", size }, h(any(Tab), { id: "a", className }, word)),
      ),
  },
  Tag: {
    label: "middle",
    word: "News",
    make: ({ size, className }, word) =>
      sized(
        size,
        h(
          TagGroup,
          { "aria-label": "g" },
          h(TagList, null, h(any(Tag), { id: "a", className }, word)),
        ),
      ),
  },
  Input: {
    label: "start",
    word: "Find",
    make: (props, word) =>
      h(TextField, { "aria-label": "i", defaultValue: word }, h(any(Input), props)),
  },
  Select: {
    label: "start",
    word: "Medium",
    make: (props, word) =>
      h(
        any(Select),
        { "aria-label": "s", defaultSelectedKey: "a", ...props },
        h(Button, null, h(SelectValue)),
        h(Popover, null, h(ListBox, null, h(ListBoxItem, { id: "a" }, word))),
      ),
  },
};
/** The size a parent gives, for controls that take none themselves. */
function sized(size: unknown, control: ReactElement): ReactElement {
  const context = (library as { ControlSizeContext?: unknown }).ControlSizeContext;
  return context === undefined ? control : h(any(context), { value: size ?? null }, control);
}

const OLD_NAMES: Readonly<Record<Size, string>> = {
  small: "sm",
  default: "md",
  large: "lg",
  icon: "md",
};
const NAMED = "ControlSizeContext" in library;
const nameOf = (size: Size): string => (NAMED ? size : OLD_NAMES[size]);

const handles = new Map<string, DirectHandle>();
const framed = (
  id: string,
  control: ReactNode,
  wrap = "flex flex-row items-start w-fit h-fit",
): ReactElement =>
  h(
    "div",
    {
      key: id,
      className: wrap,
      ref: (handle: DirectHandle | null) => void (handle && handles.set(id, handle)),
    },
    control,
  );
const boxOf = (id: string) => {
  const box = handles.get(id)?.getRect();
  if (!box) throw new Error(`${id} is not on the screen`);
  return box;
};

/** Free cells around the word inside the control: [left, right, above, below]. */
function room(view: Mounted, id: string, word: string): readonly [number, number, number, number] {
  const box = boxOf(id);
  const lines = view.frame().split("\n");
  const row = lines.findIndex(
    (line, index) =>
      index >= box.row &&
      index < box.row + box.height &&
      line.slice(box.column, box.column + box.width).includes(word),
  );
  if (row < 0)
    throw new Error(`"${word}" is not inside ${id} (${JSON.stringify(box)})\n${view.frame()}`);
  const left = (lines[row] ?? "").indexOf(word, box.column) - box.column;
  return [left, box.width - left - word.length, row - box.row, box.height - 1 - (row - box.row)];
}

/** How far off the middle from left to right; a `start` label has no side to keep. */
const offCentre = (label: Specimen["label"], left: number, right: number): number =>
  label === "middle" ? Math.abs(left - right) : 0;
const LEFT_WORDS = NAMED
  ? "w-[31ch] justify-start text-start"
  : () => "flex w-[31ch] px-4 py-4 justify-start";

const SCREEN = { columns: 150, rows: 30 };
const row = (...children: ReactNode[]): ReactElement =>
  h("div", { className: "flex flex-row items-start gap-[2ch] pt-4" }, ...children);

const reset = (): Promise<void> => {
  handles.clear();
  return unmountAll();
};

describe.each(["small", "default", "large"] as const)("size %s", (size) => {
  afterEach(reset);
  const drawn = () =>
    mount(
      row(
        ...Object.entries(CONTROLS).map(([name, { make, word }]) =>
          framed(name, make({ size: nameOf(size) }, word)),
        ),
      ),
      SCREEN,
    );

  it("every control has the same height", async () => {
    await drawn();
    const heights = Object.fromEntries(
      Object.keys(CONTROLS).map((name) => [name, boxOf(name).height]),
    );
    expect(new Set(Object.values(heights)).size, JSON.stringify(heights)).toBe(1);
  });

  it.each(Object.entries(CONTROLS))(
    "%s: the label is in the middle",
    async (name, { label, word }) => {
      const [left, right, above, below] = room(await drawn(), name, word);
      expect(above, `rows above ${String(above)}, below ${String(below)}`).toBe(below);
      expect(
        offCentre(label, left, right),
        `columns left ${String(left)}, right ${String(right)}`,
      ).toBeLessThanOrEqual(1);
    },
  );
});

describe("a class adds to the defaults", () => {
  afterEach(reset);
  const cases = Object.entries(CONTROLS).filter(([, { label }]) => label === "middle");

  it.each(cases)(
    "%s: w-full fills the parent, keeps the height, the label stays in the middle",
    async (name, { make, word }) => {
      const view = await mount(
        row(
          framed("plain", make({}, word)),
          h(
            "div",
            { className: "flex flex-col w-[31ch]" },
            h(
              "div",
              { className: "flex flex-row w-full" },
              framed(name, make({ className: "w-[31ch]" }, word)),
            ),
          ),
        ),
        { ...SCREEN, painted: true },
      );
      const [left, right, above, below] = room(view, name, word);
      expect(boxOf(name)).toMatchObject({ width: 31, height: boxOf("plain").height });
      const fill = (id: string): unknown => {
        const box = boxOf(id);
        return view.cellAt(box.row + Math.floor(box.height / 2), box.column + 1).background;
      };
      expect(fill(name), "the added class took the background").toEqual(fill("plain"));
      expect(
        [Math.abs(left - right) <= 1, above === below],
        JSON.stringify([left, right, above, below]),
      ).toEqual([true, true]);
    },
  );

  it.each(cases)(
    "%s: five rows are five rows, the label in the third",
    async (name, { make, word }) => {
      const view = await mount(row(framed(name, make({ className: "h-[5rem]" }, word))), SCREEN);
      const [, , above, below] = room(view, name, word);
      expect([boxOf(name).height, above, below]).toEqual([5, 2, 2]);
    },
  );
});

describe("parents and alignment", () => {
  afterEach(reset);

  it("a toolbar gives its size to everything in it, on one line", async () => {
    await mount(
      h(
        any(Toolbar),
        { "aria-label": "t", size: nameOf("small") },
        ...Object.entries(CONTROLS)
          .filter(([name]) => name !== "Tag")
          .map(([name, { make, word }]) => framed(name, make({}, word))),
      ),
      SCREEN,
    );
    const all = Object.keys(CONTROLS)
      .filter((name) => name !== "Tag")
      .map((name) => ({ name, ...boxOf(name) }));
    expect(
      all.map(({ height }) => height),
      JSON.stringify(all),
    ).toEqual(all.map(() => 1));
    expect(new Set(all.map((box) => box.row)).size).toBe(1);
  });

  it("words an author wants at the left stay there", async () => {
    const view = await mount(
      row(
        framed("button", h(any(Button), { className: LEFT_WORDS }, "Open")),
        framed(
          "disclosure",
          h(
            Disclosure,
            null,
            h(Button, { slot: "trigger" }, "Details"),
            h(DisclosurePanel, null, "Panel"),
          ),
          "flex flex-col w-[31ch]",
        ),
      ),
      SCREEN,
    );
    expect([room(view, "button", "Open")[0], room(view, "disclosure", "Details")[0]]).toEqual([
      2, 2,
    ]);
  });
});
