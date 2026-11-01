#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import {
  createMappingDigest,
  canonicalEntryProperty,
  DIAGNOSTIC_TEXT,
  expectedCatalogMapping,
  expectedEntryMapping,
  expectedEntryTokenMappings,
  expectedRequiredCapabilities,
  expectedVariantMapping,
  INVENTORY_PATH,
  MANIFEST_PATH,
  NATIVE_MOTION_AUTHORING_CAPABILITY,
  STYLE_CATALOG_PATH,
} from "./validate-tailwind-terminal-mapping.mjs";
import { ENTRY_TOKEN_PROJECTIONS } from "./tailwind-terminal-mapping-projections.mjs";

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function diagnostic(classifications, classification) {
  const descriptor = classifications[classification];
  return { code: descriptor.code, reason: descriptor.reason, remedy: descriptor.remedy };
}

const CONDITIONAL_NATIVE_CLASSIFICATION = Object.freeze({
  label: "conditional native",
  description: "The typed motion artifact requires a native motion authoring adapter.",
  code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
  reason: "The typed motion artifact requires a native motion authoring adapter.",
  remedy: "Provide a native motion authoring adapter or handle the stable diagnostic explicitly.",
});

/** Utilities discarded by the retained finalizer must stay explicit diagnostics. */
export function isDiscardedBorderGeometryEntry(entry) {
  const category = entry?.category;
  const label = entry?.label;
  if (typeof category !== "string" || typeof label !== "string") return false;
  if (category === "Ring" || category === "Divide") return true;
  if (category !== "Borders") return false;
  if (label.startsWith(".divide-")) return true;
  return (
    /^\.border-(?:solid|dashed|dotted|double|hidden|none)$/u.test(label) ||
    /^\.border-(?:collapse|separate)$/u.test(label) ||
    /^\.border-(?:b|l|r|t)-(?:solid|dashed|dotted|double|hidden|none)$/u.test(label) ||
    /^\.rounded-(?:b|bl|br|l|r|t|tl|tr)-(?:xl|2xl|3xl)$/u.test(label)
  );
}

function decorate(base, property, catalogEntries, classifications, source = base) {
  const expected = expectedEntryMapping(source, property, catalogEntries);
  return {
    ...base,
    property: property ?? null,
    classification: expected.classification,
    route: expected.route,
    diagnostic: diagnostic(classifications, expected.classification),
  };
}

export function reconcileMapping(template, inventory, styleCatalog, inventoryDigest) {
  const catalogEntries = new Map(styleCatalog.entries.map((entry) => [entry.name, entry]));
  const entries = new Map((template.entries ?? []).map((entry) => [entry.label, entry]));
  const namespaces = new Map(
    (template.utilityNamespaces ?? []).map((entry) => [entry.namespace, entry]),
  );
  const properties = new Set(template.styleProperties.map((entry) => entry.property));
  const styleProperties = [
    ...template.styleProperties,
    ...styleCatalog.entries
      .filter((entry) => !properties.has(entry.name))
      .map((entry) => ({
        property: entry.name,
        namespace: entry.name,
        family: `tailwind-${entry.family}`,
        source: `styleir-layout-catalog@${styleCatalog.revision}`,
      })),
  ];
  const classifications = {
    ...template.classifications,
    "exact-rich": {
      ...template.classifications["exact-rich"],
      ...DIAGNOSTIC_TEXT["exact-rich"],
    },
    "conditional-native": CONDITIONAL_NATIVE_CLASSIFICATION,
  };

  const manifest = {
    ...template,
    classifications,
    capabilities: [
      ...new Set([...(template.capabilities ?? []), NATIVE_MOTION_AUTHORING_CAPABILITY]),
    ],
    revision: "0.24",
    styleCatalog: `${styleCatalog.contractId}@${styleCatalog.revision}`,
    inventory: {
      path: "spec/tailwind-compat.json",
      schemaVersion: inventory.schemaVersion,
      revision: inventory.schemaVersion,
      digest: inventoryDigest,
      hashAlgorithm: "sha256",
      counts: {
        entries: inventory.entries.length,
        namespaces: inventory.utilityNamespaces.length,
        variants: inventory.variants.length,
        aliases: inventory.legacyAliases.length,
      },
    },
    entries: inventory.entries.map((source, index) => {
      const previous = entries.get(source.label);
      const property = isDiscardedBorderGeometryEntry(source)
        ? null
        : canonicalEntryProperty(source, previous?.property ?? null);
      const projection = ENTRY_TOKEN_PROJECTIONS[index];
      const propertyResolution =
        projection?.label === source.label &&
        JSON.stringify(source.tokens) === JSON.stringify(projection.tokens)
          ? (projection.propertyResolution ?? null)
          : null;
      const tokenMappings = expectedEntryTokenMappings(source, index, catalogEntries);
      return decorate(
        {
          ...source,
          property,
          ...(propertyResolution === null ? {} : { propertyResolution }),
          ...(tokenMappings.length === 0 ? {} : { tokenMappings }),
        },
        property,
        catalogEntries,
        classifications,
        source,
      );
    }),
    utilityNamespaces: inventory.utilityNamespaces.map((source) => {
      const previous = namespaces.get(source.namespace);
      const property = canonicalEntryProperty(source, previous?.property ?? null);
      return decorate({ ...source, property }, property, catalogEntries, classifications, source);
    }),
    variants: inventory.variants.map((source) => {
      const expected = expectedVariantMapping(source, styleCatalog.variantInventory);
      return {
        ...source,
        ...expected,
        diagnostic: diagnostic(classifications, expected.classification),
      };
    }),
    legacyAliases: inventory.legacyAliases.map((source) => {
      const expected = expectedCatalogMapping(null);
      return {
        ...source,
        classification: expected.classification,
        route: expected.route,
        diagnostic: diagnostic(classifications, expected.classification),
      };
    }),
    styleProperties: styleProperties.map((entry) => {
      const catalogEntry = catalogEntries.get(entry.property);
      const expected = expectedCatalogMapping(catalogEntry ?? null);
      return {
        ...entry,
        requiredCapabilities: catalogEntry
          ? expectedRequiredCapabilities(catalogEntry)
          : entry.requiredCapabilities,
        classification: expected.classification,
        route: expected.route,
        diagnostic: diagnostic(classifications, expected.classification),
        catalogFallback: catalogEntry?.fallback ?? "unsupported",
      };
    }),
  };
  manifest.mappingDigest = createMappingDigest(manifest);
  return manifest;
}

if (process.argv[1] === import.meta.filename) {
  const inventoryBytes = readFileSync(INVENTORY_PATH);
  const manifest = reconcileMapping(
    readJson(MANIFEST_PATH),
    JSON.parse(inventoryBytes),
    readJson(STYLE_CATALOG_PATH),
    sha256(inventoryBytes),
  );
  const output = `${JSON.stringify(manifest, null, 2)}\n`;
  if (process.argv.includes("--write")) writeFileSync(MANIFEST_PATH, output);
  else process.stdout.write(output);
}
