import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as host from "../src/host-app.ts";
import { render, type RenderResult } from "../src/testing.ts";

type DirectBindings = Parameters<
  Parameters<typeof host.createSourceApp>[0]["source"]["direct"]["bind"]
>[0];

/** A mounted row with the lookups its host was given. */
async function mountBound(): Promise<{ mounted: RenderResult; bindings: DirectBindings }> {
  const create = host.createSourceApp;
  const bound: DirectBindings[] = [];
  vi.spyOn(host, "createSourceApp").mockImplementation((options) => {
    const { source } = options;
    const direct = {
      ...source.direct,
      bind: (bindings: DirectBindings) => {
        bound.push(bindings);
        return source.direct.bind(bindings);
      },
    };
    return create({ ...options, source: { ...source, direct } });
  });
  const mounted = await render(createElement("text", null, "row"), { columns: 10, rows: 2 });
  const [bindings] = bound;
  if (bindings === undefined) throw new Error("the host was not bound");
  return { mounted, bindings };
}

function hitAtOrigin(bindings: DirectBindings): NonNullable<ReturnType<DirectBindings["hitAt"]>> {
  const hit = bindings.hitAt({ column: 0, row: 0 });
  if (hit === null) throw new Error("nothing was drawn at the origin");
  return hit;
}

describe("pointer lookups after the exit", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("finds nothing under the pointer once the app has closed", async () => {
    const { mounted, bindings } = await mountBound();
    const hit = hitAtOrigin(bindings);

    await mounted.unmount();

    // A scroll applied just before the exit still looks up the pointer in a later microtask.
    expect(bindings.hitAt({ column: 0, row: 0 })).toBeNull();
    expect(bindings.caretAt(hit.node, 0, 0, "row")).toBeNull();
  });
});
