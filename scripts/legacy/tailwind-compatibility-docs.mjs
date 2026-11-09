#!/usr/bin/env node

import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { assertTailwindCompatibilityContract } from "./tailwind-compatibility-contract.mjs";
import { createMappingDigest } from "./validate-tailwind-terminal-mapping.mjs";

export const ROOT = resolve(import.meta.dirname, "../..");
export const OUTPUT_PATH = "docs/site/reference/tailwind-compatibility.md";
export const MAPPING_PATH = "spec/tailwind-terminal-mapping.json";
export const INVENTORY_PATH = "spec/tailwind-compat.json";

const CLASSIFICATION_ORDER = Object.freeze([
  "exact-cell",
  "exact-rich",
  "approximated-cell-fallback",
  "semantic-only",
  "conditional-native",
  "unsupported",
]);

const ROUTE_ORDER = Object.freeze(["cell", "cell-fallback", "paintir", "semantic", "diagnostic"]);

function readJson(root, path) {
  return JSON.parse(readFileSync(join(root, path), "utf8"));
}

function inlineCode(value) {
  return `\`${String(value).replaceAll("`", "\\`").replaceAll("|", "\\|")}\``;
}

function tableText(value) {
  return String(value ?? "-")
    .replaceAll("|", "\\|")
    .replaceAll("\n", " ");
}

function route(value) {
  return `${value?.cell ?? "diagnostic"} / ${value?.rich ?? "diagnostic"}`;
}

