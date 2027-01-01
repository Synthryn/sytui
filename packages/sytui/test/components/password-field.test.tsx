import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import { FieldError } from "../../src/components/field-error/field-error.ts";
import { Form } from "../../src/components/form/index.ts";
import type { SytuiClipboard } from "../../src/capabilities.ts";
import { Label } from "../../src/components/label/label.ts";
import { TextArea } from "../../src/components/text-area/text-area.ts";
import { Input, TextField } from "../../src/components/text-field/index.ts";
import { TextInputController, TextSelectionController } from "../../src/controllers/index.ts";
import { createHostedApp, run } from "../../src/react-app.ts";
import { createDirectRoot } from "../../src/react/index.ts";
import { installCopyOnSelect } from "../../src/terminal-services/copy-on-select.ts";
import type { RenderOptions } from "../../src/testing.ts";
import { TestInputStream, TestOutputStream } from "../../src/testing-streams.ts";
import { appOptions, TestInput, TestOutput } from "../public-facade-fixtures.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

type Props = Parameters<typeof TextField>[0];

const SECRET = "hunter two";
const HIDDEN = "•".repeat(SECRET.length);

const field = (props: Props = {}, input: ReactNode = h(Input)): ReactElement =>
  h(TextField, { type: "password", autoFocus: true, ...props }, h(Label, null, "Token"), input);

/** A field that keeps what `onChange` was given. */
async function typing(props: Props = {}, options?: RenderOptions) {
  const seen: string[] = [];
  const view = await mount(field({ onChange: (value) => void seen.push(value), ...props }), {
    columns: 40,
    rows: 6,
    ...options,
  });
  return { view, last: () => seen.at(-1), seen };
}

const bulletsOf = (view: Mounted): string => (view.frame().match(/•/gu) ?? []).join("");

/** The cell of the first bullet or star. */
function firstBullet(view: Mounted, glyph = "•") {
  const rows = view.frame().split("\n");
  const row = rows.findIndex((line) => line.includes(glyph));
  return { row, column: rows[row]?.indexOf(glyph) ?? -1 };
}

/** An SGR mouse report for a cell. */
const mouse = (code: number, x: number, y: number, final = "M"): Buffer =>
  Buffer.from(`\u001b[<${code};${x + 1};${y + 1}${final}`);

const refuse = (): void => {
  throw new Error("refused");
};

/** What was written, bytes as text. */
const printable = (chunk: unknown): string =>
  chunk instanceof Uint8Array ? Buffer.from(chunk).toString() : String(chunk);

const printed = (value: unknown): string =>
  JSON.stringify(value, (_key, part: unknown) =>
    typeof part === "bigint" ? part.toString() : part,
  ) ?? "";

function Toggled({ seen, initial }: { seen: string[]; initial: string }): ReactElement {
  const [shown, setShown] = useState(false);
  return h(
    "div",
    {
      onKeyDown: (event: { key: string }) => {
        if (event.key === "F2") setShown((now) => !now);
      },
    },
    field({
      type: shown ? "text" : "password",
      defaultValue: initial,
      onChange: (value) => void seen.push(value),
    }),
  );
}

