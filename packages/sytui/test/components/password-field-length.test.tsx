import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { mount, unmountAll } from "./support.ts";

/** What any text field holds, in bytes of UTF-8. */
const HELD = 16_384;

/** A focused password field, what `onChange` was given and what `onInputCut` was told. */
async function password(props: Readonly<Record<string, unknown>> = {}, defaultValue = "") {
  const seen: string[] = [];
  const cuts: unknown[] = [];
  const view = await mount(
    h(
      TextField,
      {
        type: "password",
        autoFocus: true,
        "aria-label": "Key",
        defaultValue,
        onChange: (value) => void seen.push(value),
      },
      h(Input, {
        ...props,
        onInputCut: ({ droppedBytes, limitBytes, maxLength }) =>
          void cuts.push({ droppedBytes, limitBytes, maxLength }),
      }),
    ),
    { columns: 80, rows: 12, painted: true },
  );
  return { view, seen, cuts };
}

const LINES = Array.from(
  { length: 190 },
  (_, line) => `${String(line).padStart(4, "0")}${"k".repeat(60)}`,
);
const KEY = ["-----BEGIN PRIVATE KEY-----", ...LINES, "-----END PRIVATE KEY-----"];

describe("a long secret pasted into a password field", () => {
  afterEach(unmountAll);

  it.each([
    ["LF", "\n"],
    ["CRLF", "\r\n"],
  ])("arrives whole at 12 KB, with a space for each %s and none at the end", async (_name, end) => {
    const { view, seen, cuts } = await password();
    await view.user.paste(`${KEY.join(end)}${end}`);
    expect(seen).toEqual([KEY.join(" ")]);
    expect(seen[0]?.length).toBeGreaterThan(12_000);
    expect(cuts).toEqual([]);
    expect(view.frame()).toContain("•");
    expect(view.frame()).not.toMatch(/k|PRIVATE/u);
  });

  it("keeps its line breaks with rawPaste", async () => {
    const { view, seen } = await password({ rawPaste: true });
    const key = `${KEY.join("\n")}\n`;
    await view.user.paste(key);
    await view.user.keyboard("{Ctrl+z}{Ctrl+y}");
    expect(seen).toEqual([key, "", key]);
    expect(view.frame()).not.toMatch(/k|PRIVATE/u);
  });

  it.each([
    ["one-byte", "x".repeat(HELD)],
    ["three-byte", `${"漢".repeat(5461)}x`],
  ])(
    "fits at exactly the limit in %s characters, and undo and redo take it",
    async (_name, all) => {
      const { view, seen, cuts } = await password();
      await view.user.paste(all);
      await view.user.keyboard("{Ctrl+z}{Ctrl+y}");
      expect(seen).toEqual([all, "", all]);
      expect(cuts).toEqual([]);
    },
  );

  it("is refused whole one byte over, which is said without its length", async () => {
    const { view, seen, cuts } = await password();
    await view.user.paste("before");
    await view.user.paste("x".repeat(HELD - 5));
    expect(seen).toEqual(["before"]);
    expect(cuts).toEqual([{ droppedBytes: HELD - 5, limitBytes: HELD, maxLength: undefined }]);
    await view.findByText(/Paste not inserted: the field holds at most 16384 bytes/u);
    expect(view.frame()).not.toContain(String(HELD - 5));
    await view.user.keyboard("{Ctrl+z}");
    expect(seen).toEqual(["before", ""]);
  });

  it("may be as long as the text it replaces leaves room for", async () => {
    const { view, seen, cuts } = await password({}, "old");
    await view.user.keyboard("{Shift+Home}");
    await view.user.paste("x".repeat(HELD));
    expect(seen.map((value) => value.length)).toEqual([HELD]);
    expect(cuts).toEqual([]);
  });

  it("is refused whole over the field's own maxLength", async () => {
    const { view, seen, cuts } = await password({ maxLength: 8 });
    await view.user.paste("123456789");
    expect(seen).toEqual([]);
    expect(cuts).toEqual([{ droppedBytes: 9, limitBytes: HELD, maxLength: 8 }]);
    await view.findByText(/Paste not inserted: the field holds at most 8 characters/u);
  });
});

/** The first and last cell of the row of bullets. */
function bullets(frame: string): { row: number; first: number; last: number } {
  const rows = frame.split("\n");
  const row = rows.findIndex((line) => line.includes("•"));
  const line = rows[row] ?? "";
  return { row, first: line.indexOf("•"), last: line.lastIndexOf("•") };
}

describe("a password longer than the bullets drawn", () => {
  afterEach(unmountAll);

  const LONG = "x".repeat(12_000);
  const TAIL = "0123456789";

  it("takes a click at its end and at its start where the pointer is", async () => {
    const { view, seen } = await password();
    await view.user.paste(`${LONG}${TAIL}`);
    const end = bullets(view.frame());
    await view.user.pointer({ row: end.row, column: end.last - 2 });
    await view.user.type("A");
    expect(seen.at(-1)).toBe(`${LONG}0123456A789`);
    await view.user.keyboard("{Home}");
    const start = bullets(view.frame());
    await view.user.pointer({ row: start.row, column: start.first + 3 });
    await view.user.type("B");
    expect(seen.at(-1)).toBe(`xxxB${LONG.slice(3)}0123456A789`);
  });

  it("shows the caret where the next character goes", async () => {
    const { view, seen } = await password();
    await view.user.paste(`${LONG}${TAIL}`);
    const end = bullets(view.frame()).last;
    expect(view.cursor()?.column).toBe(end + 1);
    await view.user.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft}");
    expect(view.cursor()?.column).toBe(end - 2);
    await view.user.type("A");
    expect(seen.at(-1)).toBe(`${LONG}0123456A789`);
  });
});
