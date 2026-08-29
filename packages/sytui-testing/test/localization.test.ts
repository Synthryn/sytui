import localizationCases from "./fixtures/localization-cases.json" with { type: "json" };
import { describe, expect, it } from "vitest";

import {
  createLocalizationBaseline,
  runLocalizationSuite,
  serializeLocalizationEvidence,
} from "../src/localization.ts";

type LocalizationRun = ReturnType<typeof runLocalizationSuite>;

let cachedRun: LocalizationRun | null = null;
let cachedBaseline: ReturnType<typeof createLocalizationBaseline> | null = null;

function fullRun(): LocalizationRun {
  if (cachedRun === null) cachedRun = runLocalizationSuite(localizationCases);
  return cachedRun;
}

function standaloneBaseline(): ReturnType<typeof createLocalizationBaseline> {
  if (cachedBaseline === null) cachedBaseline = createLocalizationBaseline();
  return cachedBaseline;
}

describe("SyTUI evidence localization", () => {
  it("localizes at least 28 of 30 isolated semantic and native defects", () => {
    const result = fullRun();

    expect(result.pass).toBe(true);
    expect(result.total).toBe(30);
    expect(result.passed).toBeGreaterThanOrEqual(28);
    expect(result.counts).toEqual({ semantic: 10, "native-applied": 20 });
    expect(result.observations.every((observation) => observation.pass)).toBe(true);
    expect(result.supported).toBe(26);
    expect(result.unsupported).toBe(4);
    expect(result.verified).toBe(false);
    expect(
      result.observations
        .filter((observation) => !observation.verified)
        .map((observation) => observation.id),
    ).toEqual(["semantic-05", "semantic-06", "semantic-08", "semantic-10"]);
  });

  it("keeps semantic and applied-native evidence deterministic and rejects an incomplete fixture", () => {
    const first = serializeLocalizationEvidence(standaloneBaseline());
    const second = serializeLocalizationEvidence(fullRun().baseline);
    const result = runLocalizationSuite(localizationCases.slice(0, 29));

    expect(first).toBe(second);
    expect(first).toContain('"native-applied"');
    expect(result.pass).toBe(false);
    expect(result.fixtureErrors).toContain("expected 30 cases, received 29");
  });

  it("records the native commit, geometry, frame, and output witnesses", () => {
    const result = fullRun();

    expect(result.pipeline).toMatchObject({
      authoredKind: "view",
      sceneRevision: "1",
      viewportColumns: 80,
      viewportRows: 24,
    });
    expect(result.baseline.semantic.revision).toBe("1");
    expect(result.baseline["native-applied"].viewportColumns).toBe("80");
    expect(result.baseline["native-applied"].transactionId).toMatch(/^[1-9][0-9]*$/u);
    expect(result.baseline["native-applied"].frameHash).toMatch(/^[1-9][0-9]*$/u);
    expect(result.baseline["native-applied"].geometryHash).toMatch(/^[1-9][0-9]*$/u);
    expect(result.baseline["native-applied"].outputBytes).toMatch(/^[1-9][0-9]*$/u);
    expect(result.baseline["native-applied"].outputWitness).toContain(":");
  });

  it("uses the requested semantic session generation and viewport", () => {
    const result = runLocalizationSuite(localizationCases, {
      sessionGeneration: 9n,
      viewport: { columns: 40, rows: 8 },
    });

    expect(result.pass).toBe(true);
    expect(result.baseline.semantic.generation).toBe("9");
    expect(result.baseline["native-applied"].viewportColumns).toBe("40");
    expect(result.baseline["native-applied"].viewportRows).toBe("8");
    expect(result.baseline["native-applied"].appliedGeneration).toBe("9");
  });
});