describe("what a password field shows", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await unmountAll();
  });

  it.each(["cell", "kitty"] as const)(
    "draws one bullet for each character a person sees, on the %s route",
    async (renderer) => {
      const { view } = await typing({ defaultValue: "a👨‍👩‍👧é漢" }, { renderer });
      expect(bulletsOf(view)).toBe("••••");
      expect(view.frame()).not.toMatch(/[é漢👨]/u);
    },
  );

  it("draws stars where the terminal shows ASCII only, and a click still finds the character", async () => {
    const { view, last } = await typing(
      { defaultValue: "漢é78" },
      { styleEnvironment: { ascii: true } },
    );
    expect(view.frame()).toContain("****");
    expect(view.frame()).not.toContain("•");
    const { row, column } = firstBullet(view, "*");
    await view.user.pointer({ column: column + 2, row });
    await view.user.type("X");
    expect(last()).toBe("漢éX78");
  });

  it("puts the caret between bullets, whatever is under them", async () => {
    const { view, last } = await typing({ defaultValue: "漢👨‍👩‍👧é7" });
    const { row, column } = firstBullet(view);
    await view.user.pointer({ column: column + 2, row });
    await view.user.type("X");
    expect(last()).toBe("漢👨‍👩‍👧Xé7");
  });

  it("scrolls by bullets, not by the width of the value", async () => {
    const { view } = await typing({ defaultValue: "漢".repeat(18) }, { columns: 30 });
    expect(bulletsOf(view)).toBe("•".repeat(18));
  });

  it("takes the value as one word for jumps, a double click and word deletion", async () => {
    const { view, last } = await typing({ defaultValue: "one, two three" });
    await view.user.keyboard("{Ctrl+ArrowLeft}X");
    expect(last()).toBe("Xone, two three");
    await view.user.keyboard("{Ctrl+ArrowRight}Y");
    expect(last()).toBe("Xone, two threeY");
    await view.user.keyboard("{Ctrl+w}");
    expect(last()).toBe("");
    await view.user.type("four five");
    const { row, column } = firstBullet(view);
    await view.user.pointer({ column: column + 1, row, clickCount: 2 });
    await view.user.type("z");
    expect(last()).toBe("z");
  });

  it("undoes typed words together, and a Backspace takes a whole bullet", async () => {
    const { view, last } = await typing();
    await view.user.type("one two");
    await view.user.keyboard("{Ctrl+z}");
    expect(last()).toBe("");
    await view.user.paste("ae\u0301");
    await view.user.keyboard("{Backspace}");
    expect(last()).toBe("a");
  });

  it("does not hide the placeholder", async () => {
    const view = await mount(field({}, h(Input, { placeholder: "From the mail" })));
    expect(view.frame()).toContain("From the mail");
  });

  it("hides the value of a TextArea too", async () => {
    const view = await mount(field({ defaultValue: "one two\nthree" }, h(TextArea)));
    expect(view.frame()).not.toContain("one");
    expect(bulletsOf(view)).toHaveLength(13);
  });

  it.each<readonly [string, Props]>([
    ["controlled", { value: SECRET, onChange: () => {} }],
    ["uncontrolled", { defaultValue: SECRET }],
    ["read-only", { defaultValue: SECRET, isReadOnly: true }],
    ["disabled", { defaultValue: SECRET, isDisabled: true }],
    ["invalid", { defaultValue: SECRET, isInvalid: true }],
  ])("hides the value of a field that is %s", async (_name, props) => {
    const view = await mount(field(props));
    expect(view.frame()).toContain(HIDDEN);
    expect(printed(view.accessibility())).not.toContain("hunter");
  });
});

