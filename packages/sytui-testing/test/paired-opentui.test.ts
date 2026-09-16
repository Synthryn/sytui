import { describe, expect, it } from "vitest";

import {
  OPENTUI_PINNED_REVISION,
  PAIRED_COMMON_SCENARIOS,
  assertPairedObservation,
  runPairedBenchmark,
  validatePairedObservation,
  type PairedBenchmarkAdapter,
  type PairedObservation,
  type PairedScenario,
} from "../../../benchmarks/paired-opentui/index.ts";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

function observationFor(scenario: PairedScenario): PairedObservation {
  switch (scenario.id) {
    case "stack-layout":
      return {
        input: [],
        layout: [
          {
            id: "root",
            label: "dashboard",
            rect: { column: 0, height: 12, row: 0, width: 40 },
            role: "root",
          },
          {
            id: "header",
            label: "header",
            rect: { column: 0, height: 2, row: 0, width: 40 },
            role: "region",
          },
          {
            id: "content",
            label: "content",
            rect: { column: 0, height: 7, row: 2, width: 40 },
            role: "region",
          },
          {
            id: "footer",
            label: "footer",
            rect: { column: 0, height: 3, row: 9, width: 40 },
            role: "region",
          },
        ],
        render: {
          columns: 40,
          lines: ["Dashboard", "", "Ready", "", "", "", "", "", "", "", "", ""],
          rows: 12,
        },
        scenarioId: scenario.id,
        text: [
          { id: "title", value: "Dashboard" },
          { id: "status", value: "Ready" },
        ],
        viewport: { columns: 40, rows: 12 },
      };
    case "wrapped-text":
      return {
        input: [],
        layout: [
          {
            id: "root",
            label: "text sample",
            rect: { column: 0, height: 8, row: 0, width: 24 },
            role: "root",
          },
          {
            id: "paragraph",
            label: "paragraph",
            rect: { column: 0, height: 8, row: 0, width: 24 },
            role: "paragraph",
          },
        ],
        render: {
          columns: 24,
          lines: [
            "Common text wraps at the",
            "viewport edge without",
            "losing content.",
            "",
            "",
            "",
            "",
            "",
          ],
          rows: 8,
        },
        scenarioId: scenario.id,
        text: [
          { id: "body", value: "Common text wraps at the viewport edge without losing content." },
        ],
        viewport: { columns: 24, rows: 8 },
      };
    case "focus-input":
      return {
        input: [
          { accepted: true, focusId: "first", key: "Tab", targetId: "first" },
          { accepted: true, focusId: "first", key: "Enter", targetId: "first" },
          { accepted: true, focusId: "second", key: "Tab", targetId: "second" },
          { accepted: true, focusId: "second", key: "Enter", targetId: "second" },
        ],
        layout: [
          {
            id: "root",
            label: "controls",
            rect: { column: 0, height: 8, row: 0, width: 32 },
            role: "root",
          },
          {
            id: "first",
            label: "First",
            rect: { column: 0, height: 1, row: 1, width: 10 },
            role: "button",
          },
          {
            id: "second",
            label: "Second",
            rect: { column: 0, height: 1, row: 3, width: 10 },
            role: "button",
          },
        ],
        render: {
          columns: 32,
          lines: ["", "First", "", "Second", "", "", "", ""],
          rows: 8,
        },
        scenarioId: scenario.id,
        text: [
          { id: "first-label", value: "First" },
          { id: "second-label", value: "Second" },
        ],
        viewport: { columns: 32, rows: 8 },
      };
  }
}

type Mutation = "rect" | "render";

function mutateObservation(observation: PairedObservation, mutation: Mutation): PairedObservation {
  if (mutation === "rect") {
    return {
      ...observation,
      layout: observation.layout.map((node) =>
        node.id === "content" ? { ...node, rect: { ...node.rect, row: 3 } } : node,
      ),
    };
  }
  return {
    ...observation,
    render: {
      ...observation.render,
      lines: observation.render.lines.map((line, index) => (index === 3 ? "changed" : line)),
    },
  };
}

