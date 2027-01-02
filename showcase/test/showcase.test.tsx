import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "@synthryn/sytui/testing";
import { componentThemeCss } from "@synthryn/sytui";
import { ALL_COMPONENT_DOCS, COMPONENT_DOCS, GROUP_ORDER } from "../src/docs/docs-registry.ts";
import {
  AfterProof,
  ENTRIES,
  Showcase,
  THEME_IDS,
  THEME_INFO,
  filterDocs,
  type Entry,
} from "../src/index.tsx";
import { Footer } from "../src/shell.tsx";

const SIZES = [40, 80, 150] as const;
const LETTERS = Array.from({ length: 26 }, (_, index) => String.fromCodePoint(97 + index));

const mounted: RenderResult[] = [];
afterEach(async () => {
  written.length = 0;
  for (const view of mounted.splice(0)) await view.unmount();
});

const written: string[] = [];

async function mount(columns: number, rows = 60, slug?: string): Promise<RenderResult> {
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
  const view = await render(
    // `frame()` is a frame of cells, so the page is laid out for cells.
    <Showcase
      renderer="cell"
      clipboard={clipboard}
      {...(slug === undefined ? {} : { initialSlug: slug })}
    />,
    {
      columns,
      rows,
      tailwind: { theme: componentThemeCss() },
    },
  );
  mounted.push(view);
  return view;
}

/** The column after the last one a drawn element takes. */
function endColumn(bounds: { column: number; width: number } | null): number {
  return bounds === null ? Number.POSITIVE_INFINITY : bounds.column + bounds.width;
}

/** The shortest query of at most two letters whose first result is `doc`. */
function twoLetterQuery(doc: Entry): string | undefined {
  const queries = LETTERS.flatMap((first) => [first, ...LETTERS.map((second) => first + second)]);
  return queries.find((query) => filterDocs(ENTRIES, query)[0] === doc);
}

/** Go to the search field and type. */
async function search(view: RenderResult, query: string): Promise<void> {
  await view.user.press(view.getByRole("searchbox", { name: "Search components" }));
  await view.user.keyboard(query);
}

/** Type a query, then press Enter as its own keystroke. */
async function submit(view: RenderResult, query: string): Promise<void> {
  await search(view, query);
  await view.user.keyboard("{Enter}");
}

const page = (view: RenderResult, name: string) => view.queryByRole("document", { name }) !== null;

describe("filter", () => {
  it("keeps the registry order for a blank query and finds nothing for noise", () => {
    expect(filterDocs(ENTRIES, "  ")).toEqual([...ENTRIES]);
    expect(filterDocs(ENTRIES, "qzx")).toEqual([]);
    expect(filterDocs(ENTRIES, "scroll area")[0]?.name).toBe("ScrollPanel");
    expect(filterDocs(ENTRIES, "draw")[0]?.name).toBe("Sheet");
    expect(filterDocs(ENTRIES, "collaps").map((doc) => doc.name)).toContain("Disclosure");
  });

  it("reaches every component with at most two letters and Enter", () => {
    for (const doc of ENTRIES) {
      const query = twoLetterQuery(doc);
      expect(query?.length, `${doc.name} has no two-letter query`).toBeLessThanOrEqual(2);
    }
  });
});

describe("page grouping", () => {
  it("documents every doc module as a section of exactly one page", () => {
    const root = fileURLToPath(new URL("../src/docs", import.meta.url));
    const modules = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) =>
      file.endsWith(".doc.tsx"),
    );
    expect(ALL_COMPONENT_DOCS).toHaveLength(modules.length);
    const slugs = ALL_COMPONENT_DOCS.map((doc) => doc.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const family of COMPONENT_DOCS) {
      for (const part of family.parts ?? []) expect(part.parts, part.name).toBeUndefined();
    }
  });

  it("searches the parts of a page by name", () => {
    expect(filterDocs(ENTRIES, "MenuItem")[0]?.slug).toBe("menu");
    expect(filterDocs(ENTRIES, "TableBody")[0]?.slug).toBe("table");
  });

  it("opens the menu from the trigger on the Menu page", async () => {
    const view = await mount(110, 200, "menu");
    // The first "Actions" button is the playground's trigger; the grid repeats the name below.
    const [trigger] = view.getAllByRole("button", { name: "Actions" });
    if (trigger === undefined) throw new Error("no trigger");
    // The grid below holds a menu open for the picture; only the trigger moves the focus into one.
    expect(view.focused()?.name).not.toBe("Rename");
    await view.user.press(trigger);
    expect(view.focused()?.name).toBe("Rename");
  });
});