describe("where a password does not go", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await unmountAll();
  });

  it("is in no native mutation, typed or set", () => {
    let nodes = 1n;
    let transactions = 1n;
    const root = createDirectRoot({
      nodeAllocator: { next: () => ({ session: 1n, node: nodes++, generation: 1n }) },
      transactionAllocator: { allocate: () => transactions++ },
      onError: (error) => {
        throw error;
      },
    });
    const taken: unknown[] = [];
    const show = (props: Record<string, unknown>): void => {
      root.render(h("input" as string, { type: "password", ...props }));
      taken.push(root.take()?.operations);
    };
    show({ value: SECRET });
    show({ value: `${SECRET}!` });
    show({ value: `${SECRET}!`, className: "font-bold" });
    show({ key: "b", defaultValue: SECRET });
    expect(printed(taken)).toContain(HIDDEN);
    expect(printed(taken)).not.toContain("hunter");
  });

  it("is not in the terminal's bytes, the test queries, the accessibility tree or the log", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-password-"));
    const log = join(directory, "log");
    try {
      vi.stubEnv("SYTUI_LOG", `trace,file=${log}`);
      const write = vi.spyOn(TestOutputStream.prototype, "write");
      const frames: unknown[] = [];
      const failures: unknown[] = [];
      const cuts: unknown[] = [];
      const input = h(Input, { maxLength: 12, onInputCut: (event) => void cuts.push(event) });
      const view = await mount(
        h("div", null, field({}, input), h(Button, { onPress: refuse }, "Go")),
        {
          onError: (error) => void failures.push(error),
          onFrameAccessibility: (frame) => void frames.push(frame),
        },
      );
      await view.user.paste("hunter-two");
      await view.user.paste("hunter-two-and-more");
      await view.user.keyboard("{Tab}{Enter}");
      expect(cuts).toHaveLength(1);
      expect(failures).toHaveLength(1);
      const written = write.mock.calls.map(([chunk]) => printable(chunk)).join("");
      expect(written).toContain("•");
      for (const out of [
        written,
        printed(frames),
        printed(cuts),
        printed(view.accessibility()),
        readFileSync(log, "utf8"),
        view.frame(),
        view.ansi(),
        view.html(),
      ]) {
        expect(out).not.toMatch(/hunter/u);
      }
      expect(view.queryByText(/hunter/u)).toBeNull();
      const node = view.accessibility().nodes.find(({ role }) => role === "textbox");
      expect(node).toMatchObject({ name: "Token", value: null, redacted: true });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("is not in what linear mode writes, not even its length", async () => {
    vi.stubEnv("TERM", "xterm-256color");
    const write = vi.spyOn(TestOutputStream.prototype, "write");
    const input = new TestInputStream(80, 24);
    const element = h("div", null, field(), h(Button, null, "Go"));
    const app = run(element, {
      linear: true,
      advanced: { input, output: new TestOutputStream(80, 24) },
    });
    await app.whenIdle();
    input.feed("hunter-two");
    await app.whenIdle();
    input.feed("\t");
    await app.whenIdle();
    app.exit();
    await app.waitUntilExit();
    const written = write.mock.calls.map(([chunk]) => printable(chunk)).join("");
    expect(written).toContain("Token: hidden");
    expect(written).not.toMatch(/[•*]|hunter|10/u);
  });

  it("gives a drag over the page nothing to copy, and copy on select writes nothing", async () => {
    const selection = new TextSelectionController({ active: true });
    const write = vi.fn<SytuiClipboard["write"]>();
    const stop = installCopyOnSelect(selection, { write }, () => true);
    const input = new TestInput();
    const output = new TestOutput();
    output.rows = 12;
    const app = createHostedApp({
      ...appOptions(input, output),
      element: h(
        "div",
        null,
        h("div", null, h("span" as string, { selectable: true }, "above")),
        h("input" as string, {
          type: "password",
          defaultValue: SECRET,
          selectable: true,
        }),
        h("div", null, h("span" as string, { selectable: true }, "below")),
      ),
      textSelection: selection,
    });
    await app.start();
    await app.whenIdle();
    const drag = async (from: number, to: number, column: number): Promise<string> => {
      for (const report of [mouse(0, 0, from), mouse(32, column, to), mouse(0, column, to, "m")])
        input.emit("data", report);
      await app.whenIdle();
      return selection.copy();
    };
    expect(await drag(0, 2, 4)).toMatch(/^above\s+below$/u);
    await drag(1, 1, 6);
    expect(write.mock.calls.map(([text]) => text)).toEqual([
      expect.stringMatching(/^above\s+below$/u),
    ]);
    stop();
    await app.close();
  });

  it("copies and cuts nothing, keeps the selected text, and typing still replaces it", async () => {
    const written: string[] = [];
    const { view, last, seen } = await typing(
      { defaultValue: SECRET },
      { onError: () => written.push("error") },
    );
    await view.user.keyboard("{Ctrl+Shift+a}{Ctrl+x}");
    expect(seen).toEqual([]);
    expect(bulletsOf(view)).toBe(HIDDEN);
    await view.user.type("n");
    expect(last()).toBe("n");
    const controller = new TextInputController({ value: SECRET, masked: true });
    controller.setSelection(0, SECRET.length);
    expect(controller.snapshot.selectedText).toBe("");
    expect(controller.copy()).toEqual({ ok: true, value: "" });
    controller.cut((text) => written.push(text) > 0);
    expect(controller.snapshot.value).toBe(SECRET);
    expect(written).toEqual([]);
  });

  it("pastes, undoes and redoes in the field, and leaves nothing for another one", async () => {
    const seen: string[] = [];
    const other: string[] = [];
    const view = await mount(
      h(
        "div",
        null,
        field({ onChange: (value) => void seen.push(value) }),
        h(TextField, { "aria-label": "Other", onChange: (v) => void other.push(v) }, h(Input)),
      ),
    );
    await view.user.paste(SECRET);
    await view.user.keyboard("{Ctrl+a}{Ctrl+k}");
    expect(seen.at(-1)).toBe("");
    await view.user.keyboard("{Ctrl+z}");
    expect(seen.at(-1)).toBe(SECRET);
    await view.user.keyboard("{Ctrl+z}{Ctrl+y}");
    expect(seen.at(-1)).toBe(SECRET);
    await view.user.keyboard("{Ctrl+u}{Tab}{Ctrl+y}{Ctrl+z}{Ctrl+v}");
    expect(other).toEqual([]);
    expect(view.frame()).not.toContain("hunter");
  });

  it("reaches the form's data, and no message SyTUI builds", async () => {
    const submitted: unknown[] = [];
    const view = await mount(
      h(
        Form,
        { "aria-label": "Sign in", onSubmit: (data: unknown) => void submitted.push(data) },
        h(
          TextField,
          { type: "password", name: "token", isRequired: true, autoFocus: true },
          h(Label, null, "Token"),
          h(Input),
          h(FieldError),
        ),
      ),
    );
    await view.user.type(SECRET);
    await view.user.keyboard("{Enter}");
    expect(printed(submitted)).toContain(`"token":"${SECRET}"`);
    await view.user.keyboard("{Ctrl+u}{Enter}");
    expect(submitted).toHaveLength(1);
    expect(printed(view.accessibility())).not.toContain("hunter");
    expect(view.accessibility().nodes.some(({ state }) => state.invalid === true)).toBe(true);
  });
});

