import { createElement, useLayoutEffect, type ReactElement, type RefObject } from "react";
import { describe, expect, it } from "vitest";
import type { DirectHandle } from "../src/react/index.ts";
import { useHandleRef } from "../src/components/shared/utils.ts";
import { createFixture, h } from "./direct-events-helpers.ts";

const stop = (id: string): ReactElement => h("view", { id, focusable: true }, h("text", null, id));

/** Asks for focus as it mounts, like `autoFocus`. */
const focusIn = (ref: RefObject<DirectHandle | null>): void => ref.current?.focus();

function AutoFocus({ afterRequest }: { readonly afterRequest?: () => void }): ReactElement {
  const ref = useHandleRef();
  useLayoutEffect(() => {
    focusIn(ref);
    afterRequest?.();
  }, [ref, afterRequest]);
  return h("view", { id: "auto", ref, focusable: true }, h("text", null, "auto"));
}

describe("focus requested in the publication that opens a modal", () => {
  it("lands on the requested control once the publication moved focus into the modal", () => {
    const fixture = createFixture();
    fixture.render(h("view", { className: "flex-col" }, stop("menu")));
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("menu"));
    fixture.render(
      h(
        "view",
        { className: "flex-col" },
        stop("menu"),
        h(
          "overlay",
          { layer: "modal" },
          h("view", { stacking: "backdrop" }),
          stop("first"),
          createElement(AutoFocus),
        ),
      ),
    );
    // The publication re-seated focus on the modal's first control, not on the user's behalf.
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("first"));
    fixture.events.acceptCommit(null);
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("auto"));
  });

  it("drops the request when the user moved focus before the publication was built", () => {
    const fixture = createFixture();
    fixture.render(h("view", { className: "flex-col" }, stop("menu"), stop("other")));
    const moveUser = (): void => {
      expect(fixture.host.requestFocus(fixture.node("other")).ok).toBe(true);
    };
    fixture.render(
      h(
        "view",
        { className: "flex-col" },
        stop("menu"),
        stop("other"),
        createElement(AutoFocus, { afterRequest: moveUser }),
      ),
    );
    fixture.events.acceptCommit(null);
    expect(fixture.host.snapshot.focusedNodeId).toBe(fixture.node("other"));
  });
});
