import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "@synthryn/sytui/testing";
import { componentThemeCss, detectEnvironment } from "@synthryn/sytui";
import { APP_PAGES, Showcase, THEMES, type ShowcaseProps } from "../src/index.tsx";
import { ALL_COMPONENT_DOCS } from "../src/docs/docs-registry.ts";
import { DocPage } from "../src/page.tsx";
import { completeTheme } from "../src/theme.ts";

const SIZES = [40, 80, 150] as const;
const before = (view: RenderResult, first: string, second: string): boolean =>
  view.frame().indexOf(first) < view.frame().indexOf(second);
const CLEAR = "{Backspace}".repeat(12);

const mounted: RenderResult[] = [];
afterEach(async () => {
  written.length = 0;
  for (const view of mounted.splice(0)) await view.unmount();
});

const written: string[] = [];

/** Open the theme dropdown in the header and pick `name`. */
async function chooseTheme(view: RenderResult, name: string): Promise<void> {
  await view.user.press(view.getByRole("combobox", { name: "Theme" }));
  await view.user.press(view.getByRole("option", { name }));
}
const clipboard = {
  write: (text: string) => {
    written.push(text);
    return Promise.resolve({
      ok: true as const,
      transport: "osc52" as const,
      acceptance: "unconfirmed" as const,
    });
  },
};

async function mount(
  slug: string,
  columns = 150,
  rows = 60,
  props: ShowcaseProps = {},
): Promise<RenderResult> {
  const view = await render(
    <Showcase renderer="cell" clipboard={clipboard} initialSlug={slug} {...props} />,
    {
      columns,
      rows,
      tailwind: { theme: componentThemeCss() },
    },
  );
  mounted.push(view);
  return view;
}

describe("app pages", () => {
  for (const columns of SIZES) {
    it(`render at ${String(columns)} columns`, async () => {
      const view = await mount(APP_PAGES[0]?.slug ?? "", columns, 80);
      for (const page of APP_PAGES) {
        await view.rerender(
          <Showcase
            key={page.slug}
            renderer="cell"
            initialSlug={page.slug}
            clipboard={clipboard}
          />,
        );
        expect(view.queryByRole("document", { name: page.name }), page.name).not.toBeNull();
        expect(view.frame().includes(page.description.slice(0, 20)), page.name).toBe(true);
        for (const line of view.frame().split("\n"))
          expect(line.length, `${page.name} line at ${String(columns)}`).toBeLessThanOrEqual(
            columns,
          );
      }
    });
  }

  it("lists the tools and the blocks on the overview", async () => {
    const view = await mount("start", 120, 200);
    for (const group of ["Tools", "Blocks"])
      expect(view.queryByRole("link", { name: group }), group).not.toBeNull();
    for (const page of APP_PAGES.filter((entry) => entry.group !== "Start"))
      expect(view.queryByRole("link", { name: `Open ${page.name}` }), page.name).not.toBeNull();
  });
});