function fakeAdapter(
  engine: "sytui" | "opentui",
  phases: string[] = [],
  mutation: Mutation | null = null,
): PairedBenchmarkAdapter {
  return {
    manifest: {
      adapterId: `fake-${engine}`,
      adapterRevision: "0.1",
      artifactHash: engine === "sytui" ? HASH_A : HASH_B,
      engine,
      lockHash: engine === "sytui" ? HASH_A : HASH_B,
      sourceHash: engine === "sytui" ? HASH_A : HASH_B,
      sourceRevision: engine === "sytui" ? "sytui-test" : OPENTUI_PINNED_REVISION,
    },
    run: (scenario, context) => {
      phases.push(`${engine}:${context.phase}`);
      const observation = observationFor(scenario);
      return context.phase === "measure" && mutation !== null
        ? mutateObservation(observation, mutation)
        : observation;
    },
  };
}

function requiredScenario(index: number): PairedScenario {
  const scenario = PAIRED_COMMON_SCENARIOS[index];
  if (scenario === undefined) throw new Error("fixture missing");
  return scenario;
}

describe("paired SyTUI/OpenTUI benchmark harness", () => {
  it("validates fake adapters before collecting seeded AB/BA timings", async () => {
    const phases: string[] = [];
    let clock = 0;
    const report = await runPairedBenchmark({
      adapters: [fakeAdapter("sytui", phases), fakeAdapter("opentui", phases)],
      bootstrapResamples: 64,
      nowMicros: () => {
        clock += 100;
        return clock;
      },
      samples: 4,
      seed: 7,
      warmup: 0,
    });
    const firstMeasure = phases.findIndex((phase) => phase.endsWith(":measure"));

    expect(firstMeasure).toBeGreaterThan(1);
    expect(report.opentui.pinnedRevision).toBe(OPENTUI_PINNED_REVISION);
    expect(report.claim).toBe("descriptive-only");
    expect(report.scenarios).toHaveLength(PAIRED_COMMON_SCENARIOS.length);
    expect(report.provenance.hashes.runtime).toMatch(/^[a-f0-9]{64}$/u);
    for (const scenario of report.scenarios) {
      expect(scenario.pairGapQuality.orderCounts).toEqual({ ab: 2, ba: 2 });
      expect(scenario.pairGapQuality.balancedOrders).toBe(true);
      expect(scenario.pairGapQuality.semanticAgreement).toBe(true);
      expect(scenario.bootstrap.resamples).toBe(64);
      expect(scenario.delta.samplesMicros).toEqual([0, 0, 0, 0]);
    }
  });

  it("rejects a malformed fake observation at the semantic boundary", () => {
    const scenario = requiredScenario(0);
    const malformed = { ...observationFor(scenario), render: { columns: 1, lines: [], rows: 1 } };
    const result = validatePairedObservation(scenario, malformed);
    expect(result.ok).toBe(false);
    expect(() => assertPairedObservation(scenario, malformed)).toThrow(
      "observation.render dimensions do not match the viewport",
    );
  });

  it.each(["rect", "render"] as const)(
    "rejects a %s mutation after semantic preflight",
    async (mutation) => {
      const scenario = requiredScenario(0);
      const baseline = assertPairedObservation(scenario, observationFor(scenario));
      const changed = assertPairedObservation(
        scenario,
        mutateObservation(observationFor(scenario), mutation),
      );
      expect(changed.semanticHash).not.toBe(baseline.semanticHash);
      await expect(
        runPairedBenchmark({
          adapters: [fakeAdapter("sytui", [], mutation), fakeAdapter("opentui")],
          bootstrapResamples: 4,
          scenarios: [scenario],
          samples: 2,
          warmup: 0,
        }),
      ).rejects.toThrow("changed its timed semantic witness");
    },
  );

  it("keeps source, lock, and artifact identities in machine-readable provenance", async () => {
    const scenario = requiredScenario(1);
    const report = await runPairedBenchmark({
      adapters: [fakeAdapter("sytui"), fakeAdapter("opentui")],
      scenarios: [scenario],
      samples: 1,
      warmup: 0,
    });
    expect(report.provenance.hashes.source.sytui).toBe(HASH_A);
    expect(report.provenance.hashes.lock.opentui).toBe(HASH_B);
    expect(report.provenance.hashes.artifact.opentui).toBe(HASH_B);
  });
});
