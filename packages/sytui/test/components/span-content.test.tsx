import { createElement as h, Fragment, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Badge } from "../../src/components/badge/index.ts";
import { render, type RenderResult } from "../../src/testing.ts";

const open: RenderResult[] = [];
const mount = async (element: ReactNode): Promise<RenderResult> => {
  const result = await render(element);
  open.push(result);
  return result;
};

const Word = (): string => "word";

/** A component that draws text until pressed, then an element. */
function Later({ back }: { back?: boolean }): ReactNode {
  const [on, setOn] = useState(false);
  return h(
    Fragment,
    null,
    on ? h("b", null, "bold") : "plain",
    h("button", { onPress: () => setOn(back === true ? !on : true) }, "flip"),
  );
}

const yesOrNo = (ok: boolean): ReactNode => (ok ? h("b", null, "yes") : "no");
const sentence = (tag: string, ok: boolean): ReactNode =>
  h(tag, null, "say ", h("span", null, yesOrNo(ok)), " now");
const bracketed = (children: ReactNode): ReactNode =>
  h("p", null, "[", h("span", null, children), "]");

const lines = (result: RenderResult): string => result.frame().trimEnd();

describe("what a span holds", () => {
  afterEach(async () => {
    for (const result of open.splice(0)) await result.unmount();
  });

  it.each([
    ["a component", h(Badge, null, "new")],
    ["a component that draws text", h(Word, null)],
    ["a fragment", h(Fragment, null, "frag")],
  ])("draws %s", async (_name, child) => {
    const result = await mount(h("div", null, h("span", null, "a ", child)));
    expect(lines(result)).toMatch(/a\s+▐?(new|word|frag)/u);
  });

  it.each(["p", "div", "label", "button"])(
    "follows its content between text and elements inside <%s>",
    async (tag) => {
      const result = await mount(sentence(tag, false));
      expect(lines(result)).toContain("say no now");
      for (const [ok, word] of [
        [true, "yes"],
        [false, "no"],
        [true, "yes"],
        [false, "no"],
      ] as const) {
        await result.rerender(sentence(tag, ok));
        expect(lines(result)).toContain(`say ${word} now`);
      }
    },
  );

  it("changes from nothing and from two strings to an element and back", async () => {
    const result = await mount(bracketed(null));
    for (const [children, shown] of [
      [h("b", null, "x"), "[x]"],
      [["y", "z"], "[yz]"],
      [h(Fragment, null), "[]"],
      [0, "[0]"],
      [h(Word, null), "[word]"],
    ] as const) {
      await result.rerender(bracketed(children));
      expect(lines(result)).toBe(shown);
    }
  });

  it("follows a component inside that later draws something else", async () => {
    const result = await mount(h("p", null, h("span", null, h(Later, { back: true }))));
    expect(lines(result)).toContain("plain");
    await result.user.press(result.getByRole("button"));
    expect(lines(result)).toContain("bold");
    await result.user.press(result.getByRole("button"));
    expect(lines(result)).toContain("plain");
  });

  it("keeps the focus of a span that starts to hold an element", async () => {
    const pressed: string[] = [];
    const tree = (ok: boolean): ReactNode =>
      h(
        "div",
        null,
        h("button", null, "first"),
        h(
          "span",
          { tabIndex: 0, role: "button", "aria-label": "s", onPress: () => pressed.push("s") },
          yesOrNo(ok),
        ),
      );
    const result = await mount(tree(false));
    await result.user.keyboard("{Tab}{Tab}");
    expect(result.focused()?.name).toBe("s");
    await result.rerender(tree(true));
    await result.user.keyboard("{Enter}");
    expect(pressed).toEqual(["s"]);
    expect(result.focused()?.name).toBe("s");
  });
});
