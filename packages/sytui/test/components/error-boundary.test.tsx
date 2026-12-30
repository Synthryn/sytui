import { createElement as h } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../../src/components/error-boundary/index.ts";
import { mount, unmountAll } from "./support.ts";

describe("ErrorBoundary", () => {
  afterEach(unmountAll);

  it("reports a failure that came with a new reset key once", async () => {
    const onError = vi.fn<(error: unknown) => void>();
    function Page({ broken }: { broken: boolean }) {
      if (broken) throw new Error("broken page");
      return h("span", null, "fine");
    }
    const tree = (broken: boolean) =>
      h(ErrorBoundary, { onError, resetKeys: [broken] }, h(Page, { broken }));
    const view = await mount(tree(false));
    await view.rerender(tree(true));
    expect(onError).toHaveBeenCalledTimes(1);
    await view.rerender(tree(false));
    expect(view.frame()).toContain("fine");
  });
});
