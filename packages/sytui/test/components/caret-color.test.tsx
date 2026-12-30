import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, Input, TextArea } from "../../src/components/index.ts";
import { TextField } from "../../src/components/text-field/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { TestOutputStream } from "../../src/testing-streams.ts";
import { mount, unmountAll } from "./support.ts";

/** Mounts `element` and collects what it writes about the terminal cursor's colour. */
async function colours(element: ReactElement) {
  const write = vi.spyOn(TestOutputStream.prototype, "write");
  const view = await mount(element, {
    columns: 40,
    rows: 8,
    tailwind: { theme: `${componentThemeCss()}\n@theme { --color-brand: #00ff00; }` },
  });
  /** OSC 12 sets the colour, OSC 112 puts the terminal's own back. */
  const written = () =>
    write.mock.calls
      .map(([bytes]) =>
        bytes instanceof Uint8Array ? Buffer.from(bytes).toString() : String(bytes),
      )
      .join("")
      .split("\u001b]")
      .slice(1)
      .flatMap((sequence) => /^(?:12;#[0-9a-f]{6}|112)/u.exec(sequence) ?? []);
  return { view, written };
}

const field = (input: ReactElement) =>
  h(
    "div",
    null,
    h(TextField, { "aria-label": "Name", autoFocus: true }, input),
    h(Button, null, "Go"),
  );

describe("caret colour", () => {
  afterEach(async () => {
    await unmountAll();
    vi.restoreAllMocks();
  });

  it.each([
    ["Input", field(h(Input, { className: "caret-[#ff0000]" })), "12;#ff0000"],
    ["Input, theme colour", field(h(Input, { className: "caret-brand" })), "12;#00ff00"],
    ["TextArea", field(h(TextArea, { className: "caret-[#ff0000]" })), "12;#ff0000"],
    ["input", h("input", { autoFocus: true, className: "caret-[#ff0000]" }), "12;#ff0000"],
  ])("sets the class's colour on %s", async (_, element, colour) => {
    const { written } = await colours(element);
    expect(written().at(-1)).toBe(colour);
  });

  it("gives the cursor back when focus leaves the field", async () => {
    const { view, written } = await colours(field(h(Input, { className: "caret-[#ff0000]" })));
    await view.user.keyboard("{Tab}");
    expect(written().at(-1)).toBe("112");
    await view.user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(written().at(-1)).toBe("12;#ff0000");
  });
});