describe("sidebar", () => {
  it("lists one entry per page and none for the parts it owns", async () => {
    const view = await mount(120, 120, "button");
    for (const family of COMPONENT_DOCS) {
      expect(view.queryByRole("link", { name: family.name }), family.name).not.toBeNull();
      for (const part of family.parts ?? [])
        expect(view.queryByRole("link", { name: part.name }), part.name).toBeNull();
    }
  });

  it("heads every group that has components", async () => {
    const view = await mount(120, 120, "button");
    for (const group of GROUP_ORDER) {
      if (!COMPONENT_DOCS.some((doc) => doc.group === group)) continue;
      expect(view.queryByRole("heading", { name: group }), group).not.toBeNull();
    }
  });

  it("opens a page with a click", async () => {
    const view = await mount(120, 120, "button");
    await view.user.press(view.getByRole("link", { name: "Slider" }));
    expect(page(view, "Slider")).toBe(true);
  });

  it("walks the list with the arrow keys and Enter", async () => {
    const view = await mount(120, 60, "button");
    // The press opens the page it is on and leaves the focus in the list, whose arrows move between links.
    await view.user.press(view.getByRole("link", { name: "Button" }));
    const from = COMPONENT_DOCS.findIndex((doc) => doc.name === "Button");
    const steps = COMPONENT_DOCS.findIndex((doc) => doc.name === "ToggleButton") - from;
    await view.user.keyboard(`${"{ArrowDown}".repeat(steps)}{Enter}`);
    expect(page(view, "ToggleButton")).toBe(true);
  });
});

describe("filter field", () => {
  // The second query, typed into the same mount, proves the field kept focus and was cleared.
  it.each(
    ENTRIES.map((doc, at) => [doc.name, doc, ENTRIES[(at + 1) % ENTRIES.length] ?? doc] as const),
  )(
    "opens %s with its shortest query and Enter, then the next component from the same field",
    async (_name, first, next) => {
      const view = await mount(80);
      for (const doc of [first, next]) {
        const query = twoLetterQuery(doc) ?? doc.name;
        await submit(view, query);
        expect(page(view, doc.name), `${doc.name} via "${query}"`).toBe(true);
      }
    },
  );

  it("lists the matches while typing and clears with Escape", async () => {
    const view = await mount(100, 60, "button");
    await search(view, "text");
    expect(view.queryByRole("link", { name: "Text" })).not.toBeNull();
    expect(view.queryByRole("link", { name: "Toolbar" })).toBeNull();
    await view.user.keyboard("{Escape}");
    expect(view.queryByRole("link", { name: "Text" })).toBeNull();
  });

  it("takes the focus on /, from anywhere outside a field", async () => {
    const view = await mount(120, 60, "button");
    await view.user.press(view.getByRole("link", { name: "Button" }));
    await view.user.keyboard("/");
    await view.user.keyboard("slider{Enter}");
    expect(page(view, "Slider")).toBe(true);
  });

  it("says when nothing matches and Enter keeps the page", async () => {
    const view = await mount(80);
    await submit(view, "qzx");
    expect(view.queryByText("No component matches.")).not.toBeNull();
    await view.user.keyboard("{Escape}");
    expect(page(view, "Overview")).toBe(true);
  });
});

describe("appearance", () => {
  it("offers every theme in a dropdown and applies the chosen one", async () => {
    const view = await mount(100, 60);
    expect(view.queryByRole("combobox", { name: "Theme" })).not.toBeNull();
    expect(view.frame()).toContain("Dark");
    await view.user.press(view.getByRole("combobox", { name: "Theme" }));
    for (const id of THEME_IDS)
      expect(view.queryByRole("option", { name: THEME_INFO[id].name }), id).not.toBeNull();
    await view.user.press(view.getByRole("option", { name: "Nord" }));
    expect(view.frame()).toContain("Nord");
    expect(view.queryByRole("option", { name: "Nord" })).toBeNull();
  });

  it("opens the theme dropdown and picks a theme from the keyboard", async () => {
    const view = await mount(100, 60);
    await view.user.press(view.getByRole("searchbox", { name: "Search components" }));
    await view.user.keyboard("{Tab}{Enter}");
    expect(view.queryByRole("option", { name: "Gruvbox" })).not.toBeNull();
    await view.user.keyboard("{ArrowDown}{Enter}");
    expect(view.queryByRole("option", { name: "Gruvbox" })).toBeNull();
    expect(view.frame()).toContain("Light");
  });
});