function countBy(values, key) {
  const counts = new Map();
  for (const value of values) {
    const name = key(value);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

function countText(values, key) {
  const counts = countBy(values, key);
  return [...counts.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([name, count]) => `${name}: ${count}`)
    .join(", ");
}

function classificationSummaryRows(indexes) {
  const columns = CLASSIFICATION_ORDER;
  const counts = indexes.map(({ label, values }) => {
    const row = columns.map(
      (classification) => values.filter((entry) => entry.classification === classification).length,
    );
    return { label, counts: row, total: values.length };
  });
  const totals = columns.map((_, column) =>
    counts.reduce((total, row) => total + (row.counts[column] ?? 0), 0),
  );
  return [
    ...counts.map(
      ({ label, counts: row, total }) => `| ${label} | ${row.join(" | ")} | ${total} |`,
    ),
    `| Total | ${totals.join(" | ")} | ${totals.reduce((total, count) => total + count, 0)} |`,
  ].join("\n");
}

function diagnosticRows(classifications) {
  return CLASSIFICATION_ORDER.map((classification) => {
    const value = classifications[classification];
    if (value === undefined) throw new Error(`missing Tailwind classification ${classification}`);
    return `| ${inlineCode(classification)} | ${tableText(value.label)} | ${inlineCode(value.code)} | ${tableText(value.reason)} | ${tableText(value.remedy)} |`;
  }).join("\n");
}

function routeRows(routes) {
  return ROUTE_ORDER.map((name) => {
    const value = routes[name];
    if (value === undefined) throw new Error(`missing Tailwind route ${name}`);
    return `| ${inlineCode(name)} | ${tableText(value.description)} | ${inlineCode(value.capability)} |`;
  }).join("\n");
}

function familyRows(families) {
  return families
    .map(
      (family) =>
        `| ${inlineCode(family.id)} | ${tableText(family.description)} | ${family.properties.map(inlineCode).join(", ")} |`,
    )
    .join("\n");
}

function utilityNamespaceRows(values) {
  return values
    .map(
      (value) =>
        `| ${inlineCode(value.namespace)} | ${tableText(value.kind)} | ${tableText(value.property)} | ${inlineCode(value.classification)} | ${inlineCode(value.route.cell)} | ${inlineCode(value.route.rich)} | ${inlineCode(value.diagnostic.code)} |`,
    )
    .join("\n");
}

function propertyRows(values) {
  return values
    .map(
      (value) =>
        `| ${inlineCode(value.property)} | ${inlineCode(value.family)} | ${inlineCode(value.classification)} | ${inlineCode(value.route.cell)} | ${inlineCode(value.route.rich)} | ${inlineCode(value.diagnostic.code)} |`,
    )
    .join("\n");
}

function variantRows(values) {
  return values
    .map(
      (value) =>
        `| ${inlineCode(value.token)} | ${tableText(value.property)} | ${tableText(value.generation)} | ${value.supported ? "yes" : "no"} | ${inlineCode(value.classification)} | ${inlineCode(value.route.cell)} | ${inlineCode(value.route.rich)} | ${inlineCode(value.diagnostic.code)} |`,
    )
    .join("\n");
}

function entryRows(values) {
  return values
    .flatMap((entry) => {
      if (entry.tokenMappings === undefined) return [entry];
      return entry.tokens.map((token, tokenIndex) => {
        const projection = entry.tokenMappings.find((mapping) => mapping.tokenIndex === tokenIndex);
        return {
          ...entry,
          label: token,
          property: projection?.property ?? entry.property,
          classification: projection?.classification ?? entry.classification,
          route: projection?.route ?? entry.route,
          diagnostic: projection?.diagnostic ?? entry.diagnostic,
        };
      });
    })
    .map(
      (value) =>
        `| ${inlineCode(value.label)} | ${tableText(value.category)} | ${tableText(value.property === null && value.propertyResolution === "heterogeneous" ? "heterogeneous" : value.property)} | ${inlineCode(value.classification)} | ${inlineCode(value.route.cell)} | ${inlineCode(value.route.rich)} | ${inlineCode(value.diagnostic.code)} |`,
    )
    .join("\n");
}

function sourceRows(sources) {
  return sources
    .map(
      (source) =>
        `| ${inlineCode(source.id)} | ${tableText(source.version)} | ${inlineCode(source.sha256)} | ${inlineCode(source.snapshotPath)} |`,
    )
    .join("\n");
}

function legacyRows(values) {
  return values
    .map(
      (value) =>
        `| ${inlineCode(value.label)} | ${tableText(value.flags.join(", "))} | ${inlineCode(value.classification)} | ${inlineCode(value.diagnostic.code)} |`,
    )
    .join("\n");
}

function markdownTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function markdownTableSeparator(cells) {
  return cells.every((cell) => /^:?-{3,}:?$/u.test(cell));
}

function formatMarkdownTables(source) {
  const lines = source.split("\n");
  const output = [];
  for (let index = 0; index < lines.length;) {
    const header = markdownTableRow(lines[index] ?? "");
    const separator = markdownTableRow(lines[index + 1] ?? "");
    if (
      header === null ||
      separator === null ||
      header.length !== separator.length ||
      !markdownTableSeparator(separator)
    ) {
      output.push(lines[index] ?? "");
      index += 1;
      continue;
    }

    const rows = [header];
    let end = index + 2;
    while (end < lines.length) {
      const row = markdownTableRow(lines[end] ?? "");
      if (row === null || row.length !== header.length) break;
      rows.push(row);
      end += 1;
    }
    const widths = header.map((_, column) =>
      Math.max(...rows.map((row) => (row[column] ?? "").length)),
    );
    const rightAligned = separator.map((cell) => cell.endsWith(":"));
    const formatRow = (row) =>
      `| ${row
        .map((cell, column) => {
          const value = cell ?? "";
          return rightAligned[column]
            ? value.padStart(widths[column] ?? value.length, " ")
            : value.padEnd(widths[column] ?? value.length, " ");
        })
        .join(" | ")} |`;
    output.push(formatRow(header));
    output.push(
      `| ${widths
        .map((width, column) => {
          const length = rightAligned[column] ? Math.max(2, width - 1) : width;
          return `${"-".repeat(length)}${rightAligned[column] ? ":" : ""}`;
        })
        .join(" | ")} |`,
    );
    for (const row of rows.slice(1)) output.push(formatRow(row));
    index = end;
  }
  return output.join("\n");
}

export function readCanonical(root = ROOT) {
  const contract = assertTailwindCompatibilityContract(root);
  const mapping = readJson(root, MAPPING_PATH);
  const inventory = readJson(root, INVENTORY_PATH);
  if (createMappingDigest(mapping) !== mapping.mappingDigest) {
    throw new Error("Tailwind compatibility documentation mapping digest is invalid");
  }
  if (mapping.mappingDigest !== contract.artifacts.mapping.mappingDigest) {
    throw new Error("Tailwind compatibility documentation mapping digest differs from contract");
  }
  if (mapping.inventory?.digest !== contract.artifacts.inventory.sha256) {
    throw new Error("Tailwind compatibility documentation inventory digest differs from contract");
  }
  for (const [name, expected] of Object.entries(mapping.inventory.counts ?? {})) {
    const actual =
      name === "entries"
        ? mapping.entries.length
        : name === "namespaces"
          ? mapping.utilityNamespaces.length
          : name === "variants"
            ? mapping.variants.length
            : name === "aliases"
              ? mapping.legacyAliases.length
              : expected;
    if (actual !== expected)
      throw new Error(`Tailwind compatibility documentation count is stale: ${name}`);
  }
  return { contract, inventory, mapping };
}

export function renderCompatibilityDocument({ contract, inventory, mapping }) {
  const artifact = contract.artifacts;
  const classificationCounts = countText(mapping.entries, (entry) => entry.classification);
  const namespaceCounts = countText(mapping.utilityNamespaces, (entry) => entry.classification);
  const propertyCounts = countText(mapping.styleProperties, (entry) => entry.classification);
  const variantCounts = countText(mapping.variants, (entry) => entry.classification);
  const routeCounts = countText(
    [
      ...mapping.entries,
      ...mapping.utilityNamespaces,
      ...mapping.styleProperties,
      ...mapping.variants,
    ],
    (entry) => route(entry.route),
  );
  const lines = [
    "# Tailwind and CSS compatibility",
    "",
    "<!-- Generated by scripts/legacy/tailwind-compatibility-docs.mjs. Do not edit support claims by hand. -->",
    `<!-- contract ${contract.contractId}@${contract.revision} ${contract.manifestDigest} -->`,
    `<!-- mapping ${artifact.mapping.revision} ${artifact.mapping.mappingDigest} -->`,
    "",
    "SyTUI can be a practical landing zone for a Tailwind v4 application, but it",
    "is not a browser, DOM, or CSS-pixel runtime. The migration boundary keeps",
    "the useful authoring vocabulary - classes, theme variables, variants, and",
    "bounded CSS values - then lowers each admitted value to terminal semantics.",
    "Use the [migration guide](../guides/tailwind-css-migration.md) for the",
    "workflow and this page when you need the current support decision for one",
    "property, namespace, variant, or concrete class.",
    "",
    "## Read this page",
    "",
    "The tables below are generated from the pinned mapping and its compatibility",
    "contract. A green route is not a promise that every Tailwind class is",
    "accepted: `exact-cell` is deterministic in terminal cells, `exact-rich`",
    "retains a typed PaintIR intent, `approximated-cell-fallback` records an",
    "explicit cell approximation, `semantic-only` changes state or capability",
    "evaluation, `conditional-native` requires a native motion authoring adapter,",
    "and `unsupported` returns a diagnostic instead of a silent no-op.",
    "",
    "| Artifact | Revision or digest |",
    "| --- | --- |",
    `| Contract | ${inlineCode(`${contract.contractId}@${contract.revision}`)} |`,
    `| Contract manifest digest | ${inlineCode(contract.manifestDigest)} |`,
    `| Inventory | ${inlineCode(`${artifact.inventory.revision} ${artifact.inventory.sha256}`)} |`,
    `| Terminal mapping | ${inlineCode(`${artifact.mapping.revision} ${artifact.mapping.sha256}`)} |`,
    `| Mapping digest | ${inlineCode(artifact.mapping.mappingDigest)} |`,
    `| Style catalog | ${inlineCode(`${artifact.styleCatalog.revision} ${artifact.styleCatalog.manifestDigest}`)} |`,
    "",
    `Inventory counts: ${mapping.inventory.counts.entries} concrete listings, ${mapping.inventory.counts.namespaces} utility namespaces, ${mapping.inventory.counts.variants} variants, and ${mapping.inventory.counts.aliases} legacy aliases.`,
    `Route counts across the canonical record indexes: ${routeCounts}.`,
    "",
    "## Classifications and diagnostics",
    "",
    "Every generated row carries one stable diagnostic code, reason, and remedy.",
    "Use the code in tests and logs; show the remedy to the person migrating the",
    "class. Do not turn an `unsupported` row into an empty style.",
    "",
    "| Classification | Meaning | Code | Reason | Remedy |",
    "| --- | --- | --- | --- | --- |",
    diagnosticRows(mapping.classifications),
    "",
    "| Index | Exact-cell | Exact-rich | Approximated/fallback | Semantic-only | Conditional-native | Unsupported | Total |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    classificationSummaryRows([
      { label: "Canonical entry records", values: mapping.entries },
      { label: "Utility namespaces", values: mapping.utilityNamespaces },
      { label: "CSS properties", values: mapping.styleProperties },
      { label: "Variants", values: mapping.variants },
    ]),
    "",
    `Canonical entry-record distributions are ${classificationCounts}; namespace distributions are ${namespaceCounts}; property distributions are ${propertyCounts}; variant distributions are ${variantCounts}.`,
    "Classification and route totals count canonical mapping records. Token-specific rows in the concrete class index are views of those records, not additional inventory entries.",
    "",
    "## Routes",
    "",
    "| Route | Meaning | Required capability |",
    "| --- | --- | --- |",
    routeRows(mapping.routes),
    "",
    "`cell` is the portable output. `cell-fallback` is an intentional bounded",
    "approximation. A `paintir` route is richer intent for a graphics-capable",
    "consumer such as a Kitty-capable host; it does not make the ordinary cell",
    "renderer a browser or silently upgrade a terminal. Keep the fallback and",
    "the diagnostic visible when the route cannot be admitted.",
    "",
    "Opacity below 100% fades exactly only on a renderer that composites PaintIR.",
    "ANSI cell output blends it against a known opaque backdrop; over the terminal's",
    "own default background, which the terminal may not reveal, it shows the content",
    "unfaded and the frame carries a non-fatal `SYTUI_STYLE_UNSUPPORTED_PROPERTY`",
    "warning instead of failing. Give an ancestor an opaque background or choose a",
    "PaintIR compositor for the fade; this is not general browser CSS support.",
    "",
    "## Families",
    "",
    "| Family | Scope | Mapped properties |",
    "| --- | --- | --- |",
    familyRows(mapping.families),
    "",
    "## Pinned source snapshots",
    "",
    "These source records are part of the offline contract. A changed source",
    "digest requires regenerating the mapping and reviewing the contract revision;",
    "it is not a documentation-only edit.",
    "",
    "| Source | Version | SHA-256 | Snapshot |",
    "| --- | --- | --- | --- |",
    sourceRows(inventory.sources),
    "",
    "## Utility namespace index",
    "",
    "Search this table for a Tailwind v4 namespace such as `bg`, `grid-cols`,",
    "`font`, or `@container`. A namespace is a family-level signal; use the",
    "concrete class index below for an exact token decision.",
    "",
    "| Namespace | Kind | Mapped property | Classification | Cell | Rich | Diagnostic |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    utilityNamespaceRows(mapping.utilityNamespaces),
    "",
    "## CSS property index",
    "",
    "CSS properties are admitted only through the bounded style contract. A",
    "browser property appearing in this index does not imply DOM, layout-engine,",
    "font, animation, or selector compatibility.",
    "",
    "| Property | Family | Classification | Cell | Rich | Diagnostic |",
    "| --- | --- | --- | --- | --- | --- |",
    propertyRows(mapping.styleProperties),
    "",
    "## Variant index",
    "",
    "Variants are evaluated against explicit terminal state, capability,",
    "viewport/container evidence, or the documented unknown policy. They are not",
    "browser selector matching.",
    "",
    "| Token | Property | Generation | Supported | Classification | Cell | Rich | Diagnostic |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    variantRows(mapping.variants),
    "",
    "## Concrete class index",
    "",
    "The inventory preserves each source listing, including patterns and legacy",
    "aliases. Explicit token mappings appear as separate rows, so a literal route",
    "never implies support for a neighboring wildcard. Search by the class without",
    "its leading dot when comparing an existing Tailwind `className` value.",
    "An unannotated `-` means the property is unresolved; `heterogeneous` means the",
    "family has no single property. Wildcard listings describe inventory, not",
    "runtime support or every recognized spelling.",
    "",
    "| Class listing | Tailwind category | Mapped property | Classification | Cell | Rich | Diagnostic |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    entryRows(mapping.entries),
    "",
    "## Legacy aliases",
    "",
    "Legacy aliases remain listed so a migration can find them. They are not",
    "silently reinterpreted as modern CSS.",
    "",
    "| Listing | Flags | Classification | Diagnostic |",
    "| --- | --- | --- | --- |",
    legacyRows(mapping.legacyAliases),
    "",
    "## Update the generated page",
    "",
    "Run the generator from the repository root after changing a canonical",
    "mapping or contract:",
    "",
    "```sh",
    "node scripts/legacy/tailwind-compatibility-docs.mjs --check",
    "node scripts/legacy/tailwind-compatibility-docs.mjs --write",
    "```",
    "",
    "`--check` validates the contract, mapping digest, inventory counts, and exact",
    "generated bytes. `--write` is the only supported way to refresh this page.",
    "The generated site is intentionally not a repository artifact.",
    "",
  ];
  return `${formatMarkdownTables(lines.join("\n")).replace(/\n+$/u, "")}\n`;
}

