import { describe, expect, it } from "vitest";
import { CapabilityLedger } from "@sytui/host-node";
import {
  createCapabilityInspection,
  createNativeVectorGraphicsEvidenceSource,
} from "../src/capabilities.ts";

function ledger(): CapabilityLedger {
  return new CapabilityLedger({ route: "direct", routeGeneration: "2", epoch: "4" });
}

function vectorGraphicsEvidenceFor(
  witness: {
    readonly route: string;
    readonly routeGeneration: string;
    readonly epoch: string;
  } | null,
) {
  const current = witness ?? { route: "", routeGeneration: "", epoch: "" };
  return {
    ...current,
    nativeSessionGeneration: "1",
    nativeRouteGeneration: "native-1",
    resizeGeneration: "0",
  };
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

  it("requires native vector proof instead of generic observed image evidence", () => {
    const capabilities = ledger();
    capabilities.observe({
      feature: "images",
      state: "observed",
      source: "environment",
      route: "direct",
      routeGeneration: "2",
      observedAt: "1",
    });

    expect(createCapabilityInspection(capabilities).supports("images")).toBe(false);
  });

  it("binds the current route and epoch before reading fresh native proof", () => {
    const capabilities = ledger();
    const calls: string[] = [];
    let witness: {
      readonly route: string;
      readonly routeGeneration: string;
      readonly epoch: string;
    } | null = null;
    const evidence = createNativeVectorGraphicsEvidenceSource(capabilities);
    evidence.bindSession({
      bindHostRouteWitness: (next: typeof witness) => {
        calls.push(`bind:${next?.route}:${next?.routeGeneration}:${next?.epoch}`);
        witness = next;
        return true;
      },
      nativeVectorGraphicsEvidence: () => {
        calls.push("read");
        return vectorGraphicsEvidenceFor(witness);
      },
    });

    expect(evidence.supports()).toBe(true);
    capabilities.beginEpoch("5");
    expect(evidence.supports()).toBe(true);
    expect(calls).toEqual(["bind:direct:2:4", "read", "bind:direct:2:5", "read"]);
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