describe("copy source", () => {
  it("writes the source of the page to the clipboard", async () => {
    const view = await mount(150, 120, "button");
    await view.user.press(view.getByRole("tab", { name: "Code" }));
    await view.user.press(view.getByRole("button", { name: "Copy Usage source" }));
    const doc = COMPONENT_DOCS.find((entry) => entry.slug === "button");
    expect(written).toEqual([doc?.source]);
    expect(view.queryByText("Copied")).not.toBeNull();
  });
});

describe("short terminals", () => {
  it("keeps the footer visible and scrolls the page to its last section", async () => {
    const view = await mount(80, 24, "slider");
    expect(view.frame()).toContain("Ctrl C quit");
    await view.user.press(view.getByRole("tab", { name: "Keyboard and access" }));
    const doc = view.getByRole("document", { name: "Slider" });
    for (let step = 0; step < 6; step += 1) await view.user.scroll(doc, 50);
    expect(view.frame()).toContain("Accessibility");
    expect(view.frame()).toContain("Ctrl C quit");
  });
});

describe("top bar", () => {
  it("centres the title, search, renderer and theme controls on one row", async () => {
    const view = await mount(150, 40);
    const rows = view
      .frame()
      .split("\n", 6)
      .flatMap((line, row) =>
        ["SyTUI", "Search", "Dark"].some((text) => line.includes(text)) ? [row] : [],
      );
    expect(new Set(rows).size).toBe(1);
  });
});

describe("narrow terminals", () => {
  it("collapses the sidebar behind Menu below 110 columns", async () => {
    const view = await mount(40, 40);
    expect(view.queryByRole("link", { name: "Link" })).toBeNull();
    await view.user.press(view.getByRole("button", { name: "Menu" }));
    expect(view.queryByRole("link", { name: "Link" })).not.toBeNull();
    await view.user.press(view.getByRole("link", { name: "Link" }));
    expect(view.queryByRole("link", { name: "Link" })).toBeNull();
    expect(page(view, "Link")).toBe(true);
  });

  it.each(["cell", "kitty"] as const)(
    "keeps the whole install box inside the page at 40 columns, drawn for %s",
    async (renderer) => {
      const view = await render(<Showcase renderer={renderer} />, {
        columns: 40,
        rows: 40,
        tailwind: { theme: componentThemeCss() },
      });
      mounted.push(view);
      const { bounds } = view.getByRole("button", { name: "Copy install command" });
      // The page keeps its own margin of two cells free on the right.
      expect(endColumn(bounds)).toBeLessThanOrEqual(37);
    },
  );

  it("collapses at 80 columns, keeps the switches in the bar and moves them into the menu below 64", async () => {
    const wide = await mount(80, 40);
    expect(wide.queryByRole("link", { name: "Link" })).toBeNull();
    expect(wide.queryByRole("combobox", { name: "Theme" })).not.toBeNull();
    const tiny = await mount(40, 40);
    expect(tiny.queryByRole("combobox", { name: "Theme" })).toBeNull();
    await tiny.user.press(tiny.getByRole("button", { name: "Menu" }));
    expect(tiny.queryByRole("combobox", { name: "Theme" })).not.toBeNull();
  });

  it("scrolls the page with PageDown from the filter field", async () => {
    const view = await mount(100, 24, "slider");
    const lead = "Picks a number or a range";
    expect(view.frame()).toContain(lead);
    await view.user.press(view.getByRole("searchbox", { name: "Search components" }));
    await view.user.keyboard("{PageDown}");
    expect(view.frame()).not.toContain(lead);
  });

  it("shows the matches of a typed filter and opens the first with Enter", async () => {
    const view = await mount(40, 40);
    await search(view, "sw");
    expect(view.queryByRole("link", { name: "Switch" })).not.toBeNull();
    await view.user.keyboard("{Enter}");
    expect(page(view, "Switch")).toBe(true);
  });

  it("opens the first match when the query and Enter arrive in one call", async () => {
    const view = await mount(80, 60);
    await search(view, "b{Enter}");
    const first = filterDocs(ENTRIES, "b")[0];
    expect(page(view, first?.name ?? "")).toBe(true);
  });

  it("reflows when the terminal is resized", async () => {
    const view = await mount(150, 60, "button");
    await view.user.resize(40, 40);
    expect(view.queryByRole("link", { name: "Slider" })).toBeNull();
    await view.user.resize(120, 60);
    expect(view.queryByRole("link", { name: "Slider" })).not.toBeNull();
  });
});