describe("showing and hiding the value while the app runs", () => {
  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await unmountAll();
  });

  it("keeps the value, the caret and the focus", async () => {
    const seen: string[] = [];
    const view = await mount(h(Toggled, { seen, initial: "漢é78" }));
    await view.user.keyboard("{ArrowLeft}{F2}");
    expect(view.frame()).toContain("漢é78");
    await view.user.type("X");
    expect(seen.at(-1)).toBe("漢é7X8");
    await view.user.keyboard("{F2}");
    expect(bulletsOf(view)).toBe("•".repeat(5));
    expect(view.frame()).not.toContain("漢");
    await view.user.type("Y");
    expect(seen.at(-1)).toBe("漢é7XY8");
  });

  it("follows the caret at the new width", async () => {
    const view = await mount(h(Toggled, { seen: [], initial: "漢".repeat(18) }), { columns: 30 });
    await view.user.keyboard("{F2}");
    expect(view.frame()).toContain("漢");
    await view.user.keyboard("{F2}");
    expect(bulletsOf(view)).toBe("•".repeat(18));
  });

  it("follows ordinary rules once shown, without the undo steps taken while hidden", async () => {
    const seen: string[] = [];
    const view = await mount(h(Toggled, { seen, initial: "" }));
    await view.user.paste("old secret");
    await view.user.keyboard("{Ctrl+u}");
    await view.user.type("new one");
    await view.user.keyboard("{F2}{Ctrl+z}{Ctrl+z}");
    expect(view.frame()).toContain("new one");
    expect(view.frame()).not.toContain("old secret");
    await view.user.keyboard("{Ctrl+ArrowLeft}X");
    expect(seen.at(-1)).toBe("new Xone");
  });

  it("shows a field without focus from its start", async () => {
    const wide = "漢".repeat(18);
    const element = (type: "text" | "password"): ReactElement =>
      h("div", null, field({ type, defaultValue: wide }), h(Button, { autoFocus: false }, "Next"));
    const view = await mount(element("text"), { columns: 30 });
    await view.user.keyboard("{Tab}");
    await view.rerender(element("password"));
    expect(bulletsOf(view)).toBe("•".repeat(18));
  });
});
