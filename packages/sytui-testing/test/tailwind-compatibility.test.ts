import { describe, expect, it } from "vitest";

import manifest from "../../../spec/tailwind-terminal-mapping.json" with { type: "json" };
import { compileStyle, type StyleCompileInput } from "@sytui/core";
import {
  createTailwindCompatibilityCorpus,
  materializeTailwindCompatibilityToken,
  runTailwindCompatibilityCorpus,
  type TailwindCompatibilityCorpus,
  type TailwindCompatibilitySemanticMode,
} from "../src/index.ts";
import {
  colorWitnessFor,
  TAILWIND_COLOR_WITNESSES,
} from "../src/tailwind-compatibility-color-fixture.ts";
import { oracleForSuccess } from "../src/tailwind-compatibility-oracles.ts";
import { isRecord } from "../src/tailwind-compatibility-validation.ts";

// Tailwind examples: https://tailwindcss.com/docs/transition-timing-function,
// https://tailwindcss.com/docs/transition-property, https://tailwindcss.com/docs/list-style-type,
// https://tailwindcss.com/docs/white-space, https://tailwindcss.com/docs/overflow.
const documentedEnumWildcardWitnesses = [
  {
    id: "entry:537:1:.list-disc / .list-*",
    token: "list-decimal",
    inventoryToken: "list-*",
    tokenIndex: 1,
    property: null,
    classification: "unsupported",
    route: { cell: "diagnostic", rich: "diagnostic" },
    materialization: { strategy: "canonical", invalidReason: null, unresolvedReason: null },
  },
  {
    id: "entry:1177:1:.whitespace-normal / .whitespace-*",
    token: "whitespace-pre",
    inventoryToken: "whitespace-*",
    tokenIndex: 1,
    property: "white-space",
    classification: "unsupported",
    route: { cell: "diagnostic", rich: "diagnostic" },
    materialization: { strategy: "canonical", invalidReason: null, unresolvedReason: null },
  },
  {
    id: "entry:1459:1:.overflow-hidden / .overflow-*",
    token: "overflow-visible",
    inventoryToken: "overflow-*",
    tokenIndex: 1,
    property: "overflow",
    classification: "exact-cell",
    route: { cell: "cell", rich: "cell" },
    materialization: { strategy: "canonical", invalidReason: null, unresolvedReason: null },
  },
] as const;
const documentedEnumWildcardIds = new Set<string>(
  documentedEnumWildcardWitnesses.map(({ id }) => id),
);
const legacyPlaceholderClasses = [
  "placeholder-transparent",
  "placeholder-current",
  "placeholder-black",
  "placeholder-white",
  "placeholder-gray-600",
  "placeholder-red-600",
  "placeholder-orange-600",
  "placeholder-yellow-600",
  "placeholder-green-600",
  "placeholder-teal-600",
  "placeholder-blue-600",
  "placeholder-indigo-600",
  "placeholder-purple-600",
  "placeholder-pink-600",
  "placeholder-gray-100",
  "placeholder-gray-200",
  "placeholder-gray-300",
  "placeholder-gray-400",
  "placeholder-gray-500",
  "placeholder-gray-700",
  "placeholder-gray-800",
  "placeholder-gray-900",
] as const;
const legacyPlaceholderSelectors = new Set(
  legacyPlaceholderClasses.map((className) => `.${className}::placeholder`),
);

function entryAt(candidate: typeof manifest, index: number) {
  const entry = candidate.entries[index];
  if (entry === undefined) throw new Error(`missing Tailwind compatibility fixture entry ${index}`);
  return entry;
}

function tokenMappingAt(candidate: typeof manifest, index: number) {
  const mapping = entryAt(candidate, index).tokenMappings?.[0];
  if (mapping === undefined)
    throw new Error(`missing Tailwind compatibility token mapping ${index}`);
  return mapping;
}

function setNamespaceRecord(
  candidate: typeof manifest,
  index: number,
  changes: Partial<(typeof manifest.utilityNamespaces)[number]>,
): void {
  const record = candidate.utilityNamespaces[index];
  if (record === undefined) throw new Error(`missing namespace fixture record ${index}`);
  expect(Reflect.set(candidate.utilityNamespaces, index, { ...record, ...changes })).toBe(true);
}

function namespaceAt(candidate: typeof manifest, index: number) {
  const record = candidate.utilityNamespaces[index];
  if (record === undefined) throw new Error(`missing namespace fixture record ${index}`);
  return record;
}

function nullableProperty(property: string | null | undefined): string | null {
  return property ?? null;
}

function requireNamespace(corpus: TailwindCompatibilityCorpus, namespace: string) {
  const probe = corpus.namespaces.find((candidate) => candidate.namespace === namespace);
  if (probe === undefined) throw new Error(`missing namespace compatibility probe: ${namespace}`);
  return probe;
}

function requireNamespaceToken(
  corpus: TailwindCompatibilityCorpus,
  token: string,
  classification: string,
) {
  const probe = corpus.namespaces.find(
    (candidate) => candidate.token === token && candidate.classification === classification,
  );
  if (probe === undefined) {
    throw new Error(`missing ${classification} namespace compatibility probe: ${token}`);
  }
  return probe;
}

function freezeRecursively(value: unknown): void {
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    items.forEach(freezeRecursively);
    Object.freeze(value);
    return;
  }
  if (!isRecord(value)) return;
  Object.values(value).forEach(freezeRecursively);
  Object.freeze(value);
}

function rejectsMalformedTokenMapping(mutate: (candidate: typeof manifest) => void) {
  const candidate = structuredClone(manifest);
  mutate(candidate);
  expect(() => createTailwindCompatibilityCorpus(candidate)).toThrow(
    "Tailwind compatibility manifest is malformed",
  );
}

function requireProbe(
  corpus: TailwindCompatibilityCorpus,
  idPrefix: string,
): ReturnType<typeof findProbe> {
  const probe = corpus.entries.find(({ id }) => id.startsWith(idPrefix));
  if (probe === undefined) throw new Error(`missing placeholder materialization probe ${idPrefix}`);
  return probe;
}

