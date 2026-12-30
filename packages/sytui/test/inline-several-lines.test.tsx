import { createElement, createRef, type ReactElement, type Ref } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TextSelectionController } from "../src/controllers/index.ts";
import { createHostedApp } from "../src/react-app.ts";
import type { DirectHandle } from "../src/react/index.ts";
import { mount, unmountAll, type Mounted } from "./components/support.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

const words = (text: string): ReactElement =>
  createElement("span", { key: text, selectable: true }, text);

/**
 * Twelve columns break this as
 *
 *     see the long
 *     link end
 *
 * with the link on columns 4 to 12 of the first line and 0 to 4 of the second.
 */
function Sentence(props: {
  readonly lead?: string;
  readonly onPress?: () => void;
  readonly handle?: Ref<DirectHandle>;
}): ReactElement {
  return createElement(
    "p",
    null,
    words(props.lead ?? "see "),
    createElement(
      "a",
      {
        href: "https://a.test/",
        className: "focus-visible:bg-[#2461e6]",
        onPress: props.onPress,
        ref: props.handle,
      },
      words("the long link"),
    ),
    words(" end"),
  );
}

const rows = (count: number, name: string): ReactElement[] =>
  Array.from({ length: count }, (_, index) =>
    createElement("div", { key: name + String(index) }, name + String(index)),
  );

/** Four rows of a list with the sentence on rows 5 and 6. */
const scrolled = (sentence: ReactElement, list?: Ref<DirectHandle>): ReactElement =>
  createElement(
    "div",
    { className: "h-[4lh] w-[12ch] overflow-y-auto", ref: list, tabIndex: -1 },
    rows(5, "above"),
    sentence,
    rows(5, "below"),
  );

const shown = (view: Mounted): string[] =>
  view
    .frame()
    .split("\n")
    .slice(0, 4)
    .map((row) => row.trimEnd());

/** `#` where a cell has a background. */
const filled = (view: Mounted, row: number): string =>
  Array.from({ length: 12 }, (_, column) =>
    view.cellAt(row, column).background === null ? "." : "#",
  ).join("");

const mouse = (code: number, [column, row]: readonly [number, number], final = "M"): string =>
  `\u001b[<${code};${column + 1};${row + 1}${final}`;

describe("an inline element on two lines", () => {
  afterEach(unmountAll);

  it("is copied with one space where the line broke", async () => {
    const selection = new TextSelectionController({ active: true });
    const input = new TestInput();
    const output = new TestOutput();
    [output.columns, output.rows] = [12, 4];
    const app = createHostedApp({
      ...appOptions(input, output),
      element: createElement(Sentence),
      textSelection: selection,
    });
    await app.start();
    await app.whenIdle();
    const drag = async (
      from: readonly [number, number],
      to: readonly [number, number],
    ): Promise<string> => {
      input.emit("data", Buffer.from(mouse(0, from) + mouse(32, to) + mouse(0, to, "m")));
      await app.whenIdle();
      return selection.copy();
    };
    expect(await drag([0, 0], [7, 1])).toBe("see the long link end");
    expect(await drag([4, 0], [3, 1])).toBe("the long link");
    expect(await drag([2, 1], [8, 0])).toBe("long lin");
    await app.close();
  });

  it("shows its focus on its words alone", async () => {
    const view = await mount(createElement("div", null, createElement(Sentence)), {
      columns: 12,
      rows: 4,
      painted: true,
    });
    await view.user.keyboard("{Tab}");
    expect([filled(view, 0), filled(view, 1)]).toEqual(["....########", "####........"]);
  });

  it("scrolls into view with both of its lines", async () => {
    const link = createRef<DirectHandle>();
    const list = createRef<DirectHandle>();
    const view = await mount(scrolled(createElement(Sentence, { handle: link }), list), {
      columns: 20,
      rows: 6,
    });
    list.current?.scrollTo({ row: 0 });
    await view.rerender(scrolled(createElement(Sentence, { handle: link }), list));
    expect(shown(view)).toEqual(["above0", "above1", "above2", "above3"]);
    link.current?.scrollIntoView({ block: "nearest" });
    await view.rerender(scrolled(createElement(Sentence, { handle: link }), list));
    expect(shown(view)).toEqual(["above3", "above4", "see the long", "link end"]);
  });

  it("takes presses on its words alone after a scroll", async () => {
    const pressed: string[] = [];
    const list = createRef<DirectHandle>();
    const press = (): void => void pressed.push("link");
    const view = await mount(scrolled(createElement(Sentence, { onPress: press }), list), {
      columns: 20,
      rows: 6,
    });
    list.current?.scrollTo({ row: 4 });
    await view.rerender(scrolled(createElement(Sentence, { onPress: press }), list));
    expect(shown(view)).toEqual(["above4", "see the long", "link end", "below0"]);
    const presses = async (row: number, column: number): Promise<number> => {
      pressed.length = 0;
      await view.user.pointer({ row, column });
      return pressed.length;
    };
    expect([await presses(1, 4), await presses(1, 11), await presses(2, 0)]).toEqual([1, 1, 1]);
    expect([await presses(1, 2), await presses(2, 6), await presses(3, 0)]).toEqual([0, 0, 0]);
    // The first line alone is cut off at the top.
    list.current?.scrollTo({ row: 6 });
    await view.rerender(scrolled(createElement(Sentence, { onPress: press }), list));
    expect([await presses(0, 1), await presses(0, 6)]).toEqual([1, 0]);
  });

  it("is pressed on its words by a test that finds it by role", async () => {
    const pressed: string[] = [];
    const press = (): void => void pressed.push("link");
    // The middle of the first line is before the link, which starts at its last word.
    const view = await mount(
      createElement(Sentence, { lead: "words before see ", onPress: press }),
      { columns: 20, rows: 4 },
    );
    expect(shown(view).slice(0, 2)).toEqual(["words before see the", "long link end"]);
    await view.user.press(view.getByRole("link"));
    expect(pressed).toEqual(["link"]);
  });
});
