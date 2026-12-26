import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "@synthryn/sytui/testing";
import { componentThemeCss } from "@synthryn/sytui";
import { ALL_COMPONENT_DOCS, COMPONENT_DOCS, GROUP_ORDER } from "../src/docs/docs-registry.ts";
import { ENTRIES, Showcase, THEME_IDS, THEME_INFO, filterDocs, type Entry } from "../src/index.tsx";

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
    <Showcase clipboard={clipboard} {...(slug === undefined ? {} : { initialSlug: slug })} />,
    {
      columns,
      rows,
      tailwind: { theme: componentThemeCss() },
    },
  );
  mounted.push(view);
  return view;
}

/** The shortest query of at most two letters whose first result is `doc`. */
function twoLetterQuery(doc: Entry): string | undefined {
  const queries = LETTERS.flatMap((first) => [first, ...LETTERS.map((second) => first + second)]);
  return queries.find((query) => filterDocs(ENTRIES, query)[0] === doc);
}

/** Type a query, then press Enter as its own keystroke. */
async function submit(view: RenderResult, query: string): Promise<void> {
  await view.user.keyboard(query);
  await view.user.keyboard("{Enter}");
}

const page = (view: RenderResult, name: string) => view.queryByRole("document", { name }) !== null;

describe("filter", () => {
  it("keeps the registry order for a blank query and finds nothing for noise", () => {
    expect(filterDocs(ENTRIES, "  ")).toEqual([...ENTRIES]);
    expect(filterDocs(ENTRIES, "qzx")).toEqual([]);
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

  it("leads the Menu page with a trigger that opens the menu", async () => {
    const view = await mount(110, 60, "menu");
    // The page's variants show open menus with the same items, so the trigger's own state is the proof.
    expect(view.queryByRole("button", { name: "Edit", expanded: true })).toBeNull();
    await view.user.press(view.getByRole("button", { name: "Edit", expanded: false }));
    expect(view.queryByRole("button", { name: "Edit", expanded: true })).not.toBeNull();
  });
});

describe("sidebar", () => {
  it("lists one entry per page and none for the parts it owns", async () => {
    const view = await mount(100, 90);
    for (const family of COMPONENT_DOCS) {
      expect(view.queryByRole("link", { name: family.name }), family.name).not.toBeNull();
      for (const part of family.parts ?? [])
        expect(view.queryByRole("link", { name: part.name }), part.name).toBeNull();
    }
  });

  it("heads every group that has components", async () => {
    const view = await mount(100, 90);
    for (const group of GROUP_ORDER) {
      if (!COMPONENT_DOCS.some((doc) => doc.group === group)) continue;
      expect(view.queryByRole("heading", { name: group }), group).not.toBeNull();
    }
  });

  it("opens a page with a click", async () => {
    const view = await mount(100, 120);
    await view.user.press(view.getByRole("link", { name: "Slider" }));
    expect(page(view, "Slider")).toBe(true);
  });

  it("walks the list with Tab, the arrow keys and Enter", async () => {
    const view = await mount(100);
    // The first Tab shows focus on the filter field, which has it from the start; the next two pass
    // the appearance switches in the top bar and reach the component list, whose arrows move
    // between links.
    const steps = ENTRIES.findIndex((doc) => doc.name === "ToggleButton");
    await view.user.keyboard(`{Tab}{Tab}{Tab}${"{ArrowDown}".repeat(steps)}{Enter}`);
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
    const view = await mount(100);
    await view.user.keyboard("text");
    expect(view.queryByRole("link", { name: /^› Text$/u })).not.toBeNull();
    expect(view.queryByRole("link", { name: "Toolbar" })).toBeNull();
    await view.user.keyboard("{Escape}");
    expect(view.queryByRole("link", { name: "Toolbar" })).not.toBeNull();
  });

  it("says when nothing matches and Enter keeps the page", async () => {
    const view = await mount(80);
    await submit(view, "qzx");
    expect(view.queryByText("No component matches.")).not.toBeNull();
    await view.user.keyboard("{Escape}");
    expect(page(view, "Start here")).toBe(true);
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
    await view.user.keyboard("{Tab}{Tab}{Enter}");
    expect(view.queryByRole("option", { name: "Gruvbox" })).not.toBeNull();
    await view.user.keyboard("{ArrowDown}{Enter}");
    expect(view.queryByRole("option", { name: "Gruvbox" })).toBeNull();
    expect(view.frame()).toContain("Light");
  });
});

describe("copy source", () => {
  it("writes the source of the page to the clipboard", async () => {
    const view = await mount(150, 120, "button");
    await view.user.press(view.getByRole("button", { name: "Copy source" }));
    const doc = COMPONENT_DOCS.find((entry) => entry.slug === "button");
    expect(written).toEqual([doc?.source]);
    expect(view.queryByText(/Copied \d+ characters \(OSC 52, unconfirmed\)/u)).not.toBeNull();
  });
});

describe("short terminals", () => {
  it("keeps the footer visible and scrolls the page to its last section", async () => {
    const view = await mount(80, 24, "slider");
    expect(view.frame()).toContain("^C quit");
    const doc = view.getByRole("document", { name: "Slider" });
    for (let step = 0; step < 6; step += 1) await view.user.scroll(doc, 50);
    expect(view.frame()).toContain("Accessibility");
  });
});

describe("top bar", () => {
  it("centres the title, search, renderer and theme controls on one row", async () => {
    const view = await mount(150, 40);
    const rows = view
      .frame()
      .split("\n", 6)
      .flatMap((line, row) =>
        ["SyTUI showcase", "Search components", "Dark"].some((text) => line.includes(text))
          ? [row]
          : [],
      );
    expect(new Set(rows).size).toBe(1);
  });
});

describe("narrow terminals", () => {
  it("collapses the sidebar behind Menu below 90 columns", async () => {
    const view = await mount(40, 40);
    expect(view.queryByRole("link", { name: "Link" })).toBeNull();
    await view.user.press(view.getByRole("button", { name: "Menu" }));
    expect(view.queryByRole("link", { name: "Link" })).not.toBeNull();
    await view.user.press(view.getByRole("link", { name: "Link" }));
    expect(view.queryByRole("link", { name: "Link" })).toBeNull();
    expect(page(view, "Link")).toBe(true);
  });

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
    await view.user.keyboard("{PageDown}");
    expect(view.frame()).not.toContain(lead);
  });

  it("shows the matches of a typed filter and opens the first with Enter", async () => {
    const view = await mount(40, 40);
    await view.user.keyboard("sw");
    expect(view.queryByRole("link", { name: /^› Switch$/u })).not.toBeNull();
    await view.user.keyboard("{Enter}");
    expect(page(view, "Switch")).toBe(true);
  });

  it("opens the first match when the query and Enter arrive in one call", async () => {
    const view = await mount(80, 60);
    await view.user.keyboard("b{Enter}");
    const first = filterDocs(ENTRIES, "b")[0];
    expect(page(view, first?.name ?? "")).toBe(true);
  });

  it("reflows when the terminal is resized", async () => {
    const view = await mount(150, 60);
    await view.user.resize(40, 40);
    expect(view.queryByRole("link", { name: "Slider" })).toBeNull();
    await view.user.resize(100, 60);
    expect(view.queryByRole("link", { name: "Slider" })).not.toBeNull();
  });
});