describe.each(SIZES)("every documentation page at %i columns", (columns) => {
  it.each(COMPONENT_DOCS.map((doc) => [doc.name, doc] as const))(
    "renders %s",
    async (_name, doc) => {
      const view = await mount(columns, 200, doc.slug);
      expect(page(view, doc.name), doc.name).toBe(true);
      expect(view.frame().includes(doc.description.slice(0, 20)), doc.name).toBe(true);
      expect(view.queryByRole("region", { name: "Example" }), doc.name).not.toBeNull();
      // Each part has its own example on the first tab.
      for (const part of doc.parts ?? [])
        expect(
          view.queryByRole("region", { name: `${part.name} example` }),
          part.name,
        ).not.toBeNull();
      const tabs = [
        ["Props", ["Props", doc.props.length > 0]],
        ["Props", ["Render props", doc.renderProps.length > 0]],
        ["Props", ["Data attributes", doc.dataAttributes.length > 0]],
        ["Keyboard and access", ["Keyboard", doc.keys.length > 0]],
        ["Keyboard and access", ["Accessibility", true]],
      ] as const;
      // An empty section is left out of its tab instead of printing "No ...".
      for (const [tab, [section, shown]] of tabs) {
        await view.user.press(view.getByRole("tab", { name: tab }));
        expect(
          view.queryByRole("region", { name: section }) !== null,
          `${doc.name} ${section}`,
        ).toBe(shown);
      }
    },
  );
});

describe("popups", () => {
  it("opens a Select beside its trigger without scrolling the page under it", async () => {
    // The first match is the live one on the stage; the grid below repeats its value.
    const view = await mount(110, 40, "select");
    const lead = "A labelled choice of one option";
    expect(view.frame()).toContain(lead);
    // The one on the stage is the only one with a visible label; those in the grid also say their size and state.
    await view.user.press(view.getByRole("combobox", { name: /Priority$/u }));
    view.getByRole("option", { name: "Urgent" });
    // The top of the page and the trigger are where they were: only the list is new.
    expect(view.frame()).toContain(lead);
    expect(view.frame()).toContain("Priority");
  });
});

describe("start page and search", () => {
  it("opens on the install command and links to every application", async () => {
    const view = await mount(120, 200);
    expect(view.frame()).toContain("npm i @synthryn/sytui react");
    await view.user.press(view.getByRole("link", { name: "Open Editor layout" }));
    expect(page(view, "Editor layout")).toBe(true);
  });

  it.each([
    ["dropdown", "Menu"],
    ["accordion", "Disclosure"],
    ["notification", "Toast"],
  ])("finds %s under its name here", (query, name) => {
    expect(filterDocs(COMPONENT_DOCS, query).map((doc) => doc.name)).toContain(name);
  });

  it("opens the result chosen with the arrow keys", async () => {
    const view = await mount(120);
    const second = filterDocs(ENTRIES, "button")[1];
    await search(view, "button{ArrowDown}{Enter}");
    expect(page(view, second?.name ?? "")).toBe(true);
  });
});

describe("samples", () => {
  it("import what they use", () => {
    for (const doc of ALL_COMPONENT_DOCS)
      expect(doc.source, doc.name).toMatch(/^import \{ [^}]+ \} from "/u);
  });
});

describe("the wait for the terminal's answer", () => {
  const proven = { value: "kitty", confidence: "observed", source: "test" } as const;
  const open = { value: "kitty", confidence: "inferred", source: "test" } as const;

  it("says that it is starting while the terminal has not answered", async () => {
    const view = await render(
      <AfterProof asked="kitty" renderer={open}>
        <span>page</span>
      </AfterProof>,
    );
    expect(view.frame()).toContain("Starting the showcase");
    await view.unmount();
  });

  it("keeps the page it has shown while a key makes the answer an open question again", async () => {
    let visits = 0;
    const Page = (): ReactElement => {
      const [visit] = useState(() => (visits += 1));
      return <span>page {visit}</span>;
    };
    const gate = (renderer: typeof proven | typeof open): ReactElement => (
      <AfterProof asked="kitty" renderer={renderer}>
        <Page />
      </AfterProof>
    );
    const view = await render(gate(proven));
    expect(view.frame()).toContain("page 1");
    await view.rerender(gate(open));
    expect(view.frame()).toContain("page 1");
    await view.rerender(gate(proven));
    expect(view.frame()).toContain("page 1");
    await view.unmount();
  });

  it("ends without drawing a page that is already shown again", async () => {
    let draws = 0;
    const Page = (): ReactElement => {
      draws += 1;
      return <span>page</span>;
    };
    const view = await render(
      <AfterProof asked="cell" renderer={open}>
        <Page />
      </AfterProof>,
    );
    const shown = draws;
    // Past the longest the gate waits.
    await view.user.advanceTime(1_700);
    expect(view.frame()).toContain("page");
    expect(draws).toBe(shown);
    await view.unmount();
  });
});

