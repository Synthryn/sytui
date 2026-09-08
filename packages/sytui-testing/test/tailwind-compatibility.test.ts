import { describe, expect, it } from "vitest";

import manifest from "../../../spec/tailwind-terminal-mapping.json" with { type: "json" };
import {
  createTailwindCompatibilityCorpus,
  runTailwindCompatibilityCorpus,
  type TailwindCompatibilityCorpus,
} from "../src/index.ts";

describe("Tailwind compatibility corpus", () => {
  it("materializes every canonical mapping deterministically", () => {
    const corpus = createCorpus();

    expect(corpus.counts).toEqual({
      entries: 1_567,
      namespaces: 607,
      variants: 137,
      propertyMappings: 427,
      legacyAliases: 25,
    });
    expect(corpus.entries).toHaveLength(1_567);
    expect(corpus.namespaces).toHaveLength(607);
    expect(corpus.variants).toHaveLength(137);
    expect(corpus.propertyMappings).toHaveLength(427);
    expect(corpus.legacyAliases).toHaveLength(25);

    const executable = [...corpus.entries, ...corpus.namespaces, ...corpus.variants];
    expect(new Set(executable.map((probe) => probe.id)).size).toBe(executable.length);
    expect(
      executable
        .filter((probe) => probe.kind !== "variant")
        .every((probe) => !/[<>*]/u.test(probe.token)),
    ).toBe(true);
    expect(
      executable
        .filter((probe) => probe.kind === "entry")
        .every((probe) => probe.token !== probe.label),
    ).toBe(true);
    for (const mapping of corpus.propertyMappings) {
      expect(mapping.property).not.toMatch(/[<>*]/u);
      expect(mapping.label).toBe(mapping.property);
    }

    expect(JSON.stringify(createCorpus())).toBe(JSON.stringify(corpus));
  });

  it("runs every concrete probe through cell and rich compile profiles", () => {
    const report = runTailwindCompatibilityCorpus(createCorpus());
    const executableCount =
      report.corpus.entries.length +
      report.corpus.namespaces.length +
      report.corpus.variants.length;
    expect(report.observations).toHaveLength(executableCount * 2);
    expect(report.passed + report.failed).toBe(report.observations.length);
    expect(report.mismatches).toHaveLength(report.failed);
    expect(report.mismatchGroups.reduce((total, group) => total + group.count, 0)).toBe(
      report.failed,
    );
    expect(report.mismatchGroups.map((group) => group.key)).toEqual(
      report.mismatchGroups
        .map((group) => group.key)
        .toSorted((left, right) => left.localeCompare(right)),
    );
    expect(isTopRootCauseOrder(report.topRootCauses)).toBe(true);

    const probes = new Map(
      [...report.corpus.entries, ...report.corpus.namespaces, ...report.corpus.variants].map(
        (probe) => [probe.id, probe],
      ),
    );
    expect(report.observations.every((observation) => probes.has(observation.id))).toBe(true);
    const diagnostics = report.observations.filter(
      (observation) => observation.observed === "diagnostic",
    );
    expect(diagnostics.map((observation) => observation.code)).toEqual(
      diagnosticCodes(diagnostics, probes),
    );
    const passed = report.observations.filter((observation) => observation.passed);
    expect(
      passed.every((observation) =>
        ["success", "fallback", "semantic", "diagnostic"].includes(observation.observed),
      ),
    ).toBe(true);

    const exactCell = findProbe(report.corpus, "bg-red-500");
    expect(observationsFor(report, exactCell)).toEqual([
      expect.objectContaining({
        profile: "cell",
        expected: "cell",
        observed: "success",
        passed: true,
      }),
      expect.objectContaining({
        profile: "rich",
        expected: "cell",
        observed: "success",
        passed: true,
      }),
    ]);

    const fallback = findProbe(report.corpus, "opacity-10");
    expect(observationsFor(report, fallback)).toEqual([
      expect.objectContaining({
        profile: "cell",
        expected: "cell-fallback",
        observed: "fallback",
        fallbackEvidence: true,
        passed: true,
      }),
      expect.objectContaining({
        profile: "rich",
        expected: "paintir",
        observed: "success",
        fallbackEvidence: true,
        passed: true,
      }),
    ]);

    const unsupported = findProbe(report.corpus, "ease-linear");
    expect(observationsFor(report, unsupported)).toEqual([
      expect.objectContaining({
        profile: "cell",
        expected: "diagnostic",
        observed: "diagnostic",
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        passed: true,
      }),
      expect.objectContaining({
        profile: "rich",
        expected: "diagnostic",
        observed: "diagnostic",
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        passed: true,
      }),
    ]);
  });
});

function createCorpus(): TailwindCompatibilityCorpus {
  return createTailwindCompatibilityCorpus(manifest);
}

function findProbe(corpus: TailwindCompatibilityCorpus, token: string) {
  const probe = [...corpus.entries, ...corpus.namespaces, ...corpus.variants].find(
    (candidate) => candidate.token === token,
  );
  if (probe === undefined) throw new Error(`missing Tailwind compatibility probe: ${token}`);
  return probe;
}

function observationsFor(
  report: ReturnType<typeof runTailwindCompatibilityCorpus>,
  probe: ReturnType<typeof findProbe>,
) {
  return report.observations.filter((observation) => observation.id === probe.id);
}

function diagnosticCodes(
  observations: readonly { readonly id: string }[],
  probes: ReadonlyMap<string, { readonly diagnostic: { readonly code: string } }>,
): readonly (string | null)[] {
  return observations.map((observation) => probes.get(observation.id)?.diagnostic.code ?? null);
}

function isTopRootCauseOrder(
  groups: readonly { readonly count: number; readonly key: string }[],
): boolean {
  return groups.every((group, index) => {
    const next = groups[index + 1];
    return (
      next === undefined ||
      group.count > next.count ||
      (group.count === next.count && group.key.localeCompare(next.key) <= 0)
    );
  });
}