describe("token editor", () => {
  it("edits a token live, exports the @theme block and copies it", async () => {
    const view = await mount("token-editor", 150, 120);
    expect(
      view.queryByText(`--color-primary: ${THEMES.dark["--color-primary"]};`, { exact: false }),
    ).not.toBeNull();
    await view.user.press(view.getByRole("option", { name: "ring" }));
    const hex = view.getByRole("textbox", { name: "Hex" });
    await view.user.press(hex);
    await view.user.keyboard(`${CLEAR}#ff0000{Enter}`);
    const edited = { ...THEMES.dark, "--color-ring": "#ff0000" };
    expect(view.queryByText("--color-ring: #ff0000;", { exact: false })).not.toBeNull();
    await view.user.press(view.getByRole("button", { name: "Copy @theme" }));
    expect(written).toEqual([componentThemeCss(completeTheme(edited))]);
    const lines = (written[0] ?? "").split("\n");
    expect([lines[0], lines.at(-1)]).toEqual(["@theme {", "}"]);
    for (const line of lines.slice(1, -1)) expect(line).toMatch(/^ {2}--[a-z][a-z0-9-]*: [^;]+;$/u);
    for (const line of lines.filter((entry) => entry.startsWith("  --color-")))
      expect(line).toMatch(/: #[0-9a-f]{6}([0-9a-f]{2})?;$/u);
    expect(view.queryByText(/Copied the @theme block/u)).not.toBeNull();
    await view.user.press(view.getByRole("button", { name: "Reset Dark tokens" }));
    expect(
      view.queryByText(`--color-ring: ${THEMES.dark["--color-ring"]};`, { exact: false }),
    ).not.toBeNull();
  });

  it("keeps the tokens of each mode apart", async () => {
    const view = await mount("token-editor");
    await view.user.press(view.getByRole("option", { name: "background" }));
    await view.user.press(view.getByRole("textbox", { name: "Hex" }));
    await view.user.keyboard(`${CLEAR}#112233{Enter}`);
    await chooseTheme(view, "Light");
    expect(
      view.queryByText(`--color-background: ${THEMES.light["--color-background"]};`, {
        exact: false,
      }),
    ).not.toBeNull();
    await chooseTheme(view, "Dark");
    expect(view.queryByText("--color-background: #112233;", { exact: false })).not.toBeNull();
  });

  it("picks a preset swatch", async () => {
    const view = await mount("token-editor");
    await view.user.press(view.getByRole("option", { name: "primary" }));
    await view.user.press(view.getByRole("option", { name: /red/iu }));
    expect(view.queryByText("--color-primary: #ef4444;", { exact: false })).not.toBeNull();
  });
});

describe("renderer switch", () => {
  it("is absent without a host that can restart, and asks for the other route with the state", async () => {
    const plain = await mount("button", 80);
    expect(plain.queryByRole("radiogroup", { name: "Renderer" })).toBeNull();
    const asked: { next: string; slug: string; mode: string }[] = [];
    const view = await mount("directory", 80, 40, {
      renderer: "kitty",
      onRendererChange: (next, state) => asked.push({ next, slug: state.slug, mode: state.mode }),
    });
    view.getByRole("radio", { name: "Pixels", checked: true });
    await chooseTheme(view, "Light");
    await view.user.press(view.getByRole("radio", { name: "Cells" }));
    expect(asked).toEqual([{ next: "cell", slug: "directory", mode: "light" }]);
  });

  it("starts from the given state", async () => {
    const view = await mount("editor-layout", 80, 40, {
      renderer: "cell",
      initialMode: "light",
      onRendererChange: () => undefined,
    });
    view.getByRole("radio", { name: "Cells", checked: true });
    expect(view.frame()).toContain("Light");
    expect(view.queryByRole("document", { name: "Editor layout" })).not.toBeNull();
  });
});

describe("settings form", () => {
  it("blocks an invalid submit, then saves and announces a Toast", async () => {
    const view = await mount("settings-form", 150, 140);
    await view.user.press(view.getByRole("button", { name: "Save" }));
    expect(view.queryByText(/^Saved /u)).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    await view.user.press(view.getByRole("textbox", { name: "Email" }));
    await view.user.type("ada@");
    await view.user.press(view.getByRole("button", { name: "Save" }));
    expect(view.queryByText("Enter an email address like", { exact: false })).not.toBeNull();
    expect(view.queryByText(/^Saved /u)).toBeNull();
    await view.user.press(view.getByRole("textbox", { name: "Email" }));
    await view.user.type("example.com");
    // Enter submits from the field; a press on Save would blur it first and the error row would shift the button.
    await view.user.keyboard("{Enter}");
    expect(
      view.queryByText("Saved Ada Lovelace <ada@example.com>", { exact: false }),
    ).not.toBeNull();
    view.getByRole("alert", { name: "Settings saved" });
  });

  it("draws the Bio text area as a field: its text is inset from the label", async () => {
    const view = await mount("settings-form", 150, 140);
    const lines = view.frame().split("\n");
    const label = lines.find((line) => line.includes("Bio")) ?? "";
    const text = lines.find((line) => line.includes("Wrote the first program.")) ?? "";
    expect(text.indexOf("Wrote")).toBeGreaterThan(label.indexOf("Bio"));
  });

  it("reports the switch and the checkbox and resets", async () => {
    const view = await mount("settings-form", 150, 140);
    await view.user.press(view.getByRole("switch", { name: "Product news" }));
    await view.user.press(view.getByRole("switch", { name: "Weekly digest" }));
    expect(view.queryByText("News off, digest on.", { exact: false })).not.toBeNull();
    await view.user.press(view.getByRole("button", { name: "Reset" }));
    expect(view.queryByText("Reset to the defaults", { exact: false })).not.toBeNull();
  });
});

describe("directory", () => {
  it("searches, sorts and selects", async () => {
    const view = await mount("directory");
    expect(view.queryByText("8 of 8 shown, 0 selected")).not.toBeNull();
    expect(before(view, "Ada Lovelace", "Margaret Hamilton")).toBe(true);
    await view.user.press(view.getByRole("columnheader", { name: "Name" }));
    expect(view.queryByRole("columnheader", { name: "Name", sort: "descending" })).not.toBeNull();
    expect(before(view, "Margaret Hamilton", "Ada Lovelace")).toBe(true);
    await view.user.press(view.getByRole("columnheader", { name: /^Team/u }));
    expect(before(view, "Grace Hopper", "Ada Lovelace")).toBe(true);
    await view.user.press(view.getByRole("checkbox", { name: /Ada Lovelace/u }));
    expect(view.queryByText("1 selected", { exact: false })).not.toBeNull();
    await view.user.press(view.getByText("name, role, team or status"));
    await view.user.type("labs");
    expect(view.queryByText("2 of 8 shown, 0 selected")).not.toBeNull();
    expect(view.queryByText("Ada Lovelace")).toBeNull();
    expect(view.queryByText("Edsger Dijkstra")).not.toBeNull();
    await view.user.type("zz");
    expect(view.queryByText("No people match.", { exact: false })).not.toBeNull();
  });

  it("opens the details of a row in a Sheet", async () => {
    const view = await mount("directory", 150, 40);
    expect(view.queryByRole("dialog")).toBeNull();
    await view.user.press(view.getByRole("row", { name: /Grace Hopper/u }));
    expect(view.queryByRole("dialog", { name: "Person details" })).not.toBeNull();
    // The panel slides in from off screen; its text is visible once it has arrived.
    await view.user.advanceTime(400);
    expect(view.queryByText("Role: Admiral", { exact: false })).not.toBeNull();
    await view.user.keyboard("{Escape}");
    await view.user.advanceTime(400);
    expect(view.queryByRole("dialog")).toBeNull();
  });
});

describe("editor layout", () => {
  it("opens files from the tree into tabs and runs the File menu", async () => {
    const view = await mount("editor-layout", 150, 40);
    view.getByRole("tab", { name: "main.ts", selected: true });
    await view.user.press(view.getByRole("treeitem", { name: "app.tsx" }));
    view.getByRole("tab", { name: "app.tsx", selected: true });
    expect(view.frame()).toContain("export function App() {");
    expect(view.queryByText("Opened src/app.tsx")).not.toBeNull();
    await view.user.press(view.getByRole("button", { name: "File" }));
    await view.user.press(view.getByRole("menuitem", { name: "Save" }));
    expect(view.queryByText("Read only: nothing to save")).not.toBeNull();
    await view.user.press(view.getByRole("button", { name: "File" }));
    await view.user.press(view.getByRole("menuitem", { name: "Close tab" }));
    expect(view.queryByRole("tab", { name: "app.tsx" })).toBeNull();
    view.getByRole("tab", { name: "main.ts", selected: true });
    await view.user.press(view.getByRole("button", { name: "File" }));
    await view.user.press(view.getByRole("menuitem", { name: "Close all" }));
    expect(view.queryByText("Open a file from the tree.")).not.toBeNull();
  });

  it("switches tabs and keeps every open file", async () => {
    const view = await mount("editor-layout", 80, 40);
    await view.user.press(view.getByRole("treeitem", { name: "package.json" }));
    await view.user.press(view.getByRole("tab", { name: "main.ts" }));
    expect(view.queryByRole("tab", { name: "main.ts", selected: true })).not.toBeNull();
    expect(view.queryByRole("tab", { name: "package.json", selected: false })).not.toBeNull();
  });
});

const lineWith = (view: RenderResult, text: string): string =>
  view
    .frame()
    .split("\n")
    .find((line) => line.includes(text)) ?? "";

describe("editor code pane", () => {
  const HEAD = "// Start the app";
  const TAIL = "cut off at the pane edge.";
  for (const [columns, rows] of [
    [80, 24],
    [160, 50],
  ] as const) {
    it(`scrolls long lines sideways in ${String(columns)}x${String(rows)}`, async () => {
      const view = await mount("editor-layout", columns, rows);
      // The line is wider than the pane: its start is drawn, its end is not, and a thumb says so.
      expect(lineWith(view, HEAD)).not.toBe("");
      expect(view.frame()).not.toContain(TAIL);
      expect(view.frame()).toContain("━");
      for (const line of view.frame().split("\n")) expect(line.length).toBeLessThanOrEqual(columns);
      await view.user.press(view.getByRole("tab", { name: "main.ts" }));
      // The first Tab shows focus on the clicked tab; the next two reach the pane.
      await view.user.keyboard("{Tab}{Tab}{Tab}");
      await view.user.keyboard("{End}");
      expect(lineWith(view, TAIL)).not.toBe("");
      expect(lineWith(view, TAIL).indexOf(TAIL) + TAIL.length).toBeLessThanOrEqual(columns);
      expect(view.frame()).not.toContain(HEAD);
      await view.user.keyboard("{Home}");
      expect(view.frame()).toContain(HEAD);
      expect(view.frame()).not.toContain(TAIL);
      await view.user.keyboard("{ArrowRight}");
      expect(view.frame()).not.toContain(HEAD);
      await view.user.keyboard("{ArrowLeft}");
      expect(view.frame()).toContain(HEAD);
      // A vertical wheel does not push the code sideways, on the code or on its bar.
      const LINE = "const handle = run(";
      await view.user.scroll(view.getByRole("region", { name: "Code" }), 1);
      await view.user.scroll(view.getByText("━", { exact: false }), 1);
      expect(view.frame()).toContain(LINE);
      // A sideways wheel does, on the code and on the bar.
      await view.user.scroll(view.getByText(LINE, { exact: false }), 0, 3);
      expect(view.frame()).not.toContain(LINE);
      await view.user.scroll(view.getByText("━", { exact: false }), 0, -3);
      expect(view.frame()).toContain(LINE);
    });
  }
});

describe("theme and layout", () => {
  it("changes the theme from the settings page", async () => {
    const view = await mount("settings-form", 150, 140);
    await view.user.press(view.getByRole("combobox", { name: /Colour theme/u }));
    await view.user.press(view.getByRole("option", { name: "Gruvbox" }));
    expect(view.frame()).toContain("Gruvbox");
  });

  for (const [columns, rows] of [
    [80, 24],
    [200, 50],
  ] as const) {
    it(`fits the editor window in ${String(columns)}x${String(rows)}`, async () => {
      const view = await mount("editor-layout", columns, rows);
      expect(view.frame()).toContain("UTF-8");
      expect(view.frame()).toContain("quit");
    });
  }
});

describe("overlay routing", () => {
  it("opens the Team filter popover instead of sorting the Team column", async () => {
    const view = await mount("directory", 150, 60);
    await view.user.press(view.getByRole("combobox", { name: /^Team/u }));
    expect(view.queryByRole("listbox", { name: "Teams" })).not.toBeNull();
    expect(view.queryByRole("columnheader", { name: /^Team/u, sort: "ascending" })).toBeNull();
  });
});

describe("header", () => {
  it("keeps its controls off the window edges and its title and placeholder whole", async () => {
    for (const columns of [80, 150]) {
      const view = await mount("keyboard", columns, 40, { onRendererChange: () => undefined });
      const lines = view.frame().split("\n");
      // The top padding row holds no content, only the outline of the controls' ring.
      expect(lines[0], `top row at ${String(columns)}`).toMatch(/^[\s╭╮─]*$/u);
      const row = lines.find((line) => line.includes("Dark")) ?? "";
      // The ring takes the outer of the two padding cells and leaves the edge itself blank.
      expect(row.trimEnd().length, `ring gap at ${String(columns)}`).toBeLessThanOrEqual(
        columns - 1,
      );
      expect(
        row.replaceAll("│", " ").trimEnd().length,
        `right gap at ${String(columns)}`,
      ).toBeLessThanOrEqual(columns - 2);
      expect(row).toMatch(/SyTUI/u);
      expect(row).toMatch(/Search( components)?(?: |$)/u);
    }
    const tiny = await mount("keyboard", 20, 12);
    expect(tiny.frame().split("\n").slice(0, 4).join("\n")).toContain("Search");
  });
});

describe("terminal environment", () => {
  const environment = detectEnvironment({
    environment: {
      TERM_PROGRAM: "ghostty",
      TMUX: "/tmp/tmux-1/default,1,0",
      SSH_TTY: "/dev/pts/1",
    },
  });

  it("shows each detected field with its confidence and source", async () => {
    const view = await mount("terminal-environment", 150, 60, { environment });
    const frame = view.frame().replace(/\s+/gu, " ");
    expect(frame).toContain("multiplexer tmux declared TMUX");
    expect(frame).toContain("ssh true declared SSH_TTY");
    expect(frame).toContain("terminal ghostty inferred TERM_PROGRAM=ghostty");
  });

  it("detects from the process environment when none is given", async () => {
    const view = await mount("terminal-environment");
    expect(view.frame()).toContain("graphics renderer");
  });

  it("copies the report and reports the notification route", async () => {
    const sent: string[] = [];
    const view = await mount("terminal-environment", 150, 60, {
      environment,
      notify: (options) => {
        sent.push(options.title);
        return Promise.resolve({
          emitted: true as const,
          route: "osc9" as const,
          wrap: "tmux" as const,
          bell: false,
          acceptance: "unconfirmed" as const,
        });
      },
    });
    await view.user.press(view.getByRole("button", { name: "Copy report" }));
    expect(written).toHaveLength(1);
    expect(written[0]).toContain(
      "terminal: ghostty (inferred, TERM_PROGRAM=ghostty (may be carried over))",
    );
    expect(written[0]).toContain("multiplexer: tmux (declared, TMUX)");
    await view.user.press(view.getByRole("button", { name: "Send test notification" }));
    expect(sent).toEqual(["SyTUI"]);
    expect(view.queryByText(/Sent over osc9 through tmux/u)).not.toBeNull();
  });
});

describe("props table", () => {
  it("keeps a long default out of its column, whole beside the word default", async () => {
    const doc = ALL_COMPONENT_DOCS.find((entry) => entry.slug === "keyboard");
    if (doc === undefined) throw new Error("no keyboard doc");
    const view = await render(<DocPage doc={doc} />, {
      columns: 150,
      rows: 200,
      tailwind: { theme: componentThemeCss() },
    });
    mounted.push(view);
    await view.user.press(view.getByRole("tab", { name: "Props" }));
    const lines = view.frame().split("\n");
    const name = lines.findIndex((line) => line.trimStart().startsWith("className"));
    const next = lines.findIndex(
      (line, index) => index > name && line.trimStart().startsWith("style"),
    );
    expect(name).toBeGreaterThan(-1);
    // Name row, default line(s), the row padding and the rule below: a handful of rows, not the seven of a squeezed column.
    expect(next - name).toBeLessThanOrEqual(6);
    // The default folds at spaces and hyphens inside its own cell; whitespace is not part of what it says.
    const cell = lines.slice(name, next).join("").replace(/\s+/gu, "");
    expect(cell).toContain('Default"w-fitrounded-mdbg-mutedpx-2text-foregroundring-1ring-border"');
  });
});