describe("Tailwind compatibility corpus", () => {
  it("materializes every canonical mapping deterministically", () => {
    const corpus = createCorpus();
    const counts = expectedMappingCounts();

    expect(corpus.counts).toEqual(counts);
    expect(corpus.entries).toHaveLength(counts.entryTokens);
    expect(corpus.namespaces).toHaveLength(counts.namespaces);
    expect(corpus.variants).toHaveLength(counts.variants);
    expect(requiredVariant(corpus, "not")).toMatchObject({
      token: "not-focus:bg-red-500",
      inventoryToken: "not:",
    });
    expect(corpus.aliasProbes).toHaveLength(counts.legacyAliases);
    expect(corpus.propertyMappings).toHaveLength(counts.propertyMappings);
    expect(corpus.legacyAliases).toHaveLength(counts.legacyAliases);
    expect(corpus.mappingRevision).toBe(manifest.revision);
    const reviewedProjectionProbeIds = new Set([
      "entry:407:0:.items-stretch / .items-*",
      "entry:407:1:.items-stretch / .items-*",
      "entry:409:0:.justify-start / .justify-*",
      "entry:409:1:.justify-start / .justify-*",
      "entry:537:0:.list-disc / .list-*",
      "entry:537:1:.list-disc / .list-*",
      "entry:1177:0:.whitespace-normal / .whitespace-*",
      "entry:1177:1:.whitespace-normal / .whitespace-*",
    ]);
    expect(
      corpus.entries
        .filter((probe) => reviewedProjectionProbeIds.has(probe.id))
        .map((probe) => ({
          id: probe.id,
          token: probe.inventoryToken,
          tokenIndex: probe.tokenIndex,
          property: probe.property,
          classification: probe.classification,
          route: probe.route.cell,
        })),
    ).toEqual([
      {
        id: "entry:407:0:.items-stretch / .items-*",
        token: "items-stretch",
        tokenIndex: 0,
        property: "align-items",
        classification: "exact-cell",
        route: "cell",
      },
      {
        id: "entry:407:1:.items-stretch / .items-*",
        token: "items-*",
        tokenIndex: 1,
        property: "flex-direction",
        classification: "unsupported",
        route: "diagnostic",
      },
      {
        id: "entry:409:0:.justify-start / .justify-*",
        token: "justify-start",
        tokenIndex: 0,
        property: "justify-content",
        classification: "exact-cell",
        route: "cell",
      },
      {
        id: "entry:409:1:.justify-start / .justify-*",
        token: "justify-*",
        tokenIndex: 1,
        property: "flex-direction",
        classification: "unsupported",
        route: "diagnostic",
      },
      {
        id: "entry:537:0:.list-disc / .list-*",
        token: "list-disc",
        tokenIndex: 0,
        property: "list-style-type",
        classification: "unsupported",
        route: "diagnostic",
      },
      {
        id: "entry:537:1:.list-disc / .list-*",
        token: "list-*",
        tokenIndex: 1,
        property: null,
        classification: "unsupported",
        route: "diagnostic",
      },
      {
        id: "entry:1177:0:.whitespace-normal / .whitespace-*",
        token: "whitespace-normal",
        tokenIndex: 0,
        property: "white-space",
        classification: "unsupported",
        route: "diagnostic",
      },
      {
        id: "entry:1177:1:.whitespace-normal / .whitespace-*",
        token: "whitespace-*",
        tokenIndex: 1,
        property: "white-space",
        classification: "unsupported",
        route: "diagnostic",
      },
    ]);
    const whitespaceProbes = corpus.entries.filter((probe) => probe.id.startsWith("entry:1177:"));
    expect(whitespaceProbes).toHaveLength(2);
    for (const probe of whitespaceProbes) {
      expect(probe).toMatchObject({
        property: "white-space",
        classification: "unsupported",
        route: {
          cell: "diagnostic",
          rich: "diagnostic",
          reason: "No current StyleIR or PaintIR route exists; preserve a user-visible diagnostic.",
        },
        diagnostic: {
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
          reason: "The namespace has no safe terminal or PaintIR representation.",
          remedy:
            "Replace the property with a supported terminal utility or handle the diagnostic explicitly.",
        },
      });
    }
    expect(corpus.entries.filter((probe) => probe.tokenIndex > 0)).toHaveLength(
      counts.entryTokens - counts.entries,
    );
    expect(corpus.entries.map((probe) => probe.inventoryToken)).toEqual(expectedInventoryTokens());
    const motionWildcardIds = new Set([
      "entry:0:1:.ease-linear / .ease-*",
      "entry:17:1:.transition / .transition-*",
    ]);
    expect(
      corpus.entries
        .filter((probe) => motionWildcardIds.has(probe.id))
        .map(({ id, token, inventoryToken, classification, route, materialization }) => ({
          id,
          token,
          inventoryToken,
          classification,
          route: { cell: route.cell, rich: route.rich },
          materialization,
        })),
    ).toEqual([
      {
        id: "entry:0:1:.ease-linear / .ease-*",
        token: "ease-in",
        inventoryToken: "ease-*",
        classification: "conditional-native",
        route: { cell: "diagnostic", rich: "diagnostic" },
        materialization: {
          strategy: "canonical",
          invalidReason: null,
          unresolvedReason: null,
        },
      },
      {
        id: "entry:17:1:.transition / .transition-*",
        token: "transition-colors",
        inventoryToken: "transition-*",
        classification: "conditional-native",
        route: { cell: "diagnostic", rich: "diagnostic" },
        materialization: {
          strategy: "canonical",
          invalidReason: null,
          unresolvedReason: null,
        },
      },
    ]);
    expect(
      corpus.entries
        .filter((probe) => documentedEnumWildcardIds.has(probe.id))
        .map(
          ({
            id,
            token,
            inventoryToken,
            tokenIndex,
            property,
            classification,
            route,
            materialization,
          }) => ({
            id,
            token,
            inventoryToken,
            tokenIndex,
            property,
            classification,
            route: { cell: route.cell, rich: route.rich },
            materialization,
          }),
        ),
    ).toEqual(documentedEnumWildcardWitnesses);
    expect(materializeTailwindCompatibilityToken(".ease-*")).toBe("ease-1");
    expect(materializeTailwindCompatibilityToken(".transition-*")).toBe("transition-1");
    expect(
      corpus.namespaces
        .filter((probe) => probe.materialization.strategy === "namespace-unresolved")
        .every((probe) => probe.token.endsWith("-1")),
    ).toBe(true);

    const executable = [
      ...corpus.entries,
      ...corpus.namespaces,
      ...corpus.variants,
      ...corpus.aliasProbes,
    ];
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

  it("projects only unique exact entry mappings into canonical namespace expectations", () => {
    const corpus = createCorpus();

    expect(corpus.counts).toEqual(expectedMappingCounts());
    expect(
      corpus.namespaces
        .toSpliced(350, 1)
        .toSpliced(351, 1)
        .map(({ property, classification, route, diagnostic }) => ({
          property,
          classification,
          route,
          diagnostic,
        })),
    ).toEqual(
      manifest.utilityNamespaces
        .toSpliced(350, 1)
        .toSpliced(351, 1)
        .map(({ property, classification, route, diagnostic }) => ({
          property: nullableProperty(property),
          classification,
          route,
          diagnostic,
        })),
    );
    expect(requireNamespace(corpus, "min-h")).toMatchObject({
      id: "namespace:350:0:min-h",
      token: "min-h-0",
      property: "min-height",
      classification: "exact-cell",
      route: { cell: "cell", rich: "cell" },
      diagnostic: { code: "SYTUI_STYLE_MAPPING_EXACT_CELL" },
    });
    expect(requireNamespace(corpus, "min-w")).toMatchObject({
      id: "namespace:352:0:min-w",
      token: "min-w-0",
      property: "min-width",
      classification: "exact-cell",
      route: { cell: "cell", rich: "cell" },
      diagnostic: { code: "SYTUI_STYLE_MAPPING_EXACT_CELL" },
    });
    expect(findProbe(corpus, "min-w-full")).toMatchObject({
      classification: "unsupported",
      route: { cell: "diagnostic", rich: "diagnostic" },
      diagnostic: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });

  it("keeps fallback for missing, wrong-property, duplicate, and wildcard-only candidates", () => {
    const candidate = structuredClone(manifest);
    const exact = entryAt(candidate, 533);
    const unsupported = entryAt(candidate, 1556);
    const exactFallback = {
      classification: exact.classification,
      route: exact.route,
      diagnostic: exact.diagnostic,
    };
    const unsupportedFallback = {
      classification: unsupported.classification,
      route: unsupported.route,
      diagnostic: unsupported.diagnostic,
    };

    setNamespaceRecord(candidate, 8, { ...exactFallback, property: "vertical-align" });
    setNamespaceRecord(candidate, 9, {
      namespace: "items-stretch",
      property: "align-items",
      ...unsupportedFallback,
    });
    setNamespaceRecord(candidate, 10, {
      namespace: "justify-start",
      property: "justify-content",
      ...unsupportedFallback,
    });
    setNamespaceRecord(candidate, 148, { property: null, ...exactFallback });
    setNamespaceRecord(candidate, 193, { property: "gap", ...unsupportedFallback });
    setNamespaceRecord(candidate, 198, { property: "grid-template-columns", ...exactFallback });
    setNamespaceRecord(candidate, 514, { property: "margin-inline", ...exactFallback });
    setNamespaceRecord(candidate, 516, { property: "margin-block", ...exactFallback });
    setNamespaceRecord(candidate, 517, { property: null, ...exactFallback });
    setNamespaceRecord(candidate, 596, { property: "zoom", ...exactFallback });
    const zoom = namespaceAt(candidate, 596);
    expect(
      Reflect.set(candidate.utilityNamespaces, 597, {
        ...zoom,
        namespace: "whitespace-pre",
        kind: "static",
        property: "white-space",
        ...exactFallback,
      }),
    ).toBe(true);

    const corpus = createTailwindCompatibilityCorpus(candidate);

    expect(requireNamespace(corpus, "align")).toMatchObject({
      token: "align-baseline",
      property: "vertical-align",
      classification: "exact-cell",
      route: { cell: "cell", rich: "cell" },
    });
    expect(requireNamespace(corpus, "zoom")).toMatchObject({
      token: "zoom-1",
      property: "zoom",
      classification: "exact-cell",
      route: { cell: "cell", rich: "cell" },
    });
    expect(requireNamespace(corpus, "gap")).toMatchObject({
      token: "gap-0",
      property: "gap",
      classification: "unsupported",
      route: { cell: "diagnostic", rich: "diagnostic" },
    });
    const gapEntries = corpus.entries.filter(({ inventoryToken }) => inventoryToken === "gap-0");
    expect(gapEntries).toHaveLength(2);
    expect(gapEntries[0]).toMatchObject({ classification: "exact-cell", property: "gap" });
    expect(gapEntries[1]).toMatchObject({ classification: "exact-cell", property: "gap" });
    expect(gapEntries[0]).toMatchObject({
      route: gapEntries[1]?.route,
      diagnostic: gapEntries[1]?.diagnostic,
    });
    expect(requireNamespace(corpus, "divide-x-reverse")).toMatchObject({
      property: null,
      classification: "exact-cell",
      route: { cell: "cell", rich: "cell" },
    });
    for (const [namespace, token, property] of [
      ["items-stretch", "items-stretch", "align-items"],
      ["justify-start", "justify-start", "justify-content"],
    ] as const) {
      expect(requireNamespace(corpus, namespace)).toMatchObject({
        token,
        property,
        classification: "exact-cell",
        route: { cell: "cell", rich: "cell" },
      });
    }
    for (const [namespace, token, property] of [
      ["grid-cols", "grid-cols-1", "grid-template-columns"],
      ["space-x", "space-x-1", "margin-inline"],
      ["space-y", "space-y-1", "margin-block"],
    ] as const) {
      expect(requireNamespace(corpus, namespace)).toMatchObject({
        token,
        property,
        classification: "unsupported",
        route: { cell: "diagnostic", rich: "diagnostic" },
      });
    }
    expect(
      corpus.namespaces
        .filter(({ namespace }) => namespace === "whitespace-pre")
        .map(({ id, classification }) => ({ id, classification })),
    ).toEqual([
      { id: "namespace:584:0:whitespace-pre", classification: "unsupported" },
      { id: "namespace:597:0:whitespace-pre", classification: "exact-cell" },
    ]);
    expect(requireNamespaceToken(corpus, "whitespace-pre", "exact-cell")).toMatchObject({
      token: "whitespace-pre",
      property: "white-space",
      classification: "exact-cell",
      route: { cell: "cell", rich: "cell" },
    });
    expect(requireNamespace(corpus, "space-y-reverse")).toMatchObject({
      classification: "unsupported",
      route: { cell: "diagnostic", rich: "diagnostic" },
    });
    expect(
      corpus.entries.find(({ id }) => id === "entry:1107:1:.space-x-reverse / .space-y-reverse"),
    ).toMatchObject({ tokenIndex: 1, inventoryToken: "space-y-reverse" });
  });

  it("refuses min-w-full candidates and isolates frozen or later-mutated input", () => {
    const forcedFull = structuredClone(manifest);
    const minWZero = entryAt(forcedFull, 1555);
    expect(Reflect.set(forcedFull.entries, 1555, { ...minWZero, tokens: [".min-w-z"] })).toBe(true);
    const exact = entryAt(forcedFull, 533);
    setNamespaceRecord(forcedFull, 352, {
      classification: exact.classification,
      route: exact.route,
      diagnostic: exact.diagnostic,
    });
    const forcedFullCorpus = createTailwindCompatibilityCorpus(forcedFull);
    expect(requireNamespace(forcedFullCorpus, "min-w")).toMatchObject({
      token: "min-w-full",
      property: "min-width",
      classification: "unsupported",
      route: { cell: "diagnostic", rich: "diagnostic" },
      diagnostic: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });

    const frozen = structuredClone(manifest);
    const before = JSON.stringify(frozen);
    freezeRecursively(frozen);
    expect(createTailwindCompatibilityCorpus(frozen).counts).toEqual(expectedMappingCounts());
    expect(JSON.stringify(frozen)).toBe(before);

    const changing = structuredClone(manifest);
    const first = createTailwindCompatibilityCorpus(changing);
    const firstMinH = requireNamespace(first, "min-h");
    const unsupported = entryAt(changing, 1556);
    const minHZero = entryAt(changing, 533);
    expect(
      Reflect.set(changing.entries, 533, {
        ...minHZero,
        classification: unsupported.classification,
        route: unsupported.route,
        diagnostic: unsupported.diagnostic,
      }),
    ).toBe(true);
    expect(firstMinH).toMatchObject({ classification: "exact-cell", route: { cell: "cell" } });
    const second = createTailwindCompatibilityCorpus(changing);
    expect(requireNamespace(second, "min-h")).toMatchObject({
      classification: "unsupported",
      route: { cell: "diagnostic", rich: "diagnostic" },
    });
    expect(JSON.stringify(createTailwindCompatibilityCorpus(changing))).toBe(
      JSON.stringify(second),
    );
  });

  it("observes only allowlisted legacy placeholder selectors as bare classes", () => {
    const corpus = createCorpus();
    const probes = corpus.entries.filter((probe) => legacyPlaceholderSelectors.has(probe.label));
    expect(corpus.counts).toEqual(expectedMappingCounts());
    expect(
      probes.map(
        ({
          id,
          label,
          token,
          inventoryToken,
          tokenIndex,
          classification,
          route,
          materialization,
        }) => ({
          id,
          label,
          token,
          inventoryToken,
          tokenIndex,
          classification,
          route: { cell: route.cell, rich: route.rich },
          materialization,
        }),
      ),
    ).toEqual(
      legacyPlaceholderClasses.map((className, index) => ({
        id: `entry:${1431 + index}:0:.${className}::placeholder`,
        label: `.${className}::placeholder`,
        token: className,
        inventoryToken: `${className}::placeholder`,
        tokenIndex: 0,
        classification: "unsupported",
        route: { cell: "diagnostic", rich: "diagnostic" },
        materialization: {
          strategy: "canonical",
          invalidReason: null,
          unresolvedReason: null,
        },
      })),
    );
    expect(probes).toHaveLength(22);

    const ids = new Set(probes.map(({ id }) => id));
    const report = runTailwindCompatibilityCorpus(corpus);
    const observations = report.observations.filter(({ id }) => ids.has(id));
    expect(
      observations.map(({ id, profile, token, expected, observed, code, passed, failureKind }) => ({
        id,
        profile,
        token,
        expected,
        observed,
        code,
        passed,
        failureKind,
      })),
    ).toEqual(
      probes.flatMap(({ id, token }) =>
        (["cell", "rich"] as const).map((profile) => ({
          id,
          profile,
          token,
          expected: "diagnostic",
          observed: "diagnostic",
          code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
          passed: true,
          failureKind: null,
        })),
      ),
    );
    expect(observations).toHaveLength(44);
    expect(report.invalidMaterializations.filter(({ id }) => ids.has(id))).toEqual([]);
    const otherPseudoSelectors = corpus.entries
      .filter((probe) => probe.inventoryToken.includes("::"))
      .filter((probe) => !legacyPlaceholderSelectors.has(`.${probe.inventoryToken}`));
    expect(
      otherPseudoSelectors.map(({ token, materialization }) => ({
        token,
        invalidReason: materialization.invalidReason,
      })),
    ).toEqual(
      otherPseudoSelectors.map(({ inventoryToken }) => ({
        token: inventoryToken,
        invalidReason: "inventory entry is a CSS pseudo-selector, not a complete utility",
      })),
    );
  });

  it("rejects arbitrary, mutated, nonzero-index, and suffixed placeholder selectors", () => {
    const selector = ".placeholder-transparent::placeholder";
    const pseudoSelectorReason = "inventory entry is a CSS pseudo-selector, not a complete utility";
    const corpusWithEntry = (changes: Readonly<Record<string, unknown>>) => {
      const candidate = structuredClone(manifest);
      const record = entryAt(candidate, 1431);
      expect(Reflect.set(candidate.entries, 1431, { ...record, ...changes })).toBe(true);
      return createTailwindCompatibilityCorpus(candidate);
    };
    const arbitrarySelector = ".placeholder-unlisted::placeholder";
    expect(
      requireProbe(
        corpusWithEntry({ label: arbitrarySelector, tokens: [arbitrarySelector] }),
        "entry:1431:0:",
      ),
    ).toMatchObject({
      token: "placeholder-unlisted::placeholder",
      materialization: { invalidReason: pseudoSelectorReason },
    });

    expect(
      requireProbe(
        corpusWithEntry({ label: ".placeholder-renamed::placeholder" }),
        "entry:1431:0:",
      ),
    ).toMatchObject({
      token: "placeholder-transparent::placeholder",
      materialization: { invalidReason: pseudoSelectorReason },
    });
    expect(requireProbe(corpusWithEntry({ kind: "pattern" }), "entry:1431:0:")).toMatchObject({
      token: "placeholder-transparent::placeholder",
      materialization: { invalidReason: pseudoSelectorReason },
    });

    expect(
      requireProbe(
        corpusWithEntry({ tokens: [".other-selector::placeholder", selector] }),
        "entry:1431:1:",
      ),
    ).toMatchObject({
      tokenIndex: 1,
      token: "placeholder-transparent::placeholder",
      materialization: { invalidReason: pseudoSelectorReason },
    });

    const suffixedSelector = `${selector}:hover`;
    expect(
      requireProbe(
        corpusWithEntry({ label: suffixedSelector, tokens: [suffixedSelector] }),
        "entry:1431:0:",
      ),
    ).toMatchObject({
      token: "placeholder-transparent::placeholder:hover",
      materialization: { invalidReason: pseudoSelectorReason },
    });
  });

  it("probes container as a utility without weakening variant checks", () => {
    const corpus = createCorpus();
    const containerId = "entry:1051:0:.container";
    const container = corpus.entries.find((probe) => probe.id === containerId);
    expect(container).toMatchObject({
      id: containerId,
      token: "container",
      classification: "unsupported",
      route: { cell: "diagnostic", rich: "diagnostic" },
      materialization: { strategy: "canonical", invalidReason: null, unresolvedReason: null },
    });
    expect(corpus.entries.find((probe) => probe.inventoryToken === "sm:")).toMatchObject({
      materialization: {
        invalidReason: "inventory entry names a variant prefix, not a complete utility",
      },
    });
    expect(corpus.entries.find((probe) => probe.inventoryToken === "items-*")).toMatchObject({
      materialization: { strategy: "pattern-replacement", invalidReason: null },
    });

    const report = runTailwindCompatibilityCorpus(corpus);
    const observations = report.observations.filter(
      (observation) => observation.id === containerId,
    );
    expect(observations).toHaveLength(2);
    expect(
      observations.map(
        ({ profile, observed, code, passed, failureKind, materializationReason }) => ({
          profile,
          observed,
          code,
          passed,
          failureKind,
          materializationReason,
        }),
      ),
    ).toEqual([
      {
        profile: "cell",
        observed: "diagnostic",
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        passed: true,
        failureKind: null,
        materializationReason: null,
      },
      {
        profile: "rich",
        observed: "diagnostic",
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        passed: true,
        failureKind: null,
        materializationReason: null,
      },
    ]);
    expect(
      report.invalidMaterializations.filter((observation) => observation.id === containerId),
    ).toEqual([]);
    expect(report.mismatches.filter((observation) => observation.id === containerId)).toEqual([]);
  });

  it("rejects missing, extra, wildcard, duplicate, out-of-range, and malformed token mappings", () => {
    rejectsMalformedTokenMapping((candidate) => {
      const entry = entryAt(candidate, 407);
      expect(Object.hasOwn(entry, "tokenMappings")).toBe(true);
      expect(Reflect.deleteProperty(entry, "tokenMappings")).toBe(true);
      expect(Object.hasOwn(entry, "tokenMappings")).toBe(false);
    });
    rejectsMalformedTokenMapping((candidate) => {
      const entry = entryAt(candidate, 0);
      expect(Reflect.set(entry, "tokenMappings", entryAt(candidate, 407).tokenMappings)).toBe(true);
      expect(Object.hasOwn(entry, "tokenMappings")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 407), "property", "align-items")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(tokenMappingAt(candidate, 407), "tokenIndex", 1)).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      const mappings = entryAt(candidate, 407).tokenMappings;
      expect(mappings?.push({ ...tokenMappingAt(candidate, 407) })).toBe(2);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(tokenMappingAt(candidate, 407), "tokenIndex", 2)).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(tokenMappingAt(candidate, 407), "extra", true)).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(tokenMappingAt(candidate, 407), "property", "flex-direction")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(tokenMappingAt(candidate, 407).route, "rich", "diagnostic")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(
        Reflect.set(
          tokenMappingAt(candidate, 407).diagnostic,
          "code",
          "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        ),
      ).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.deleteProperty(entryAt(candidate, 537), "propertyResolution")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 537), "propertyResolution", "scalar")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 537), "property", "list-style-type")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(tokenMappingAt(candidate, 537), "property", "list-style-position")).toBe(
        true,
      );
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(tokenMappingAt(candidate, 537), "classification", "exact-cell")).toBe(
        true,
      );
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 1177), "propertyResolution", "heterogeneous")).toBe(
        true,
      );
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 1177), "property", "text-align")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(
        Reflect.set(entryAt(candidate, 1177), "label", ".whitespace-nowrap / .whitespace-*"),
      ).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 1177).tokens, 1, ".whitespace-nowrap")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 1177), "classification", "exact-cell")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 1177).route, "cell", "cell")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 1177).route, "reason", "inferred route")).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(
        Reflect.set(entryAt(candidate, 1177).diagnostic, "code", "SYTUI_STYLE_MAPPING_EXACT_CELL"),
      ).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(entryAt(candidate, 1177), "tokenMappings", [])).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(
        Reflect.set(candidate.utilityNamespaces[0], "propertyResolution", "heterogeneous"),
      ).toBe(true);
    });
    rejectsMalformedTokenMapping((candidate) => {
      expect(Reflect.set(candidate, "propertyResolution", "heterogeneous")).toBe(true);
    });
  });

  it("rejects malformed mapped-record types and empty family discriminators", () => {
    expect(() => createCorpusFrom("entries", { label: 42 })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("utilityNamespaces", { namespace: 42 })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("variants", { name: 42 })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("variants", { token: 42 })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("entries", { kind: 42 })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("utilityNamespaces", { source: 42 })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );

    expect(() => createCorpusFrom("entries", { label: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("entries", { kind: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("entries", { tokens: [""] })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("utilityNamespaces", { namespace: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("utilityNamespaces", { kind: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("utilityNamespaces", { source: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("variants", { name: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("variants", { token: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("variants", { kind: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("styleProperties", { namespace: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("styleProperties", { property: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("styleProperties", { source: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
    expect(() => createCorpusFrom("legacyAliases", { label: "" })).toThrow(
      "Tailwind compatibility manifest is malformed",
    );
  });

  it("runs every concrete probe through cell and rich compile profiles", () => {
    const report = runTailwindCompatibilityCorpus(createCorpus());
    expect(
      report.observations.filter((observation) => observation.id === "variant:100:0:not"),
    ).toEqual([
      expect.objectContaining({
        profile: "cell",
        token: "not-focus:bg-red-500",
        expected: "diagnostic",
        observed: "diagnostic",
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        passed: true,
        failureKind: null,
      }),
      expect.objectContaining({
        profile: "rich",
        token: "not-focus:bg-red-500",
        expected: "diagnostic",
        observed: "diagnostic",
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        passed: true,
        failureKind: null,
      }),
    ]);
    const projectedTokenIds = new Set([
      "entry:407:0:.items-stretch / .items-*",
      "entry:409:0:.justify-start / .justify-*",
    ]);
    const wildcardTokenIds = new Set([
      "entry:407:1:.items-stretch / .items-*",
      "entry:409:1:.justify-start / .justify-*",
    ]);
    const motionWildcardIds = new Set([
      "entry:0:1:.ease-linear / .ease-*",
      "entry:17:1:.transition / .transition-*",
    ]);
    const projectedObservations = report.observations.filter((observation) =>
      projectedTokenIds.has(observation.id),
    );
    const wildcardObservations = report.observations.filter((observation) =>
      wildcardTokenIds.has(observation.id),
    );
    expect(
      projectedObservations.map(({ profile, expected, observed, passed }) => ({
        profile,
        expected,
        observed,
        passed,
      })),
    ).toEqual([
      { profile: "cell", expected: "cell", observed: "success", passed: true },
      { profile: "rich", expected: "cell", observed: "success", passed: true },
      { profile: "cell", expected: "cell", observed: "success", passed: true },
      { profile: "rich", expected: "cell", observed: "success", passed: true },
    ]);
    const motionWildcardObservations = report.observations.filter((observation) =>
      motionWildcardIds.has(observation.id),
    );
    expect(
      motionWildcardObservations.map(
        ({ id, profile, token, expected, observed, passed, code, failureKind }) => ({
          id,
          profile,
          token,
          expected,
          observed,
          passed,
          code,
          failureKind,
        }),
      ),
    ).toEqual([
      {
        id: "entry:0:1:.ease-linear / .ease-*",
        profile: "cell",
        token: "ease-in",
        expected: "diagnostic",
        observed: "diagnostic",
        passed: true,
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        failureKind: null,
      },
      {
        id: "entry:0:1:.ease-linear / .ease-*",
        profile: "rich",
        token: "ease-in",
        expected: "diagnostic",
        observed: "diagnostic",
        passed: true,
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        failureKind: null,
      },
      {
        id: "entry:17:1:.transition / .transition-*",
        profile: "cell",
        token: "transition-colors",
        expected: "diagnostic",
        observed: "diagnostic",
        passed: true,
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        failureKind: null,
      },
      {
        id: "entry:17:1:.transition / .transition-*",
        profile: "rich",
        token: "transition-colors",
        expected: "diagnostic",
        observed: "diagnostic",
        passed: true,
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        failureKind: null,
      },
    ]);
    expect(
      report.unresolvedMaterializations.some((observation) =>
        motionWildcardIds.has(observation.id),
      ),
    ).toBe(false);
    expect(
      report.unresolvedMaterializations.some((observation) =>
        documentedEnumWildcardIds.has(observation.id),
      ),
    ).toBe(false);
    expect(
      wildcardObservations.map(({ profile, expected, observed, passed, code, failureKind }) => ({
        profile,
        expected,
        observed,
        passed,
        code,
        failureKind,
      })),
    ).toEqual([
      {
        profile: "cell",
        expected: "diagnostic",
        observed: "unresolved-materialization",
        passed: false,
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        failureKind: "inventory-unresolved",
      },
      {
        profile: "rich",
        expected: "diagnostic",
        observed: "unresolved-materialization",
        passed: false,
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        failureKind: "inventory-unresolved",
      },
      {
        profile: "cell",
        expected: "diagnostic",
        observed: "unresolved-materialization",
        passed: false,
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        failureKind: "inventory-unresolved",
      },
      {
        profile: "rich",
        expected: "diagnostic",
        observed: "unresolved-materialization",
        passed: false,
        code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        failureKind: "inventory-unresolved",
      },
    ]);
    const executableCount =
      report.corpus.entries.length +
      report.corpus.namespaces.length +
      report.corpus.variants.length +
      report.corpus.aliasProbes.length;
    expect(report.observations).toHaveLength(executableCount * 2);
    expect(report.passed + report.failed).toBe(report.observations.length);
    expect(report.failed).toBe(report.productFailed + report.invalid + report.unresolved);
    expect(report.failures).toHaveLength(report.failed);
    expect(report.failures.every((observation) => observation.failureKind !== null)).toBe(true);
    expect(report.mismatches).toHaveLength(report.productFailed);
    expect(report.invalidMaterializations).toHaveLength(report.invalid);
    expect(report.unresolvedMaterializations).toHaveLength(report.unresolved);
    expect(report.unresolved).toBeGreaterThanOrEqual(56);
    expect(
      report.mismatches.every((observation) => observation.failureKind === "product-mismatch"),
    ).toBe(true);
    expect(
      report.invalidMaterializations.every(
        (observation) => observation.failureKind === "inventory-materialization",
      ),
    ).toBe(true);
    expect(
      report.unresolvedMaterializations.every(
        (observation) => observation.failureKind === "inventory-unresolved",
      ),
    ).toBe(true);
    expect(report.mismatchGroups.reduce((total, group) => total + group.count, 0)).toBe(
      report.productFailed,
    );
    expect(report.mismatchGroups.every((group) => group.followUp.length > 0)).toBe(true);
    expect(report.mismatchGroups.map((group) => group.key)).toEqual(
      report.mismatchGroups
        .map((group) => group.key)
        .toSorted((left, right) => left.localeCompare(right)),
    );
    expect(
      report.invalidMaterializationGroups.reduce((total, group) => total + group.count, 0),
    ).toBe(report.invalid);
    expect(report.invalidMaterializationGroups.map((group) => group.key)).toEqual(
      report.invalidMaterializationGroups
        .map((group) => group.key)
        .toSorted((left, right) => left.localeCompare(right)),
    );
    expect(
      report.unresolvedMaterializationGroups.reduce((total, group) => total + group.count, 0),
    ).toBe(report.unresolved);
    expect(report.unresolvedMaterializationGroups.map((group) => group.key)).toEqual(
      report.unresolvedMaterializationGroups
        .map((group) => group.key)
        .toSorted((left, right) => left.localeCompare(right)),
    );
    expect(
      report.mismatchGroups
        .filter((group) => group.property === "opacity")
        .map((group) => ({ kind: group.kind, followUp: group.followUp })),
    ).toEqual([
      {
        kind: "entry",
        followUp:
          "tailwind-compatibility/product-mismatch/entry/opacity/diagnostic/unexpected-success",
      },
      {
        kind: "namespace",
        followUp:
          "tailwind-compatibility/product-mismatch/namespace/opacity/diagnostic/unexpected-success",
      },
    ]);
    expect(isTopRootCauseOrder(report.topRootCauses)).toBe(true);
    expect(isTopRootCauseOrder(report.topInvalidMaterializationCauses)).toBe(true);
    expect(isTopRootCauseOrder(report.topUnresolvedMaterializationCauses)).toBe(true);
    const repeated = runTailwindCompatibilityCorpus(createCorpus());
    expect(JSON.stringify(repeated.mismatchGroups)).toBe(JSON.stringify(report.mismatchGroups));
    expect(JSON.stringify(repeated.invalidMaterializationGroups)).toBe(
      JSON.stringify(report.invalidMaterializationGroups),
    );
    expect(JSON.stringify(repeated.unresolvedMaterializationGroups)).toBe(
      JSON.stringify(report.unresolvedMaterializationGroups),
    );
    expect(JSON.stringify(repeated)).toBe(JSON.stringify(report));
    expect(report.mismatchGroups.every(hasBoundedUniqueFollowUp)).toBe(true);
    expect(report.invalidMaterializationGroups.every(hasBoundedUniqueFollowUp)).toBe(true);
    expect(report.unresolvedMaterializationGroups.every(hasBoundedUniqueFollowUp)).toBe(true);
    expect(
      new Set([
        ...report.mismatchGroups.map((group) => group.followUp),
        ...report.invalidMaterializationGroups.map((group) => group.followUp),
        ...report.unresolvedMaterializationGroups.map((group) => group.followUp),
      ]).size,
    ).toBe(
      report.mismatchGroups.length +
        report.invalidMaterializationGroups.length +
        report.unresolvedMaterializationGroups.length,
    );

    const probes = new Map(
      [
        ...report.corpus.entries,
        ...report.corpus.namespaces,
        ...report.corpus.variants,
        ...report.corpus.aliasProbes,
      ].map((probe) => [probe.id, probe]),
    );
    expect(report.observations.every((observation) => probes.has(observation.id))).toBe(true);
    const colorObservations = report.observations.filter(isColorObservation);
    expect(TAILWIND_COLOR_WITNESSES).toHaveLength(100);
    expect(colorObservations).toHaveLength(612);
    expect(colorObservations.every((observation) => observation.passed)).toBe(true);
    const transparentColorObservations = colorObservations.filter(
      (observation) => probes.get(observation.id)?.token === "bg-transparent",
    );
    expect(transparentColorObservations).toHaveLength(2);
    expect(
      transparentColorObservations.map((observation) => ({
        profile: observation.profile,
        expected: observation.expected,
        observed: observation.observed,
        passed: observation.passed,
        expectedValue: observation.oracle.expectedValue,
        observedValue: observation.oracle.observedValue,
      })),
    ).toEqual([
      {
        profile: "cell",
        expected: "cell",
        observed: "success",
        passed: true,
        expectedValue: "transparent",
        observedValue: "transparent",
      },
      {
        profile: "rich",
        expected: "cell",
        observed: "success",
        passed: true,
        expectedValue: "transparent",
        observedValue: "transparent",
      },
    ]);
    expect(
      colorObservations.filter((observation) => observation.expected === "diagnostic"),
    ).toHaveLength(10);
    const nonTransparentColorObservations = colorObservations.filter(
      (observation) => probes.get(observation.id)?.token !== "bg-transparent",
    );
    const exactColorObservations = nonTransparentColorObservations.filter(isExactColorObservation);
    expect(exactColorObservations).toHaveLength(600);
    expect(exactColorObservations.every((observation) => observation.passed)).toBe(true);
    expect(exactColorObservations.every(hasExactColorWitness)).toBe(true);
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
    const exactObservations = observationsFor(report, exactCell);
    expect(exactObservations).toEqual([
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
    expect(exactObservations.map((observation) => observation.oracle.kind)).toEqual([
      "cell-ir",
      "cell-ir",
    ]);
    expect(exactObservations.every((observation) => observation.oracle.observed)).toBe(true);

    const opacity = findProbe(report.corpus, "opacity-10");
    const opacityObservations = observationsFor(report, opacity);
    // The compiler retains alpha; ANSI rejection happens at frame publication.
    expect(
      opacityObservations.map((observation) => ({
        profile: observation.profile,
        expected: observation.expected,
        observed: observation.observed,
        failureKind: observation.failureKind,
        passed: observation.passed,
        oracleKind: observation.oracle.kind,
        oracleObserved: observation.oracle.observed,
        oracleWitness: observation.oracle.witness,
      })),
    ).toEqual([
      {
        profile: "cell",
        expected: "diagnostic",
        observed: "mismatch",
        failureKind: "product-mismatch",
        passed: false,
        oracleKind: "diagnostic",
        oracleObserved: false,
        oracleWitness: "unexpected-success",
      },
      {
        profile: "rich",
        expected: "paintir",
        observed: "success",
        failureKind: null,
        passed: true,
        oracleKind: "paintir",
        oracleObserved: true,
        oracleWitness: "paintir:opacity",
      },
    ]);
    expect(opacityObservations.map((observation) => observation.oracle.kind)).toEqual([
      "diagnostic",
      "paintir",
    ]);
    expect(opacityObservations.map((observation) => observation.oracle.observed)).toEqual([
      false,
      true,
    ]);
    expect(opacityObservations[1]?.oracle.expectedValue).toBe("0.1");
    expect(opacityObservations[1]?.oracle.observedValue).toBe("0.1");

    const layoutFallback = findProbe(report.corpus, "w-px");
    const layoutFallbackObservations = observationsFor(report, layoutFallback);
    expect(layoutFallbackObservations.every((observation) => observation.passed)).toBe(true);
    expect(layoutFallbackObservations[0]?.oracle.witness).toBe("layout-approximation:width");

    const roundedOne = findProbe(report.corpus, "rounded-1");
    expect(observationsFor(report, roundedOne)[0]).toEqual(
      expect.objectContaining({
        profile: "cell",
        expected: "cell-fallback",
        observed: "fallback",
        passed: true,
      }),
    );
    expect(observationsFor(report, roundedOne)[0]?.oracle.expectedValue).toBe("1");
    expect(observationsFor(report, roundedOne)[0]?.oracle.observedValue).toBe("1");

    const unsupported = findProbe(report.corpus, "ease-linear");
    const unsupportedObservations = observationsFor(report, unsupported);
    expect(unsupportedObservations).toEqual([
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
    expect(unsupportedObservations.map((observation) => observation.oracle.kind)).toEqual([
      "diagnostic",
      "diagnostic",
    ]);
    expect(unsupportedObservations.every((observation) => observation.oracle.observed)).toBe(true);
  });

  it("rejects wrong property, value, edge, rich field, and semantic condition witnesses", () => {
    const corpus = createCorpus();
    const width = findProbe(corpus, "w-4");
    const widthInput = inputFor("cell", width);
    const widthValue = compileValue(widthInput);
    const widthOracle = oracleForSuccess(width, "cell", "cell", widthValue, inputFor);
    expect(widthOracle.observed).toBe(true);
    expect(widthOracle.expectedValue).toBe(JSON.stringify({ kind: "cells", value: 4 }));
    expect(widthOracle.observedValue).toBe(widthOracle.expectedValue);

    const wrongProperty = { ...width, property: "padding-top" };
    expect(oracleForSuccess(wrongProperty, "cell", "cell", widthValue, inputFor).observed).toBe(
      false,
    );

    const wrongValue = { ...width, token: "w-5" };
    expect(oracleForSuccess(wrongValue, "cell", "cell", widthValue, inputFor).observed).toBe(false);

    const padding = findProbe(corpus, "px-1");
    const paddingValue = compileValue(inputFor("cell", padding));
    const paddingOracle = oracleForSuccess(padding, "cell", "cell", paddingValue, inputFor);
    expect(paddingOracle.observed).toBe(true);
    expect(paddingOracle.edge).toBe("inline");
    expect(paddingOracle.expectedValue).toBe(JSON.stringify([1, 1]));
    const wrongEdge = { ...padding, property: "padding-top" };
    expect(oracleForSuccess(wrongEdge, "cell", "cell", paddingValue, inputFor).observed).toBe(
      false,
    );

    const opacity = findProbe(corpus, "opacity-10");
    const richOpacity = compileValue(inputFor("rich", opacity));
    const wrongRichField = { ...opacity, property: "border-radius" };
    expect(
      oracleForSuccess(wrongRichField, "rich", "paintir", richOpacity, inputFor).observed,
    ).toBe(false);

    const hover = requiredVariant(corpus, "hover");
    const wrongCondition = { ...hover, namespace: "focus", property: "focus" };
    const wrongConditionValue = compileValue(semanticInputFor("rich", wrongCondition, true));
    expect(
      oracleForSuccess(wrongCondition, "rich", "semantic", wrongConditionValue, semanticInputFor)
        .observed,
    ).toBe(false);
  });

  it("verifies exact border widths and text alignment in both profiles", () => {
    const report = runTailwindCompatibilityCorpus(createCorpus());
    const expectedWitnesses = [
      ["entry", "border", "border-width", "1", false, "cell-ir:border-width"],
      ["entry", "border-0", "border-width", "0", false, "cell-ir:border-width"],
      ["entry", "border-2", "border-width", "2", false, "cell-ir:border-width"],
      ["entry", "border-4", "border-width", "4", false, "cell-ir:border-width"],
      ["entry", "border-8", "border-width", "8", false, "cell-ir:border-width"],
      ["entry", "text-left", "text-align", "start", true, "explicit-default:text-align"],
      ["entry", "text-center", "text-align", "center", false, "cell-ir:text-align"],
      ["entry", "text-right", "text-align", "end", false, "cell-ir:text-align"],
      ["namespace", "text-center", "text-align", "center", false, "cell-ir:text-align"],
      ["namespace", "text-end", "text-align", "end", false, "cell-ir:text-align"],
      ["namespace", "text-left", "text-align", "start", true, "explicit-default:text-align"],
      ["namespace", "text-right", "text-align", "end", false, "cell-ir:text-align"],
      ["namespace", "text-start", "text-align", "start", true, "explicit-default:text-align"],
    ] as const;
    const expected = expectedWitnesses.flatMap(([kind, token, property, value, noOp, witness]) =>
      (["cell", "rich"] as const).map((profile) => ({
        kind,
        token,
        property,
        profile,
        expectedValue: value,
        observedValue: value,
        noOp,
        witness,
        passed: true,
      })),
    );
    const observed = report.observations
      .filter(isExactNonColorCellObservation)
      .map((observation) => ({
        kind: observation.kind,
        token: observation.token,
        property: observation.property,
        profile: observation.profile,
        expectedValue: observation.oracle.expectedValue,
        observedValue: observation.oracle.observedValue,
        noOp: observation.oracle.noOp,
        witness: observation.oracle.witness,
        passed: observation.passed,
      }))
      .toSorted((left, right) =>
        `${left.kind}:${left.token}:${left.profile}`.localeCompare(
          `${right.kind}:${right.token}:${right.profile}`,
        ),
      );

    expect(observed).toHaveLength(26);
    expect(observed).toEqual(
      expected.toSorted((left, right) =>
        `${left.kind}:${left.token}:${left.profile}`.localeCompare(
          `${right.kind}:${right.token}:${right.profile}`,
        ),
      ),
    );
  });

  it("rejects wrong border values, side fields, explicitness, and text alignment", () => {
    const corpus = createCorpus();
    const border = findProbe(corpus, "border-2");
    const borderValue = compileValue(inputFor("rich", border));
    expect(oracleForSuccess(border, "rich", "cell", borderValue, inputFor).observed).toBe(true);
    expect(
      oracleForSuccess(
        border,
        "rich",
        "cell",
        {
          ...borderValue,
          richPaint: { ...borderValue.richPaint, borderWidth: 4 },
        },
        inputFor,
      ).observed,
    ).toBe(false);
    expect(
      oracleForSuccess(
        border,
        "rich",
        "cell",
        {
          ...borderValue,
          richPaint: { ...borderValue.richPaint, borderLeftWidth: 4 },
        },
        inputFor,
      ).observed,
    ).toBe(false);

    const borderZero = findProbe(corpus, "border-0");
    const borderZeroValue = compileValue(inputFor("rich", borderZero));
    expect(oracleForSuccess(borderZero, "rich", "cell", borderZeroValue, inputFor)).toMatchObject({
      observed: true,
      noOp: false,
      expectedValue: "0",
      observedValue: "0",
    });
    expect(
      oracleForSuccess(
        borderZero,
        "rich",
        "cell",
        {
          ...borderZeroValue,
          richPaint: { ...borderZeroValue.richPaint, borderWidthsExplicit: false },
        },
        inputFor,
      ).observed,
    ).toBe(false);

    const textStart = findProbe(corpus, "text-start");
    const textStartValue = compileValue(inputFor("rich", textStart));
    expect(oracleForSuccess(textStart, "rich", "cell", textStartValue, inputFor)).toMatchObject({
      observed: true,
      noOp: true,
      expectedValue: "start",
      observedValue: "start",
      witness: "explicit-default:text-align",
    });
    expect(
      oracleForSuccess(
        textStart,
        "rich",
        "cell",
        {
          ...textStartValue,
          ir: {
            ...textStartValue.ir,
            layout: { ...textStartValue.ir.layout, textAlign: "end" },
          },
        },
        inputFor,
      ).observed,
    ).toBe(false);
    expect(
      oracleForSuccess(textStart, "rich", "cell", { ...textStartValue, utilities: [] }, inputFor)
        .observed,
    ).toBe(false);
  });

  it("verifies the remaining mapped edge and layout fields in both profiles", () => {
    const report = runTailwindCompatibilityCorpus(createCorpus());
    const expectedWitnesses = [
      ["entry", "border-b", "border-bottom-width", "1", false, "cell-ir:border-bottom-width"],
      ["entry", "border-b-0", "border-bottom-width", "0", false, "cell-ir:border-bottom-width"],
      ["entry", "border-l", "border-left-width", "1", false, "cell-ir:border-left-width"],
      ["entry", "border-l-0", "border-left-width", "0", false, "cell-ir:border-left-width"],
      ["entry", "border-r", "border-right-width", "1", false, "cell-ir:border-right-width"],
      ["entry", "border-r-0", "border-right-width", "0", false, "cell-ir:border-right-width"],
      ["entry", "border-t", "border-top-width", "1", false, "cell-ir:border-top-width"],
      ["entry", "border-t-0", "border-top-width", "0", false, "cell-ir:border-top-width"],
      ["entry", "flex-row", "flex-direction", "row", false, "cell-ir:flex-direction"],
      ["entry", "flex-col", "flex-direction", "column", true, "explicit-default:flex-direction"],
      ["namespace", "flex-row", "flex-direction", "row", false, "cell-ir:flex-direction"],
      [
        "namespace",
        "flex-col",
        "flex-direction",
        "column",
        true,
        "explicit-default:flex-direction",
      ],
      ["entry", "font-bold", "font-weight", '["bold"]', false, "cell-ir:font-weight"],
      ["namespace", "items-start", "align-items", "start", false, "cell-ir:align-items"],
      ["namespace", "items-center", "align-items", "center", false, "cell-ir:align-items"],
      ["namespace", "items-end", "align-items", "end", false, "cell-ir:align-items"],
      [
        "namespace",
        "items-stretch",
        "align-items",
        "stretch",
        true,
        "explicit-default:align-items",
      ],
      [
        "namespace",
        "justify-start",
        "justify-content",
        "start",
        true,
        "explicit-default:justify-content",
      ],
      ["entry", "items-stretch", "align-items", "stretch", true, "explicit-default:align-items"],
      [
        "entry",
        "justify-start",
        "justify-content",
        "start",
        true,
        "explicit-default:justify-content",
      ],
      [
        "namespace",
        "justify-center",
        "justify-content",
        "center",
        false,
        "cell-ir:justify-content",
      ],
      ["namespace", "justify-end", "justify-content", "end", false, "cell-ir:justify-content"],
      [
        "namespace",
        "justify-between",
        "justify-content",
        "space-between",
        false,
        "cell-ir:justify-content",
      ],
      [
        "namespace",
        "justify-around",
        "justify-content",
        "space-around",
        false,
        "cell-ir:justify-content",
      ],
      [
        "namespace",
        "justify-evenly",
        "justify-content",
        "space-evenly",
        false,
        "cell-ir:justify-content",
      ],
    ] as const;
    const expected = expectedWitnesses.flatMap(([kind, token, property, value, noOp, witness]) =>
      (["cell", "rich"] as const).map((profile) => ({
        kind,
        token,
        property,
        profile,
        expectedValue: value,
        observedValue: value,
        noOp,
        witness,
        passed: true,
      })),
    );
    const observed = report.observations
      .filter(isRemainingMappedCellObservation)
      .map((observation) => ({
        kind: observation.kind,
        token: observation.token,
        property: observation.property,
        profile: observation.profile,
        expectedValue: observation.oracle.expectedValue,
        observedValue: observation.oracle.observedValue,
        noOp: observation.oracle.noOp,
        witness: observation.oracle.witness,
        passed: observation.passed,
      }))
      .toSorted((left, right) =>
        `${left.kind}:${left.token}:${left.profile}`.localeCompare(
          `${right.kind}:${right.token}:${right.profile}`,
        ),
      );

    expect(observed).toHaveLength(expected.length);
    expect(observed).toEqual(
      expected.toSorted((left, right) =>
        `${left.kind}:${left.token}:${left.profile}`.localeCompare(
          `${right.kind}:${right.token}:${right.profile}`,
        ),
      ),
    );
  });

  it("rejects wrong values, sides, fields, missing utilities, and implicit edge widths", () => {
    const corpus = createCorpus();
    const border = findProbe(corpus, "border-b");
    const borderValue = compileValue(inputFor("rich", border));
    expect(oracleForSuccess(border, "rich", "cell", borderValue, inputFor).observed).toBe(true);
    expect(
      oracleForSuccess(
        { ...border, property: "border-right-width" },
        "rich",
        "cell",
        borderValue,
        inputFor,
      ).observed,
    ).toBe(false);
    expect(
      oracleForSuccess(
        border,
        "rich",
        "cell",
        {
          ...borderValue,
          richPaint: { ...borderValue.richPaint, borderBottomWidth: 0 },
        },
        inputFor,
      ).observed,
    ).toBe(false);
    expect(
      oracleForSuccess(border, "rich", "cell", { ...borderValue, utilities: [] }, inputFor)
        .observed,
    ).toBe(false);

    const borderZero = findProbe(corpus, "border-b-0");
    const borderZeroValue = compileValue(inputFor("rich", borderZero));
    expect(oracleForSuccess(borderZero, "rich", "cell", borderZeroValue, inputFor).observed).toBe(
      true,
    );
    expect(
      oracleForSuccess(
        borderZero,
        "rich",
        "cell",
        {
          ...borderZeroValue,
          richPaint: { ...borderZeroValue.richPaint, borderWidthsExplicit: false },
        },
        inputFor,
      ).observed,
    ).toBe(false);

    const flexRow = findProbe(corpus, "flex-row");
    const flexRowValue = compileValue(inputFor("rich", flexRow));
    expect(oracleForSuccess(flexRow, "rich", "cell", flexRowValue, inputFor).observed).toBe(true);
    expect(
      oracleForSuccess(
        flexRow,
        "rich",
        "cell",
        {
          ...flexRowValue,
          ir: {
            ...flexRowValue.ir,
            layout: { ...flexRowValue.ir.layout, direction: "column" },
          },
        },
        inputFor,
      ).observed,
    ).toBe(false);

    const fontBold = findProbe(corpus, "font-bold");
    const fontBoldValue = compileValue(inputFor("rich", fontBold));
    expect(oracleForSuccess(fontBold, "rich", "cell", fontBoldValue, inputFor).observed).toBe(true);
    expect(
      oracleForSuccess(
        fontBold,
        "rich",
        "cell",
        {
          ...fontBoldValue,
          ir: {
            ...fontBoldValue.ir,
            paint: { ...fontBoldValue.ir.paint, emphasis: [] },
          },
        },
        inputFor,
      ).observed,
    ).toBe(false);

    const itemsCenter = findProbe(corpus, "items-center");
    const itemsCenterValue = compileValue(inputFor("rich", itemsCenter));
    expect(oracleForSuccess(itemsCenter, "rich", "cell", itemsCenterValue, inputFor).observed).toBe(
      true,
    );
    expect(
      oracleForSuccess(
        itemsCenter,
        "rich",
        "cell",
        {
          ...itemsCenterValue,
          ir: { ...itemsCenterValue.ir, layout: { ...itemsCenterValue.ir.layout, align: "end" } },
        },
        inputFor,
      ).observed,
    ).toBe(false);

    const justifyBetween = findProbe(corpus, "justify-between");
    const justifyBetweenValue = compileValue(inputFor("rich", justifyBetween));
    expect(
      oracleForSuccess(justifyBetween, "rich", "cell", justifyBetweenValue, inputFor).observed,
    ).toBe(true);
    expect(
      oracleForSuccess(
        justifyBetween,
        "rich",
        "cell",
        {
          ...justifyBetweenValue,
          ir: {
            ...justifyBetweenValue.ir,
            layout: { ...justifyBetweenValue.ir.layout, justify: "space-around" },
          },
        },
        inputFor,
      ).observed,
    ).toBe(false);
  });

  it("rejects color role, channel, palette, default, and utility-token mutations", () => {
    const corpus = createCorpus();
    const color = findProbe(corpus, "bg-red-500");
    const richValue = compileValue(inputFor("rich", color));
    const cellValue = compileValue(inputFor("cell", color));
    expect(colorWitnessFor(color.token, color.property)?.property).toBe("background-color");

    const wrongRole = { ...color, property: "color" };
    expect(oracleForSuccess(wrongRole, "rich", "cell", richValue, inputFor).observed).toBe(false);

    const wrongTruecolor = {
      ...richValue,
      ir: {
        ...richValue.ir,
        paint: { ...richValue.ir.paint, background: "truecolor:fa2c36" },
      },
    };
    expect(oracleForSuccess(color, "rich", "cell", wrongTruecolor, inputFor).observed).toBe(false);

    const wrongRichPaint = {
      ...richValue,
      richPaint: { ...richValue.richPaint, background: "truecolor:fa2c36" },
    };
    expect(oracleForSuccess(color, "rich", "cell", wrongRichPaint, inputFor).observed).toBe(false);

    const wrongAnsi256 = {
      ...cellValue,
      ir: {
        ...cellValue.ir,
        paint: { ...cellValue.ir.paint, background: "ansi256:196" },
      },
    };
    expect(oracleForSuccess(color, "cell", "cell", wrongAnsi256, inputFor).observed).toBe(false);

    const alternateQuantizer = {
      ...cellValue,
      ir: {
        ...cellValue.ir,
        paint: { ...cellValue.ir.paint, background: "ansi256:198" },
      },
    };
    expect(oracleForSuccess(color, "cell", "cell", alternateQuantizer, inputFor).observed).toBe(
      false,
    );

    const defaultColor = {
      ...richValue,
      ir: { ...richValue.ir, paint: { ...richValue.ir.paint, background: "default" } },
    };
    expect(oracleForSuccess(color, "rich", "cell", defaultColor, inputFor).observed).toBe(false);

    const mutatedToken = { ...color, token: "bg-red-600" };
    expect(oracleForSuccess(mutatedToken, "rich", "cell", richValue, inputFor).observed).toBe(
      false,
    );
  });

  it("verifies transparent background as an independent literal witness", () => {
    const transparent = findProbe(createCorpus(), "bg-transparent");
    const richValue = compileValue(inputFor("rich", transparent));
    expect(transparent.property).toBe("background-color");
    for (const profile of ["cell", "rich"] as const) {
      const value = compileValue(inputFor(profile, transparent));
      const oracle = oracleForSuccess(transparent, profile, "cell", value, inputFor);
      expect(oracle.observed).toBe(true);
      expect(oracle.expectedValue).toBe("transparent");
      expect(oracle.observedValue).toBe("transparent");
    }

    const defaultBackground = {
      ...richValue,
      ir: {
        ...richValue.ir,
        paint: { ...richValue.ir.paint, background: "default" },
      },
    };
    expect(
      oracleForSuccess(transparent, "rich", "cell", defaultBackground, inputFor).observed,
    ).toBe(false);

    const opaqueBackground = {
      ...richValue,
      ir: {
        ...richValue.ir,
        paint: { ...richValue.ir.paint, background: "truecolor:ef4444" },
      },
      richPaint: { ...richValue.richPaint, background: "truecolor:ef4444" },
    };
    expect(oracleForSuccess(transparent, "rich", "cell", opaqueBackground, inputFor).observed).toBe(
      false,
    );
    expect(
      oracleForSuccess({ ...transparent, property: "color" }, "rich", "cell", richValue, inputFor)
        .observed,
    ).toBe(false);
    expect(
      oracleForSuccess(
        { ...transparent, token: "bg-transparent-ish" },
        "rich",
        "cell",
        richValue,
        inputFor,
      ).observed,
    ).toBe(false);
  });

  it("fails closed for unknown and null cell properties", () => {
    const corpus = createCorpus();
    const color = findProbe(corpus, "bg-red-500");
    const value = compileValue(inputFor("cell", color));
    expect(
      oracleForSuccess({ ...color, property: null }, "cell", "cell", value, inputFor).observed,
    ).toBe(false);
    expect(
      oracleForSuccess(
        { ...color, property: "unknown-cell-property" },
        "cell",
        "cell",
        value,
        inputFor,
      ).observed,
    ).toBe(false);
  });

  it("accepts overflow-visible defaults only with exact retained evidence", () => {
    const overflow = findProbe(createCorpus(), "overflow-visible");
    expect(overflow.property).toBe("overflow");

    for (const profile of ["cell", "rich"] as const) {
      const value = compileValue(inputFor(profile, overflow));
      expect(value.utilities).toContain("overflow-visible");
      expect(value.ir.layout.overflow).toBe("visible");
      expect(oracleForSuccess(overflow, profile, "cell", value, inputFor)).toMatchObject({
        kind: "cell-ir",
        observed: true,
        property: "overflow",
        noOp: true,
        expectedValue: "visible",
        observedValue: "visible",
        witness: "explicit-default:overflow",
      });

      for (const utilities of [[], ["overflow-hidden"]]) {
        expect(
          oracleForSuccess(overflow, profile, "cell", { ...value, utilities }, inputFor),
        ).toMatchObject({ observed: false, witness: "utility-not-retained" });
      }

      const wrongValue = {
        ...value,
        ir: {
          ...value.ir,
          layout: { ...value.ir.layout, overflow: "hidden" as const },
        },
      };
      expect(oracleForSuccess(overflow, profile, "cell", wrongValue, inputFor)).toMatchObject({
        observed: false,
        expectedValue: "visible",
        observedValue: "hidden",
        witness: "wrong-value:overflow",
      });

      for (const property of ["text-overflow", "overflow-x"]) {
        expect(
          oracleForSuccess({ ...overflow, property }, profile, "cell", value, inputFor),
        ).toMatchObject({
          observed: false,
          property,
          witness: "wrong-property:" + property,
        });
      }

      expect(
        oracleForSuccess(
          { ...overflow, token: "overflow-hidden" },
          profile,
          "cell",
          value,
          inputFor,
        ),
      ).toMatchObject({ observed: false, witness: "utility-not-retained" });
    }
  });

  it("keeps hover state and mouse controls independently observable", () => {
    const corpus = createCorpus();
    const hover = requiredVariant(corpus, "hover");
    const inactive = semanticInputFor("rich", hover, false, "inactive");
    const stateOnly = semanticInputFor("rich", hover, true, "state-only");
    const mouseOnly = semanticInputFor("rich", hover, true, "mouse-only");
    const active = semanticInputFor("rich", hover, true, "active");

    expect(inactive).toMatchObject({
      capabilities: { mouse: false },
      state: undefined,
    });
    expect(stateOnly).toMatchObject({
      capabilities: { mouse: false },
      state: { hover: true },
    });
    expect(mouseOnly).toMatchObject({
      capabilities: { mouse: true },
      state: undefined,
    });
    expect(active).toMatchObject({
      capabilities: { mouse: true },
      state: { hover: true },
    });

    const activeValue = compileValue(active);
    const oracle = oracleForSuccess(hover, "rich", "semantic", activeValue, semanticInputFor);
    expect(oracle.kind).toBe("semantic");
    expect([
      "semantic:hover-state-and-mouse",
      "semantic-state-without-mouse-active",
      "semantic-mouse-without-state-active",
    ]).toContain(oracle.witness);
  });
});

function createCorpus(): TailwindCompatibilityCorpus {
  return createTailwindCompatibilityCorpus(manifest);
}

function expectedMappingCounts() {
  return {
    entries: manifest.entries.length,
    entryTokens: manifest.entries.reduce((total, entry) => total + (entry.tokens?.length ?? 0), 0),
    namespaces: manifest.utilityNamespaces.length,
    variants: manifest.variants.length,
    propertyMappings: manifest.styleProperties.length,
    legacyAliases: manifest.legacyAliases?.length ?? 0,
  };
}

type ManifestRecordSection =
  | "entries"
  | "utilityNamespaces"
  | "variants"
  | "styleProperties"
  | "legacyAliases";

function createCorpusFrom(
  section: ManifestRecordSection,
  changes: Readonly<Record<string, unknown>>,
): TailwindCompatibilityCorpus {
  const source = isRecord(manifest) ? manifest : null;
  if (source === null) throw new Error("manifest fixture is malformed");
  const records = source[section];
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`manifest fixture section is empty: ${section}`);
  }
  const first = records[0];
  if (!isRecord(first)) {
    throw new Error(`manifest fixture record is malformed: ${section}`);
  }
  return createTailwindCompatibilityCorpus({
    ...source,
    [section]: [{ ...first, ...changes }, ...records.slice(1)],
  });
}

type CompatibilityObservation = ReturnType<
  typeof runTailwindCompatibilityCorpus
>["observations"][number];

const REMAINING_MAPPED_CELL_PROPERTIES = new Set([
  "border-bottom-width",
  "border-left-width",
  "border-right-width",
  "border-top-width",
  "flex-direction",
  "font-weight",
  "align-items",
  "justify-content",
]);

function isRemainingMappedCellObservation(observation: CompatibilityObservation): boolean {
  return (
    observation.expected === "cell" &&
    REMAINING_MAPPED_CELL_PROPERTIES.has(observation.property ?? "")
  );
}

function isExactColorObservation(observation: CompatibilityObservation): boolean {
  return observation.expected !== "diagnostic";
}

function isColorObservation(observation: CompatibilityObservation): boolean {
  return ["color", "background-color", "border-color"].includes(observation.property ?? "");
}

function isExactNonColorCellObservation(observation: CompatibilityObservation): boolean {
  return (
    observation.expected === "cell" &&
    ["border-width", "text-align"].includes(observation.property ?? "")
  );
}

function hasExactColorWitness(observation: CompatibilityObservation): boolean {
  return (
    observation.oracle.expectedValue !== null &&
    observation.oracle.expectedValue === observation.oracle.observedValue
  );
}

function hasBoundedUniqueFollowUp(group: { readonly followUp: string }): boolean {
  return group.followUp.length > 0 && group.followUp.length <= 128;
}

function inputFor(
  profile: "cell" | "rich",
  probe: ReturnType<typeof findProbe>,
  _semanticActive = true,
): StyleCompileInput {
  const colorDepth = profile === "cell" ? "ansi256" : "truecolor";
  return {
    utilities: probe.token,
    capabilities: { colorDepth, mouse: true, reducedMotion: false },
    environment: { colorDepth, colorScheme: "dark", viewportWidth: 2_000 },
  };
}

function semanticInputFor(
  profile: "cell" | "rich",
  probe: ReturnType<typeof findProbe>,
  active = true,
  mode: TailwindCompatibilitySemanticMode = active ? "active" : "inactive",
): StyleCompileInput {
  const state =
    (mode === "active" || mode === "state-only") && probe.namespace === "hover"
      ? { hover: true }
      : (mode === "active" || mode === "state-only") && probe.namespace === "focus"
        ? { focus: true }
        : undefined;
  return {
    utilities: probe.token,
    capabilities: {
      colorDepth: profile === "cell" ? "ansi256" : "truecolor",
      mouse: mode === "active" || mode === "mouse-only",
      reducedMotion: false,
    },
    environment: {
      colorDepth: profile === "cell" ? "ansi256" : "truecolor",
      colorScheme: "dark",
      viewportWidth: 2_000,
    },
    state,
  };
}

function compileValue(input: StyleCompileInput) {
  const result = compileStyle(input);
  if (!result.ok) throw new Error(`oracle mutation fixture did not compile: ${result.error.code}`);
  return result.value;
}

function expectedInventoryTokens(): string[] {
  return manifest.entries
    .flatMap((entry) => (entry.tokens === undefined ? [] : entry.tokens))
    .map((token) => token.replace(/^\./u, ""));
}

function requiredVariant(corpus: TailwindCompatibilityCorpus, namespace: string) {
  const probe = corpus.variants.find((candidate) => candidate.namespace === namespace);
  if (probe === undefined) throw new Error(`missing semantic probe: ${namespace}`);
  return probe;
}

function findProbe(corpus: TailwindCompatibilityCorpus, token: string) {
  const probe = [
    ...corpus.entries,
    ...corpus.namespaces,
    ...corpus.variants,
    ...corpus.aliasProbes,
  ].find((candidate) => candidate.token === token);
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
