import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../../src/components/error-boundary/index.ts";
import { mount, unmountAll } from "./support.ts";

function Fine(): ReactElement {
  return h("span", null, "fine");
}

function Broken(): ReactElement {
  throw new Error("broken page");
}

describe("ErrorBoundary", () => {
  afterEach(unmountAll);

  it("reports a failure that came with a new reset key once", async () => {
    const onError = vi.fn<(error: unknown) => void>();
    const tree = (page: ReactElement, id: number) =>
      h(ErrorBoundary, { onError, resetKeys: [id] }, page);
    const view = await mount(tree(h(Fine), 1));
    await view.rerender(tree(h(Broken), 2));
    expect(onError).toHaveBeenCalledTimes(1);
    await view.rerender(tree(h(Fine), 3));
    expect(view.frame()).toContain("fine");
  });
});
