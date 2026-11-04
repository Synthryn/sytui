import { describe, expect, it } from "vitest";

import manifest from "../../../spec/tailwind-terminal-mapping.json" with { type: "json" };
import { compileStyle } from "@sytui/core";
import {
  createTailwindCompatibilityCorpus,
  runTailwindCompatibilityCorpus,
  type TailwindCompatibilityProbe,
  type TailwindCompatibilityProfile,
  type TailwindCompatibilityRoute,
} from "../src/index.ts";
import { oracleForSuccess } from "../src/tailwind-compatibility-oracles.ts";
import { richWitnessUtilities } from "../src/tailwind-compatibility-rich-oracles.ts";

const corpus = createTailwindCompatibilityCorpus(manifest);
const report = runTailwindCompatibilityCorpus(corpus);

function probeFor(token: string): TailwindCompatibilityProbe {
  const probe = corpus.entries.find((candidate) => candidate.token === token);
  if (probe === undefined) throw new Error(`missing entry probe ${token}`);
  return probe;
}

function entryObservations(token: string) {
  return report.observations.filter((o) => o.token === token).filter((o) => o.kind === "entry");
}

function inputFor(profile: TailwindCompatibilityProfile, utilities: string) {
  const colorDepth = profile === "cell" ? "ansi256" : "truecolor";
  return {
    utilities,
    capabilities: { colorDepth, mouse: false, reducedMotion: false },
    environment: { colorDepth, colorScheme: "dark", viewportWidth: 1_280 },
  } as const;
}

function compiled(profile: TailwindCompatibilityProfile, utilities: string) {
  const result = compileStyle(inputFor(profile, utilities));
  if (!result.ok) throw new Error(`fixture did not compile: ${utilities}: ${result.error.code}`);
  return result.value;
}

/** Oracle verdict for `probe`'s route when the product compiled `utilities` instead. */
function verdict(
  token: string,
  profile: TailwindCompatibilityProfile,
  route: TailwindCompatibilityRoute,
  utilities: string,
) {
  const probe = probeFor(token);
  return oracleForSuccess(probe, profile, route, compiled(profile, utilities), (p, q) =>
    inputFor(p, q.token),
  );
}

