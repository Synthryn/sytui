import { describe, expect, it } from "vitest";
import { RenderCoverage } from "../../src/host/app-render-coverage.ts";

describe("render coverage", () => {
  it("covers an input only once a renderer started after a request it announced", () => {
    const coverage = new RenderCoverage();
    const before = coverage.requested;
    coverage.request();
    const covered = coverage.coveredSince(before, true);
    expect(covered()).toBe(false);
    coverage.begin();
    expect(covered()).toBe(true);
  });

  it("does not cover input that requested nothing or a request a renderer already passed", () => {
    const coverage = new RenderCoverage();
    coverage.begin();
    expect(coverage.coveredSince(coverage.requested, true)()).toBe(false);
    const before = coverage.requested;
    coverage.begin();
    coverage.request();
    expect(coverage.coveredSince(before, true)()).toBe(false);
  });

  it("never covers input that was not routed natively", () => {
    const coverage = new RenderCoverage();
    const before = coverage.requested;
    coverage.request();
    coverage.begin();
    expect(coverage.coveredSince(before, false)()).toBe(false);
  });
});
