import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "../../src/components/button/index.ts";
import {
  EmptyState,
  EmptyStateAction,
  EmptyStateDescription,
  EmptyStateIcon,
  EmptyStateTitle,
} from "../../src/components/empty-state/index.ts";
import { find } from "./centering-support.ts";
import { boxOf } from "./layout-support.ts";
import { mount, unmountAll } from "./support.ts";

describe("EmptyState", () => {
  afterEach(unmountAll);

  it("centres icon, title, description and action in that order", async () => {
    const onPress = vi.fn<() => void>();
    const view = await mount(
      h(
        EmptyState,
        null,
        h(EmptyStateIcon, { name: "search", label: "Search" }),
        h(EmptyStateTitle, null, "No results"),
        h(EmptyStateDescription, null, "Try another word"),
        h(EmptyStateAction, null, h(Button, { onPress }, "Clear")),
      ),
      { columns: 40, rows: 14 },
    );
    const title = find(view, "No results");
    const description = find(view, "Try another word");
    expect(title.column).toBe(15);
    expect(description).toEqual({ row: title.row + 1, column: 12 });
    expect(boxOf("img").row).toBeLessThan(title.row);
    expect(find(view, "Clear").row).toBeGreaterThan(description.row + 1);
    await view.user.press(view.getByRole("button", { name: "Clear" }));
    expect(onPress).toHaveBeenCalledOnce();
  });
});