export function generatedDocument(root = ROOT) {
  return renderCompatibilityDocument(readCanonical(root));
}

export function checkGeneratedDocument({ root = ROOT, outputPath = OUTPUT_PATH } = {}) {
  const expected = generatedDocument(root);
  const path = join(root, outputPath);
  let actual;
  try {
    actual = readFileSync(path, "utf8");
  } catch (cause) {
    throw new Error(`generated Tailwind compatibility documentation is missing: ${outputPath}`, {
      cause,
    });
  }
  if (actual !== expected) {
    throw new Error(
      `generated Tailwind compatibility documentation is stale: ${outputPath}; run --write`,
    );
  }
  return { path, bytes: Buffer.byteLength(actual, "utf8") };
}

export function writeGeneratedDocument(root = ROOT) {
  const output = generatedDocument(root);
  const path = join(root, OUTPUT_PATH);
  writeFileSync(path, output);
  return { path, bytes: Buffer.byteLength(output, "utf8") };
}

function usage() {
  console.error("usage: tailwind-compatibility-docs.mjs --check | --write");
  process.exitCode = 2;
}

if (process.argv[1] === import.meta.filename) {
  const check = process.argv.includes("--check");
  const write = process.argv.includes("--write");
  if (check === write) {
    usage();
  } else if (check) {
    const result = checkGeneratedDocument();
    console.log(`tailwind compatibility documentation: ${result.bytes} bytes, up to date`);
  } else {
    const result = writeGeneratedDocument();
    console.log(`tailwind compatibility documentation: wrote ${result.bytes} bytes`);
  }
}
