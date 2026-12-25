import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { adaptPublicFailure } from "../../src/error-boundary.ts";
import { SytuiAppError } from "../../src/errors.ts";
import { createHarness } from "./direct-helpers.ts";

function BrokenPanel(): ReactElement {
  throw new Error("no rows to show");
}

function Badge(): ReactElement {
  return (
    <span>
      <span>new</span>
    </span>
  );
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
      /<span> \(in .*Badge\) holds text only and cannot contain <span> \(in .*Badge\)\. Put them side by side/u,
    );
  });
});
