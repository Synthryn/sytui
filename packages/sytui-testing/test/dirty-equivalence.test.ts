import { describe, expect, it } from "vitest";

import {
  DIRTY_EQUIVALENCE_CORPUS,
  DIRTY_BENCHMARK_WORKLOADS,
  benchmarkDirtyPaths,
  dirtyRuntimeDiagnostics,
  renderCleanFrame,
  renderDirtyFrame,
  runDirtyEquivalence,
  runDirtyValueGate,
} from "../src/index.ts";

const DIRTY_SMOKE_TRANSITION_COUNT = 10_000;

describe("dirty equivalence and value gate", () => {
  it("matches the clean renderer for the fixed corpus and a generated smoke sequence", () => {
    const first = runDirtyEquivalence({ transitions: DIRTY_SMOKE_TRANSITION_COUNT });
    const second = runDirtyEquivalence({ transitions: DIRTY_SMOKE_TRANSITION_COUNT });

    expect(first.status).toBe("passed");
    expect(first.corpus.transitions).toBe(DIRTY_EQUIVALENCE_CORPUS.length);
    expect(first.generated.transitions).toBe(DIRTY_SMOKE_TRANSITION_COUNT);
    expect(first.generated.mismatches).toBe(0);
    expect(first.generated.cleanHash).toBe(first.generated.dirtyHash);
    expect(first.generated.cleanHash).toBe(second.generated.cleanHash);
    expect(first.implementation).toBeNull();
    expect(first.implementationBound).toBe(false);
    expect(first.implementationStatus).toBe("unavailable");
    expect(first.candidatePaths).toEqual([]);
    expect(first.unavailablePaths).toEqual(["layout", "cache", "composition", "scroll", "patch"]);
  }, 120_000);

  it("fails closed on the first clean-versus-dirty mismatch", () => {
    const report = runDirtyEquivalence({
      dirtyRender: (state, previous, transition) => {
        const frame = [...renderCleanFrame(state, previous, transition)];
        frame[0] = 1;
        return frame;
      },
      transitions: 4,
    });

    expect(report.status).toBe("failed");
    expect(report.generated.mismatches).toBe(4);
    expect(report.generated.firstMismatch?.cell).toBe(0);
  });

  it("keeps dirty work disabled when runtime evidence is unavailable", () => {
    const equivalence = runDirtyEquivalence({ transitions: 8 });
    const report = runDirtyValueGate({ equivalence });

    expect(report.status).toBe("unavailable");
    expect(report.availability).toBe("unavailable");
    expect(report.admitDirtyWork).toBe(false);
    expect(report.diagnostics.join(" ")).toContain("full rebuild");
  });

  it("keeps synthetic timing evidence unavailable without native binding", () => {
    const equivalence = runDirtyEquivalence({
      cleanRender: renderCleanFrame,
      dirtyRender: renderDirtyFrame,
      transitions: 8,
    });
    const report = runDirtyValueGate({
      equivalence,
      evidence: [
        {
          class: "sparse",
          cleanCpuMicros: 100,
          cleanMemoryBytes: 1_000,
          cleanP95Micros: 100,
          dirtyCpuMicros: 70,
          dirtyMemoryBytes: 1_000,
          dirtyP95Micros: 70,
          workloadId: "sparse-layout",
        },
        {
          class: "sparse",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 140,
          dirtyMemoryBytes: 2_000,
          dirtyP95Micros: 140,
          workloadId: "sparse-scroll",
        },
        {
          class: "common",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 200,
          dirtyMemoryBytes: 2_100,
          dirtyP95Micros: 200,
          workloadId: "common-patch",
        },
      ],
      runtime: dirtyRuntimeDiagnostics({
        availability: "available",
        dedicatedHost: true,
        enabled: true,
        reason: "test runtime",
        timingGate: true,
      }),
    });

    expect(report.status).toBe("unavailable");
    expect(report.availability).toBe("unavailable");
    expect(report.runtime.availability).toBe("available");
    expect(report.admitDirtyWork).toBe(false);
    expect(report.sparseWinPercent).toBe(30);
    expect(report.maxMemoryRegressionPercent).toBe(5);
    expect(report.sparse.every((workload) => !workload.admitted)).toBe(true);
    expect(report.diagnostics.join(" ")).toContain("native dirty implementation evidence");
    expect(report.diagnostics.join(" ")).not.toContain("did not clear the p95");
  });

  it("keeps scalar benchmark checkpoints fail-closed without native provenance", () => {
    let nowMicros = 0;
    const evidence = benchmarkDirtyPaths(2, () => {
      nowMicros += 100;
      return nowMicros;
    });
    const report = runDirtyValueGate({
      equivalence: runDirtyEquivalence({ transitions: 8 }),
      evidence,
      runtime: dirtyRuntimeDiagnostics({
        availability: "available",
        dedicatedHost: true,
        enabled: true,
        reason: "test runtime",
        timingGate: true,
      }),
    });

    expect(evidence).toHaveLength(3);
    expect(evidence.every((entry) => entry.implementationHash === undefined)).toBe(true);
    expect(evidence.every((entry) => entry.artifactHash === undefined)).toBe(true);
    expect(report.availability).toBe("unavailable");
    expect(report.runtime.availability).toBe("available");
    expect(report.admitDirtyWork).toBe(false);
    expect(report.diagnostics.join(" ")).toContain("authenticated native implementation");
  });

  it("uses the named path and mutation density for every benchmark checkpoint", () => {
    const observed: Record<
      keyof typeof DIRTY_BENCHMARK_WORKLOADS,
      Array<{ delta: number; path: string }>
    > = {
      "common-patch": [],
      "sparse-layout": [],
      "sparse-scroll": [],
    };

    const evidence = benchmarkDirtyPaths(
      10,
      () => 0,
      (workloadId, transition) => {
        observed[workloadId].push({ delta: transition.delta, path: transition.path });
      },
    );

    const workloadIds = ["sparse-layout", "sparse-scroll", "common-patch"] as const;
    expect(evidence.map((entry) => entry.workloadId)).toEqual(workloadIds);
    for (const workloadId of workloadIds) {
      const definition = DIRTY_BENCHMARK_WORKLOADS[workloadId];
      const transitions = observed[workloadId];
      expect(transitions).toHaveLength(10);
      expect(evidence.find((entry) => entry.workloadId === workloadId)?.class).toBe(
        definition.class,
      );
      expect(new Set(transitions.map((transition) => transition.path))).toEqual(
        new Set([definition.path]),
      );
      const mutations = transitions.filter((transition) => transition.delta !== 0);
      expect(mutations).toHaveLength(Math.round(10 * definition.mutationDensity));
    }
  });

  it("rounds sparse mutation targets at minimum and non-multiple sizes", () => {
    const minimum: Record<
      keyof typeof DIRTY_BENCHMARK_WORKLOADS,
      Array<{ delta: number; path: string }>
    > = {
      "common-patch": [],
      "sparse-layout": [],
      "sparse-scroll": [],
    };
    benchmarkDirtyPaths(
      2,
      () => 0,
      (workloadId, transition) => {
        minimum[workloadId].push({ delta: transition.delta, path: transition.path });
      },
    );

    expect(minimum["sparse-layout"]).toHaveLength(2);
    expect(minimum["sparse-layout"].filter((transition) => transition.delta !== 0)).toHaveLength(0);
    expect(minimum["sparse-scroll"].filter((transition) => transition.delta !== 0)).toHaveLength(0);
    expect(minimum["common-patch"].filter((transition) => transition.delta !== 0)).toHaveLength(2);

    const nonMultiple: Record<
      keyof typeof DIRTY_BENCHMARK_WORKLOADS,
      Array<{ delta: number; path: string }>
    > = {
      "common-patch": [],
      "sparse-layout": [],
      "sparse-scroll": [],
    };
    benchmarkDirtyPaths(
      11,
      () => 0,
      (workloadId, transition) => {
        nonMultiple[workloadId].push({ delta: transition.delta, path: transition.path });
      },
    );

    expect(nonMultiple["sparse-layout"]).toHaveLength(11);
    expect(
      nonMultiple["sparse-layout"].filter((transition) => transition.delta !== 0),
    ).toHaveLength(1);
    expect(
      nonMultiple["sparse-scroll"].filter((transition) => transition.delta !== 0),
    ).toHaveLength(1);
    expect(nonMultiple["common-patch"].filter((transition) => transition.delta !== 0)).toHaveLength(
      11,
    );
  });

  it("rejects conditional runtime evidence even when the opt-in flag is enabled", () => {
    const equivalence = runDirtyEquivalence({ transitions: 8 });
    const report = runDirtyValueGate({
      equivalence,
      evidence: [
        {
          class: "sparse",
          cleanCpuMicros: 100,
          cleanMemoryBytes: 1_000,
          cleanP95Micros: 100,
          dirtyCpuMicros: 70,
          dirtyMemoryBytes: 1_000,
          dirtyP95Micros: 70,
          workloadId: "sparse-layout",
        },
        {
          class: "sparse",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 140,
          dirtyMemoryBytes: 2_000,
          dirtyP95Micros: 140,
          workloadId: "sparse-scroll",
        },
        {
          class: "common",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 200,
          dirtyMemoryBytes: 2_100,
          dirtyP95Micros: 200,
          workloadId: "common-patch",
        },
      ],
      runtime: dirtyRuntimeDiagnostics({
        availability: "conditional",
        dedicatedHost: true,
        enabled: true,
        reason: "conditional test runtime",
        timingGate: true,
      }),
    });

    expect(report.status).toBe("unavailable");
    expect(report.availability).toBe("unavailable");
    expect(report.runtime.availability).toBe("conditional");
    expect(report.admitDirtyWork).toBe(false);
    expect(report.diagnostics.join(" ")).toContain("available dedicated runtime");
  });

  it("rejects an empty common workload set instead of treating it as a pass", () => {
    const equivalence = runDirtyEquivalence({ transitions: 8 });
    const report = runDirtyValueGate({
      equivalence,
      evidence: [
        {
          class: "sparse",
          cleanCpuMicros: 100,
          cleanMemoryBytes: 1_000,
          cleanP95Micros: 100,
          dirtyCpuMicros: 70,
          dirtyMemoryBytes: 1_000,
          dirtyP95Micros: 70,
          workloadId: "sparse-layout",
        },
        {
          class: "sparse",
          cleanCpuMicros: 200,
          cleanMemoryBytes: 2_000,
          cleanP95Micros: 200,
          dirtyCpuMicros: 140,
          dirtyMemoryBytes: 2_000,
          dirtyP95Micros: 140,
          workloadId: "sparse-scroll",
        },
      ],
      runtime: dirtyRuntimeDiagnostics({
        availability: "available",
        dedicatedHost: true,
        enabled: true,
        reason: "test runtime",
        timingGate: true,
      }),
    });

    expect(report.status).toBe("unavailable");
    expect(report.admitDirtyWork).toBe(false);
    expect(report.diagnostics.join(" ")).toContain("at least one common workload");
  });
});
