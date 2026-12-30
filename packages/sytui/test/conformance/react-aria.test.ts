import { describe, expect, it } from "vitest";
import { divergences } from "./react-aria/diff.ts";
import knownDivergences from "./react-aria/known-divergences.json" with { type: "json" };
import components from "./react-aria/reference-components.json" with { type: "json" };
import forms from "./react-aria/reference-forms.json" with { type: "json" };
import { suiteScenarios, type State } from "./react-aria/trace.ts";

// The reference traces carry what React Aria Components did in Chrome (versions inside), so no
// browser is needed here. `known-divergences.json` lists where SyTUI differs and why: a new
// difference fails, and so does a listed one that is gone.
const SUITES = [
  ["components", components.trace],
  ["forms", forms.trace],
] as const;

type Traces = Readonly<Record<string, readonly State[]>>;
type Listed = Readonly<Record<string, Readonly<Record<string, string>>>>;

function recorded(traces: Traces, name: string): readonly State[] {
  return traces[name] ?? [];
}

function known(listed: Listed, name: string): string[] {
  return Object.keys(listed[name] ?? {});
}

describe.each(SUITES)("behaves as React Aria: %s", (suite, reference) => {
  const { names, run } = suiteScenarios(suite);
  const traces: Traces = reference;
  const listed: Listed = knownDivergences[suite];

  it("has a reference trace for every scenario", () => {
    expect(names.toSorted()).toEqual(Object.keys(traces).toSorted());
  });

  it.each(names)("%s", { timeout: 60_000 }, async (name) => {
    expect(divergences(recorded(traces, name), await run(name))).toEqual(known(listed, name));
  });
});
