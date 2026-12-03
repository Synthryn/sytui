import { createElement, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { getFocused } from "../src/direct-focus.ts";
import { render, type RenderResult } from "../src/testing.ts";

let mounted: RenderResult | null = null;
let composer: DirectHandle | null = null;

const stop = (id: string, extra: Record<string, unknown> = {}): ReactElement =>
  createElement(
    "view",
    { key: id, id, focusable: true, ...extra },
    createElement("text", null, id),
  );

/** A modal sheet. */
function Sheet({ generation = 0 }: { readonly generation?: number }): ReactElement {
  return createElement(
    "overlay",
    { layer: "modal", className: "w-full h-full flex items-center justify-center" },
    createElement("view", { key: "backdrop", stacking: "backdrop", className: "absolute inset-0" }),
    stop("sheet-button", { key: `sheet-button-${generation}` }),
  );
}

let opener: DirectHandle | null = null;
const currentOpener = (): DirectHandle | null => opener;

const withOpener = (open: boolean, sheet: boolean): ReactElement =>
  createElement(
    "view",
    { className: "flex-col" },
    stop("menu"),
    open ? stop("opener", { ref: (next: DirectHandle | null) => (opener = next ?? opener) }) : null,
    stop("composer", { ref: (next: DirectHandle | null) => (composer = next) }),
    sheet ? createElement(Sheet, { key: "sheet" }) : null,
  );

const page = (withSheet: boolean, label = "composer", generation = 0): ReactElement =>
  createElement(
    "view",
    { className: "flex-col" },
    stop("menu"),
    stop("composer", { label, ref: (next: DirectHandle | null) => (composer = next) }),
    withSheet ? createElement(Sheet, { key: "sheet", generation }) : null,
  );

describe("focus handed to the composer as a modal closes", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    composer = null;
    opener = null;
  });

  it("lands on the composer when a publication still showing the modal lands first", async () => {
    mounted = await render(page(false), { columns: 45, rows: 30 });
    await mounted.rerender(page(true));
    expect(getFocused()?.id).toBe("sheet-button");
    // The close path asks for the composer while the modal is still published.
    composer?.focus();
    // The sheet's focused control is rebuilt under a new node, so the publication re-seats focus
    // inside the modal: that is not the user moving it, and the request must survive it.
    await mounted.rerender(page(true, "composer again", 1));
    expect(getFocused()?.id).toBe("sheet-button");
    await mounted.rerender(page(false));
    expect(getFocused()?.id).toBe("composer");
  });

  it("ignores focus requests from a handle whose element unmounted", async () => {
    mounted = await render(withOpener(true, false), { columns: 45, rows: 30 });
    const stale = currentOpener();
    await mounted.rerender(withOpener(false, true));
    expect(getFocused()?.id).toBe("sheet-button");
    composer?.focus();
    stale?.focus();
    await mounted.rerender(withOpener(false, false));
    expect(getFocused()?.id).toBe("composer");
  });
});
