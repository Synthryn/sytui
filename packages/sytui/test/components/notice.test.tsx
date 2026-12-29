import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Notice, NoticeDescription, NoticeTitle } from "../../src/components/notice/index.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { find } from "./centering-support.ts";
import { boxOf } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

async function startOfTitle(locale: string): Promise<number> {
  const view = await mount(
    h(I18nProvider, { locale }, h(Notice, { tone: "success" }, h(NoticeTitle, null, "Saved"))),
    { columns: 40, rows: 6 },
  );
  const { column } = find(view, "Saved");
  await unmountAll();
  return column;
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
    expect(await startOfTitle("he-IL")).toBeLessThan(await startOfTitle("en-US"));
  });
});
