import { describe, expect, it } from "vitest";
import { CapabilityLedger } from "@sytui/host-node";
import { createCapabilityInspection } from "../src/capabilities.ts";

function ledger(): CapabilityLedger {
  return new CapabilityLedger({ route: "direct", routeGeneration: "2", epoch: "4" });
}

describe("public terminal capability inspection", () => {
  it("projects observed, unsupported, and unknown states without host records", () => {
    const capabilities = ledger();
    capabilities.observe({
      feature: "keyboard",
      state: "observed",
      source: "platform",
      route: "direct",
      routeGeneration: "2",
      observedAt: "1",
    });
    capabilities.observe({
      feature: "images",
      state: "unsupported",
      source: "environment",
      route: "direct",
      routeGeneration: "2",
      observedAt: "2",
    });

    const inspection = createCapabilityInspection(capabilities);
    expect(inspection.get("keyboard")).toMatchObject({
      state: "observed",
      source: "configuration",
    });
    expect(inspection.get("images")).toMatchObject({
      state: "unsupported",
      source: "environment",
    });
    expect(inspection.get("clipboard")).toMatchObject({
      state: "unknown",
      source: "environment",
    });
    expect(inspection.supports("keyboard")).toBe(true);
    expect(inspection.supports("images")).toBe(false);
    expect(inspection.supports("clipboard")).toBe(false);
  });

  it("quarantines stale route generations and exposes the current identity", () => {
    const capabilities = ledger();
    const receipt = capabilities.observe({
      feature: "mouse",
      state: "observed",
      source: "route-observation",
      route: "old-route",
      routeGeneration: "1",
      observedAt: "1",
      presentationObservation: true,
    });

    expect(receipt).toMatchObject({ outcome: "quarantined", reason: "stale-route" });
    const inspection = createCapabilityInspection(capabilities);
    expect(inspection.snapshot).toMatchObject({
      route: "direct",
      routeGeneration: "2",
      quarantinedObservations: 1,
    });
    expect(inspection.get("mouse").state).toBe("unknown");
  });

  it("keeps unsupported pointer contact behavior explicit and single-primary", () => {
    const capabilities = ledger();
    capabilities.observe({
      feature: "mouse",
      state: "unsupported",
      source: "platform",
      route: "direct",
      routeGeneration: "2",
      observedAt: "1",
    });

    const inspection = createCapabilityInspection(capabilities);
    expect(inspection.pointer).toMatchObject({
      feature: "mouse",
      state: "unsupported",
      contactPolicy: "single-primary",
      record: { contactPolicy: "single-primary" },
    });
  });
});