describe.each(SIZES)("every documentation page at %i columns", (columns) => {
  it.each(COMPONENT_DOCS.map((doc) => [doc.name, doc] as const))(
    "renders %s",
    async (_name, doc) => {
      const view = await mount(columns, 200, doc.slug);
      expect(page(view, doc.name), doc.name).toBe(true);
      const present = [
        ["Example", true],
        ["Props", doc.props.length > 0],
        ["Keyboard", doc.keys.length > 0],
        ["Accessibility", true],
        ["Render props", doc.renderProps.length > 0],
        ["Data attributes", doc.dataAttributes.length > 0],
      ] as const;
      // An empty section is left out of the page instead of printing "No ...".
      for (const [section, shown] of present)
        expect(
          view.queryByRole("region", { name: section }) !== null,
          `${doc.name} ${section}`,
        ).toBe(shown);
      expect(view.frame().includes(doc.description.slice(0, 20)), doc.name).toBe(true);
      // Each part is a section of its page, with its own example.
      for (const part of doc.parts ?? []) {
        expect(view.queryByRole("region", { name: part.name }), part.name).not.toBeNull();
        expect(
          view.queryByRole("region", { name: `${part.name} example` }),
          part.name,
        ).not.toBeNull();
      }
    },
  );
});

describe("popups", () => {
  it("opens a Select beside its trigger without scrolling the page under it", async () => {
    // A short viewport shows only the first example, so its trigger is the one match.
    const view = await mount(110, 26, "select");
    const lead = "A labelled choice of one option";
    expect(view.frame()).toContain(lead);
    await view.user.press(view.getByText("Select an item"));
    view.getByRole("option", { name: "Banana" });
    // The top of the page and the trigger are where they were: only the list is new.
    expect(view.frame()).toContain(lead);
    expect(view.frame()).toContain("Select an item");
  });
});

describe("start page and search", () => {
  it("opens on the install command and links to every application", async () => {
    const view = await mount(120, 60);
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
    await view.user.keyboard("button{ArrowDown}{Enter}");
    expect(page(view, second?.name ?? "")).toBe(true);
  });
});

describe("samples", () => {
  it("import what they use", () => {
    for (const doc of ALL_COMPONENT_DOCS)
      expect(doc.source, doc.name).toMatch(/^import \{ [^}]+ \} from "/u);
  });
});
