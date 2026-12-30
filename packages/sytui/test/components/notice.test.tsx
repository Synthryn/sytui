import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Notice, NoticeDescription, NoticeTitle } from "../../src/components/notice/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { find } from "./centering-support.ts";
import { boxOf } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

/** How many columns right of the icon the title starts. */
async function titleAfterIcon(locale: string): Promise<number> {
  const view = await mount(
    h(I18nProvider, { locale }, h(Notice, { tone: "success" }, h(NoticeTitle, null, "Saved"))),
    { columns: 40, rows: 6 },
  );
  const { row, column } = find(view, "Saved");
  const line = view.frame().split("\n")[row] ?? "";
  const icon = line.search(/[^\sSaved│]/u);
  await unmountAll();
  expect(icon).toBeGreaterThanOrEqual(0);
  return column - icon;
}

describe("Notice", () => {
  afterEach(unmountAll);

  it("announces a warning as an alert, with its icon before the title and the text below", async () => {
    const view = await mount(
      h(
        Notice,
        { tone: "warning" },
        h(NoticeTitle, null, "Disk full"),
        h(NoticeDescription, null, "Free space"),
      ),
      { columns: 40, rows: 8, painted: true, tailwind: { theme: componentThemeCss() } },
    );
    expect(boxOf("alert").width).toBe(40);
    const title = find(view, "Disk full");
    const description = find(view, "Free space");
    expect(description).toEqual({ row: title.row + 1, column: title.column });
    expect(view.frame().split("\n")[title.row]).toContain("‼  Disk full");
    expect(view.cellAt(0, 0).foreground).not.toBeNull();
  });

  it("is a status without a warning tone, and draws no icon when told not to", async () => {
    const view = await mount(
      h(Notice, { tone: "info", icon: null }, h(NoticeTitle, null, "Saved")),
      {
        columns: 40,
        rows: 6,
      },
    );
    expect(boxOf("status").width).toBe(40);
    expect(view.frame().split("\n")[find(view, "Saved").row]).toMatch(/│ Saved/u);
  });

  it("is mirrored in a right-to-left locale", async () => {
    expect(await titleAfterIcon("en-US")).toBeGreaterThan(0);
    expect(await titleAfterIcon("he-IL")).toBeLessThan(0);
  });

  it("keeps its data attributes and aria-label, and hands out its ref", async () => {
    const handles: unknown[] = [];
    const attributes: object = { "data-testid": "mark", "aria-label": "Draft mark" };
    const view = await mount(
      h(Notice, { ...attributes, ref: (handle: unknown) => void handles.push(handle) }, "draft"),
      { columns: 30, rows: 6 },
    );
    expect(view.getAllByTestId("mark")).toHaveLength(1);
    expect(handles.length).toBeGreaterThan(0);
  });
});
