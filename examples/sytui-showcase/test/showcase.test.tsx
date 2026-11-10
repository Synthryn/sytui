import { afterEach, describe, expect, it } from "vitest";
import { render, type RenderResult } from "sytui/testing";
import { componentThemeCss, type ComponentDoc } from "sytui";
import { COMPONENT_DOCS, GROUP_ORDER } from "sytui/_internal/docs";
import { Showcase, filterDocs } from "../src/index.tsx";

const SIZES = [40, 80, 150] as const;
const LETTERS = Array.from({ length: 26 }, (_, index) => String.fromCodePoint(97 + index));

/** Pages whose open demo popover is drawn over the description's cells. */
const OPEN_DEMO_COVERS_DESCRIPTION = new Set(["Select"]);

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
function twoLetterQuery(doc: ComponentDoc): string | undefined {
  const queries = LETTERS.flatMap((first) => [first, ...LETTERS.map((second) => first + second)]);
  return queries.find((query) => filterDocs(COMPONENT_DOCS, query)[0] === doc);
}

/** Type a query, then press Enter as its own keystroke. */
async function submit(view: RenderResult, query: string): Promise<void> {
  await view.user.keyboard(query);
  await view.user.keyboard("{Enter}");
}

const page = (view: RenderResult, name: string) => view.queryByRole("document", { name }) !== null;

describe("filter", () => {
  it("keeps the registry order for a blank query and finds nothing for noise", () => {
    expect(filterDocs(COMPONENT_DOCS, "  ")).toEqual([...COMPONENT_DOCS]);
    expect(filterDocs(COMPONENT_DOCS, "qzx")).toEqual([]);
  });

  it("reaches every component with at most two letters and Enter", () => {
    for (const doc of COMPONENT_DOCS) {
      const query = twoLetterQuery(doc);
      expect(query, `${doc.name} has no two-letter query`).toBeDefined();
      expect(query?.length).toBeLessThanOrEqual(2);
    }
  });
});

describe("sidebar", () => {
  it("lists every component under its group", async () => {
    const view = await mount(80, 90);
    for (const group of GROUP_ORDER) {
      const members = COMPONENT_DOCS.filter((doc) => doc.group === group);
      if (members.length === 0) continue;
      expect(view.queryByRole("heading", { name: group }), group).not.toBeNull();
      for (const doc of members)
        expect(view.queryByRole("link", { name: doc.name }), doc.name).not.toBeNull();
    }
  });

  it("opens a page with a click", async () => {
    const view = await mount(80);
    await view.user.press(view.getByRole("link", { name: "Slider" }));
    expect(page(view, "Slider")).toBe(true);
    expect(view.getByRole("link", { name: "Slider" }).role).toBe("link");
  });

  it("walks the list with Tab, the arrow keys and Enter", async () => {
    const view = await mount(80);
    // The filter field has focus; Tab goes to the component list, whose arrows move between links.
    const actions = COMPONENT_DOCS.filter((doc) => doc.group === "Actions");
    const steps = actions.findIndex((doc) => doc.name === "ToggleButton");
    await view.user.keyboard(`{Tab}${"{ArrowDown}".repeat(steps)}{Enter}`);
    expect(page(view, "ToggleButton")).toBe(true);
  });
});

describe("filter field", () => {
  it("opens every component with its shortest query and Enter", async () => {
    for (const doc of COMPONENT_DOCS) {
      // A fresh app per page: a page whose demo is open (a menu, a dialog) keeps focus in it.
      const view = await mount(80);
      const query = twoLetterQuery(doc) ?? doc.name;
      await submit(view, query);
      expect(page(view, doc.name), `${doc.name} via "${query}"`).toBe(true);
    }
  });

  it("lists the matches while typing and clears with Escape", async () => {
    const view = await mount(80);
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
    expect(page(view, "Button")).toBe(true);
  });
});

describe("appearance", () => {
  it("switches between dark and light", async () => {
    const view = await mount(80);
    expect(view.getByRole("button", { name: "dark", selected: true })).toBeDefined();
    await view.user.press(view.getByRole("button", { name: "light" }));
    expect(view.getByRole("button", { name: "light", selected: true })).toBeDefined();
    expect(view.getByRole("button", { name: "dark", selected: false })).toBeDefined();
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
  it("keeps the footer visible and scrolls the page to its source", async () => {
    const view = await mount(80, 24, "slider");
    expect(view.frame()).toContain("Ctrl+C quits");
    const doc = view.getByRole("document", { name: "Slider" });
    for (let step = 0; step < 6; step += 1) await view.user.scroll(doc, 50);
    expect(view.frame()).toContain("Copy source");
  });
});

describe("narrow terminals", () => {
  it("collapses the sidebar behind Menu below 48 columns", async () => {
    const view = await mount(40, 40);
    expect(view.queryByRole("link", { name: "Link" })).toBeNull();
    await view.user.press(view.getByRole("button", { name: "Menu" }));
    expect(view.queryByRole("link", { name: "Link" })).not.toBeNull();
    await view.user.press(view.getByRole("link", { name: "Link" }));
    expect(view.queryByRole("link", { name: "Link" })).toBeNull();
    expect(page(view, "Link")).toBe(true);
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
    const first = filterDocs(COMPONENT_DOCS, "b")[0];
    expect(page(view, first?.name ?? "")).toBe(true);
  });

  it("reflows when the terminal is resized", async () => {
    const view = await mount(150, 60);
    await view.user.resize(40, 40);
    expect(view.queryByRole("link", { name: "Slider" })).toBeNull();
    await view.user.resize(80, 60);
    expect(view.queryByRole("link", { name: "Slider" })).not.toBeNull();
  });
});

describe("every documentation page", () => {
  for (const columns of SIZES) {
    it(`renders at ${String(columns)} columns without the legacy bridge`, async () => {
      const view = await mount(columns, 200);
      for (const doc of COMPONENT_DOCS) {
        await view.rerender(<Showcase key={doc.slug} initialSlug={doc.slug} />);
        expect(page(view, doc.name), doc.name).toBe(true);
        for (const section of [
          "Examples",
          "Props",
          "Keyboard",
          "Accessibility",
          "Render props",
          "Data attributes",
          "Source",
        ])
          expect(
            view.queryByRole("region", { name: section }),
            `${doc.name} ${section}`,
          ).not.toBeNull();
        expect(
          view.frame().includes(doc.description.slice(0, 20)) ||
            OPEN_DEMO_COVERS_DESCRIPTION.has(doc.name),
          doc.name,
        ).toBe(true);
      }
      expect(view.legacyUsage()).toMatchObject({
        bridgeMounts: 0,
        bridgeUpdates: 0,
        rootFallbacks: 0,
        styleProps: 0,
      });
      expect(view.legacyUsage().byComponent).toEqual({});
    });
  }
});
