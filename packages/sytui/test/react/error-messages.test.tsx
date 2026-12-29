import { createElement, type ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { adaptPublicFailure } from "../../src/error-boundary.ts";
import { SytuiAppError } from "../../src/errors.ts";
import { createHarness } from "./direct-helpers.ts";

function BrokenPanel(): ReactElement {
  throw new Error("no rows to show");
}

function Badge(): ReactElement {
  // The host's own text element: a `span` holding elements becomes a box.
  return createElement("text", null, createElement("text", null, "new"));
}

describe("what a component failure tells its author", () => {
  it("names the component that threw and its file", () => {
    const h = createHarness();
    h.root.render(
      <div>
        <BrokenPanel />
      </div>,
    );
    const failure = adaptPublicFailure(h.errors[0]);
    if (!(failure instanceof SytuiAppError)) throw new Error("expected one failure");
    expect(failure.message).toBe("no rows to show");
    expect(failure.remedy).toMatch(/^see error-messages\.test\.tsx:\d+$/u);
    expect(failure.cause).toContain("in <BrokenPanel>");
  });

  it("names both elements of an invalid nesting and the component that wrote them", () => {
    const h = createHarness();
    h.root.render(<Badge />);
    expect(String(h.errors[0])).toMatch(
      /<text> \(in .*Badge\) holds text only and cannot contain <text> \(in .*Badge\)\. Put them side by side/u,
    );
  });
});