describe("Tailwind compatibility typed rich paint witnesses", () => {
  it("records every supported typography, gradient, radius, shadow and opacity utility as supported", () => {
    // [token, cell route, rich route]: the compatibility contract for these utilities.
    const routes: readonly (readonly [string, string, string])[] = [
      ["font-thin", "cell-fallback", "paintir"],
      ["font-extralight", "cell-fallback", "paintir"],
      ["font-semibold", "cell-fallback", "paintir"],
      ["font-black", "cell-fallback", "paintir"],
      ["font-mono", "cell-fallback", "paintir"],
      ["text-2xl", "cell-fallback", "paintir"],
      ["text-9xl", "cell-fallback", "paintir"],
      ["font-normal", "cell", "cell"],
      ["font-sans", "cell", "cell"],
      ["text-xs", "cell", "cell"],
      ["text-xl", "cell", "cell"],
      ["not-italic", "cell", "cell"],
      ["bg-gradient-to-tr", "cell-fallback", "paintir"],
      ["from-red-100", "cell-fallback", "paintir"],
      ["via-white", "cell-fallback", "paintir"],
      ["to-black", "cell-fallback", "paintir"],
      ["rounded", "cell-fallback", "paintir"],
      ["rounded-xl", "cell-fallback", "paintir"],
      ["rounded-t-xl", "cell-fallback", "paintir"],
      ["rounded-br-3xl", "cell-fallback", "paintir"],
      ["shadow", "cell-fallback", "paintir"],
      ["shadow-2xl", "cell-fallback", "paintir"],
      ["shadow-inner", "cell-fallback", "paintir"],
      ["shadow-none", "cell", "cell"],
      ["opacity-50", "cell-fallback", "paintir"],
      ["border-t-2", "cell", "cell"],
    ];
    for (const [token, cell, rich] of routes) {
      const observations = entryObservations(token);
      expect(
        observations.map(({ profile, expected, passed }) => ({ profile, expected, passed })),
        token,
      ).toEqual([
        { profile: "cell", expected: cell, passed: true },
        { profile: "rich", expected: rich, passed: true },
      ]);
    }
  });

  it("leaves no product mismatch among concrete probes and still diagnoses unsupported spellings", () => {
    expect(report.productFailed).toBe(0);
    for (const token of ["font-serif", "font-hairline", "shadow-outline"]) {
      expect(
        entryObservations(token).map(({ expected, observed }) => ({ expected, observed })),
        token,
      ).toEqual([
        { expected: "diagnostic", observed: "diagnostic" },
        { expected: "diagnostic", observed: "diagnostic" },
      ]);
    }
  });

  it("witnesses bare gradient shapes and stops through the companions that make them paint", () => {
    expect(richWitnessUtilities(probeFor("bg-gradient-to-tr"))).toBe(
      "bg-gradient-to-tr from-black to-white",
    );
    expect(richWitnessUtilities(probeFor("via-white"))).toBe(
      "bg-gradient-to-b from-black via-white to-white",
    );
    expect(richWitnessUtilities(probeFor("rounded-xl"))).toBe("rounded-xl");
    // A bare shape compiles to no gradient at all, so it must not satisfy the PaintIR witness.
    const bare = verdict("bg-gradient-to-tr", "rich", "paintir", "bg-gradient-to-tr");
    expect(bare.observed).toBe(false);
  });

  it("accepts the exact typed paint and rejects a different typography, direction, corner or preset", () => {
    expect(verdict("font-thin", "rich", "paintir", "font-thin").observed).toBe(true);
    expect(verdict("font-thin", "rich", "paintir", "font-black").observed).toBe(false);
    expect(verdict("font-black", "cell", "cell-fallback", "font-black").observed).toBe(true);
    // Cells draw weights of 600 and heavier bold; a missing degradation is not a fallback.
    expect(verdict("font-thin", "cell", "cell-fallback", "font-thin font-bold").observed).toBe(
      false,
    );
    expect(verdict("text-3xl", "rich", "paintir", "text-3xl").observed).toBe(true);
    expect(verdict("text-3xl", "rich", "paintir", "text-4xl").observed).toBe(false);

    const gradient = richWitnessUtilities(probeFor("bg-gradient-to-tr"));
    expect(verdict("bg-gradient-to-tr", "rich", "paintir", gradient).observed).toBe(true);
    expect(
      verdict("bg-gradient-to-tr", "rich", "paintir", gradient.replace("-tr", "-bl")).observed,
    ).toBe(false);
    const stop = richWitnessUtilities(probeFor("from-red-100"));
    expect(verdict("from-red-100", "cell", "cell-fallback", stop).observed).toBe(true);
    expect(
      verdict("from-red-100", "cell", "cell-fallback", stop.replace("red-100", "blue-100"))
        .observed,
    ).toBe(false);

    expect(verdict("rounded-xl", "rich", "paintir", "rounded-xl").observed).toBe(true);
    expect(verdict("rounded-xl", "rich", "paintir", "rounded-2xl").observed).toBe(false);
    expect(verdict("rounded-t-xl", "rich", "paintir", "rounded-t-xl").observed).toBe(true);
    expect(verdict("rounded-t-xl", "rich", "paintir", "rounded-b-xl").observed).toBe(false);
    expect(verdict("rounded-t-xl", "cell", "cell-fallback", "rounded-t-xl").observed).toBe(true);
    expect(verdict("rounded-t-xl", "cell", "cell-fallback", "rounded-xl").observed).toBe(false);

    expect(verdict("shadow-md", "rich", "paintir", "shadow-md").observed).toBe(true);
    expect(verdict("shadow-md", "rich", "paintir", "shadow-lg").observed).toBe(false);
    expect(verdict("shadow-inner", "rich", "paintir", "shadow-md").observed).toBe(false);
    // Only the 2xs preset draws a hard cell shadow.
    const hardShadowProbe = { ...probeFor("shadow-md"), token: "shadow-2xs" };
    expect(
      oracleForSuccess(
        hardShadowProbe,
        "cell",
        "cell-fallback",
        compiled("cell", "shadow-2xs"),
        (p, q) => inputFor(p, q.token),
      ).observed,
    ).toBe(true);
    expect(verdict("shadow-md", "cell", "cell-fallback", "shadow-2xs").observed).toBe(false);
  });
});