describe("page chrome", () => {
  it('opens search on "/" from a page button, and types it in a text field', async () => {
    const view = await mount(100, 40, "button");
    await view.user.press(view.getByRole("button", { name: "Copy Button code" }));
    await view.user.keyboard("/");
    expect(view.focused()?.name).toBe("Search components");

    const form = await mount(100, 40, "input");
    const [field] = form.getAllByRole("textbox", { name: "Name" });
    if (field === undefined) throw new Error("no Name field");
    await form.user.press(field);
    await form.user.keyboard("/");
    expect(form.focused()?.name).toBe("Name");
  });

  it("builds a new specimen when the playground's choice changes", async () => {
    const view = await mount(120, 60, "disclosure");
    const open = () => view.queryAllByText("Hidden until open.").length;
    const before = open();
    // The playground's choice; the grid below has no such control.
    await view.user.press(view.getByRole("radio", { name: "Open" }));
    expect(open()).toBe(before + 1);
  });

  it("leaves out the grid that would only repeat the playground", async () => {
    const view = await mount(120, 60, "card");
    expect(view.queryByRole("region", { name: "Example" })).not.toBeNull();
    expect(view.queryByRole("region", { name: "All sizes and states" })).toBeNull();
  });
});

describe("page contents", () => {
  it("finds a component by its everyday names", () => {
    expect(
      ["callout", "banner", "divider", "splitter", "snackbar", "context menu"].map(
        (query) => filterDocs(ENTRIES, query)[0]?.name,
      ),
    ).toEqual(["Notice", "Notice", "Separator", "ResizablePanelGroup", "Toast", "Menu"]);
    expect(
      ["loader", "chips", "pager", "theme"].map((query) => filterDocs(ENTRIES, query)[0]?.name),
    ).toEqual(["Spinner", "Chip", "Pagination", "Token editor"]);
    expect(filterDocs(ENTRIES, "colour").map((doc) => doc.name)).toContain("ColorPicker");
  });

  it("lays no sample toast over the window before something is pressed", async () => {
    for (const slug of ["toast", "toast-region"]) {
      const view = await mount(120, 60, slug);
      expect(view.queryAllByRole("alert"), slug).toEqual([]);
    }
  });

  it("draws each example whole inside its card", async () => {
    const view = await mount(120, 160, "checkbox");
    // Words that only the example cards hold.
    for (const word of ["Accept the terms", "Required consent", "Notify me by", "Push"])
      expect(view.frame(), word).toContain(word);
  });

  it("shows a fallback for a preview that fails, and the preview again once repaired", async () => {
    const view = await mount(120, 60, "error-boundary");
    await view.user.press(view.getByRole("button", { name: "Break the preview" }));
    expect(view.queryByText("The preview could not be drawn")).not.toBeNull();
    await view.user.press(view.getByRole("button", { name: "Repair the preview" }));
    expect(view.queryByText("The preview could not be drawn")).toBeNull();
    expect(view.queryByText("The preview is drawn.")).not.toBeNull();
  });

  it("keeps the footer's size in the window beside the note about cells", async () => {
    const view = await render(
      <Footer
        columns={104}
        rows={40}
        environment={undefined}
        route={null}
        reason="This terminal cannot show pictures, and here is a long account of why that is"
      />,
      { columns: 104, rows: 3, tailwind: { theme: componentThemeCss() } },
    );
    mounted.push(view);
    expect(view.frame()).toContain("104 × 40");
  });

  it('answers "New release" on the dashboard', async () => {
    const view = await mount(150, 60, "dashboard");
    await view.user.press(view.getByRole("button", { name: "New release" }));
    expect(view.frame()).toContain("1 draft release saved");
  });
});
