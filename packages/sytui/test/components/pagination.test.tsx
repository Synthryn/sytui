import { createElement as h, useState, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Pagination } from "../../src/components/pagination/index.ts";
import { pageItems } from "../../src/components/pagination/page-items.ts";
import { I18nProvider } from "../../src/components/shared/i18n.ts";
import { mount, unmountAll, type Mounted } from "./support.ts";

const current = (view: Mounted): (string | undefined)[] =>
  view
    .accessibility()
    .nodes.filter((node) => node.state.current !== undefined)
    .map((node) => node.name);

function Controlled(props: { log: number[] }): ReactElement {
  const [page, setPage] = useState(3);
  return h(Pagination, {
    pageCount: 9,
    page,
    onPageChange: (next) => {
      props.log.push(next);
      setPage(next);
    },
  });
}

describe("pageItems", () => {
  it("lists every page of a short list", () => {
    expect(pageItems(2, 7, 1)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("keeps the same number of items while the page moves through a long list", () => {
    expect(pageItems(1, 20, 1)).toEqual([1, 2, 3, 4, 5, "end-ellipsis", 20]);
    expect(pageItems(10, 20, 1)).toEqual([1, "start-ellipsis", 9, 10, 11, "end-ellipsis", 20]);
    expect(pageItems(20, 20, 1)).toEqual([1, "start-ellipsis", 16, 17, 18, 19, 20]);
    for (let page = 1; page <= 20; page += 1) {
      const items = pageItems(page, 20, 1);
      expect(items).toHaveLength(7);
      expect(items).toContain(page);
    }
  });
});

describe("Pagination", () => {
  afterEach(unmountAll);

  it("marks the current page and moves with previous, next and page links", async () => {
    const view = await mount(h(Pagination, { pageCount: 20, defaultPage: 1 }));
    view.getByRole("navigation", { name: "Pagination" });
    expect(current(view)).toEqual(["Page 1"]);
    await view.user.press(view.getByText("Next", { exact: false }));
    expect(current(view)).toEqual(["Page 2"]);
    await view.user.press(view.getByText("20"));
    expect(current(view)).toEqual(["Page 20"]);
    await view.user.press(view.getByText("Next", { exact: false }));
    expect(current(view)).toEqual(["Page 20"]);
    await view.user.press(view.getByText("Previous", { exact: false }));
    expect(current(view)).toEqual(["Page 19"]);
  });

  it("is pressed from the keyboard and follows a controlled page", async () => {
    const log: number[] = [];
    const view = await mount(h(Controlled, { log }));
    // The first Tab shows the focus on Previous; pages 1 and 2 follow.
    await view.user.keyboard("{Tab}{Tab}{Tab}{Enter}");
    expect(log).toEqual([2]);
    expect(current(view)).toEqual(["Page 2"]);
  });

  it("speaks the locale's language", async () => {
    const view = await mount(h(I18nProvider, { locale: "de-DE" }, h(Pagination, { pageCount: 3 })));
    view.getByRole("navigation", { name: "Seitennummerierung" });
    expect(view.getByText("Weiter", { exact: false }).text).toContain("Weiter");
  });
});
