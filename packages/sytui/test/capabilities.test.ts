import { describe, expect, it, vi } from "vitest";
import { CapabilityLedger } from "../src/host/index.ts";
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
  it("reads no answers from a disposed session instead of throwing over the first failure", () => {
    const evidence = createNativeVectorGraphicsEvidenceSource(ledger());
    const disposed = (): never => {
      throw new Error("native session is already disposed");
    };
    expect(() => evidence.bindSession({ terminalObservation: disposed })).not.toThrow();
    expect(() => evidence.refresh()).not.toThrow();
    expect(evidence.replies()).toBeNull();
  });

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
      state: "unknown",
      source: "probe",
    });
    expect(inspection.get("clipboard")).toMatchObject({
      state: "unknown",
      source: "environment",
    });
    expect(inspection.supports("keyboard")).toBe(true);
    expect(inspection.supports("images")).toBe(false);
    expect(inspection.supports("clipboard")).toBe(false);
    expect(inspection.snapshot.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown", source: "probe" }),
    );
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

    const inspection = createCapabilityInspection(capabilities);
    expect(inspection.supports("images")).toBe(false);
    expect(inspection.get("images")).toMatchObject({ state: "unknown", source: "probe" });
    expect(inspection.snapshot.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown", source: "probe" }),
    );
    expect(inspection.snapshot.evidence).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown", source: "probe" }),
    );
  });

  it("projects current native proof and rebinds before reads after route changes", () => {
    const capabilities = ledger();
    const calls: string[] = [];
    let witness: {
      readonly route: string;
      readonly routeGeneration: string;
      readonly epoch: string;
    } | null = null;
    let proof: ReturnType<typeof vectorGraphicsEvidenceFor> | null = null;
    const evidence = createNativeVectorGraphicsEvidenceSource(capabilities);
    evidence.bindSession({
      bindHostRouteWitness: (next: typeof witness) => {
        calls.push(`bind:${next?.route}:${next?.routeGeneration}:${next?.epoch}`);
        witness = next;
        proof = null;
        return true;
      },
      nativeVectorGraphicsEvidence: () => {
        calls.push("read");
        return proof;
      },
    });
    proof = vectorGraphicsEvidenceFor(witness);
    const inspection = createCapabilityInspection(capabilities, (snapshot) =>
      evidence.record(snapshot, true),
    );

    const initial = inspection.snapshot;
    expect(inspection.get("images")).toMatchObject({ state: "observed", epoch: "4" });
    expect(initial.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "observed", epoch: "4" }),
    );
    expect(initial.evidence).toContainEqual(
      expect.objectContaining({ feature: "images", state: "observed" }),
    );

    capabilities.beginEpoch("5");
    expect(inspection.get("images")).toMatchObject({ state: "unknown", epoch: "5" });
    expect(calls.slice(-2)).toEqual(["bind:direct:2:5", "read"]);

    proof = vectorGraphicsEvidenceFor(witness);
    const currentEpoch = inspection.snapshot;
    expect(currentEpoch.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "observed", epoch: "5" }),
    );

    capabilities.beginRoute("next", "3", "6");
    const nextRoute = inspection.snapshot;
    expect(nextRoute.records).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown", route: "next", epoch: "6" }),
    );
    expect(nextRoute.evidence).toContainEqual(
      expect.objectContaining({ feature: "images", state: "unknown" }),
    );
    expect(calls.slice(-2)).toEqual(["bind:next:3:6", "read"]);

    proof = vectorGraphicsEvidenceFor(witness);
    expect(inspection.supports("images")).toBe(true);
    expect(inspection.get("images")).toMatchObject({
      state: "observed",
      route: "next",
      routeGeneration: "3",
      epoch: "6",
    });
  });

  it("synchronizes native route bindings once per current generation and ignores old snapshots", () => {
    const capabilities = ledger();
    const calls: string[] = [];
    let witness: {
      readonly route: string;
      readonly routeGeneration: string;
      readonly epoch: string;
    } | null = null;
    let proof: ReturnType<typeof vectorGraphicsEvidenceFor> | null = null;
    const evidence = createNativeVectorGraphicsEvidenceSource(capabilities);
    evidence.bindSession({
      bindHostRouteWitness: (next: typeof witness) => {
        calls.push(`bind:${next?.route}:${next?.routeGeneration}:${next?.epoch}`);
        witness = next;
        proof = null;
        return true;
      },
      nativeVectorGraphicsEvidence: () => {
        calls.push("read");
        return proof;
      },
    });
    const original = capabilities.snapshot;

    expect(evidence.syncRoute()).toBe(true);
    expect(calls).toEqual(["bind:direct:2:4"]);

    capabilities.beginRoute("next", "3", "5");
    expect(evidence.syncRoute()).toBe(true);
    expect(calls).toEqual(["bind:direct:2:4", "bind:next:3:5"]);

    proof = vectorGraphicsEvidenceFor(witness);
    const current = capabilities.snapshot;
    expect(evidence.record(current, true)).toMatchObject({
      route: "next",
      routeGeneration: "3",
      epoch: "5",
      state: "observed",
    });
    expect(evidence.record(original, true)).toMatchObject({
      route: "direct",
      routeGeneration: "2",
      epoch: "4",
      state: "unknown",
    });
    expect(evidence.record(current, true)).toMatchObject({
      route: "next",
      routeGeneration: "3",
      epoch: "5",
      state: "observed",
    });
    expect(witness).toEqual({ route: "next", routeGeneration: "3", epoch: "5" });
    expect(calls).toEqual(["bind:direct:2:4", "bind:next:3:5", "read", "read"]);
  });

  it("notifies subscribers once when the native proof flips without a ledger change", () => {
    const capabilities = ledger();
    let proof: ReturnType<typeof vectorGraphicsEvidenceFor> | null = null;
    let witness: { route: string; routeGeneration: string; epoch: string } | null = null;
    const evidence = createNativeVectorGraphicsEvidenceSource(capabilities);
    evidence.bindSession({
      bindHostRouteWitness: (next: typeof witness) => {
        witness = next;
        return true;
      },
      nativeVectorGraphicsEvidence: () => proof,
    });
    const heard = vi.fn<() => void>();
    evidence.subscribe(heard);

    evidence.refresh();
    expect(heard).not.toHaveBeenCalled();

    proof = vectorGraphicsEvidenceFor(witness);
    evidence.refresh();
    evidence.refresh();
    expect(heard).toHaveBeenCalledTimes(1);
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
