import { describe, expect, it } from "vitest";
import { RenderCoverage } from "../../src/host/app-render-coverage.ts";

const size = (): string => "30x6";

describe("render coverage", () => {
  it("covers an input only once a renderer started after a request it announced", () => {
    const coverage = new RenderCoverage();
    const before = coverage.requested;
    coverage.request();
    const covered = coverage.coveredSince(before, true, false, size);
    expect(covered()).toBe(false);
    coverage.begin("30x6");
    expect(covered()).toBe(true);
  });

  it("does not cover input that requested nothing or a request a renderer already passed", () => {
    const coverage = new RenderCoverage();
    coverage.begin("30x6");
    expect(coverage.coveredSince(coverage.requested, true, false, size)()).toBe(false);
    const before = coverage.requested;
    coverage.begin("30x6");
    coverage.request();
    expect(coverage.coveredSince(before, true, false, size)()).toBe(false);
  });

  it("never covers input that was not routed natively", () => {
    const coverage = new RenderCoverage();
    const before = coverage.requested;
    coverage.request();
    coverage.begin("30x6");
    expect(coverage.coveredSince(before, false, false, size)()).toBe(false);
  });

  it("does not cover a resize by a renderer that read the size before it", () => {
    const coverage = new RenderCoverage();
    const before = coverage.requested;
    // A request the app made on its own while it idled in the read, drawn at the old size.
    coverage.request();
    coverage.begin("30x6");
    let current = "10x6";
    const covered = coverage.coveredSince(before, true, true, () => current);
    expect(covered()).toBe(false);
    // A renderer that started after the resize read the new size and does cover it.
    coverage.request();
    coverage.begin("10x6");
    expect(coverage.coveredSince(before, true, true, () => current)()).toBe(true);
    current = "12x6";
    expect(coverage.coveredSince(before, true, true, () => current)()).toBe(false);
  });
});
