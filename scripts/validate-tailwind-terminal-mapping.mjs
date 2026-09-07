#!/usr/bin/env node

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dirname, "..");
export const MANIFEST_PATH = join(ROOT, "spec", "tailwind-terminal-mapping.json");
export const INVENTORY_PATH = join(ROOT, "spec", "tailwind-compat.json");
export const STYLE_CATALOG_PATH = join(ROOT, "spec", "sytui", "styleir-layout-catalog.json");

export const CLASSIFICATIONS = Object.freeze([
  "exact-cell",
  "exact-rich",
  "approximated-cell-fallback",
  "semantic-only",
  "unsupported",
]);
export const ROUTES = Object.freeze(["cell", "cell-fallback", "paintir", "semantic", "diagnostic"]);
export const DIAGNOSTIC_CODES = Object.freeze({
  "exact-cell": "SYTUI_STYLE_MAPPING_EXACT_CELL",
  "exact-rich": "SYTUI_STYLE_MAPPING_EXACT_RICH",
  "approximated-cell-fallback": "SYTUI_STYLE_MAPPING_CELL_FALLBACK",
  "semantic-only": "SYTUI_STYLE_MAPPING_SEMANTIC_ONLY",
  unsupported: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
});

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Canonical JSON used for the mapping digest; object keys are sorted recursively. */
export function canonicalJson(value) {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireString(errors, value, path) {
  if (typeof value !== "string" || value.length === 0)
    errors.push(`${path} must be a non-empty string`);
}

function requireStringArray(errors, value, path) {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.some((item) => typeof item !== "string" || item.length === 0)
  ) {
    errors.push(`${path} must be a non-empty string array`);
  }
}

function requireEnum(errors, value, allowed, path) {
  if (!allowed.includes(value)) errors.push(`${path} must be one of ${allowed.join(", ")}`);
}

function requireRoute(errors, route, path) {
  if (!isObject(route)) {
    errors.push(`${path} must be an object`);
    return;
  }
  requireEnum(errors, route.cell, ROUTES, `${path}.cell`);
  requireEnum(errors, route.rich, ROUTES, `${path}.rich`);
  requireString(errors, route.reason, `${path}.reason`);
}

function requireDiagnostic(errors, diagnostic, classification, path) {
  if (!isObject(diagnostic)) {
    errors.push(`${path} must be an object`);
    return;
  }
  requireString(errors, diagnostic.code, `${path}.code`);
  requireString(errors, diagnostic.reason, `${path}.reason`);
  requireString(errors, diagnostic.remedy, `${path}.remedy`);
  if (diagnostic.code !== DIAGNOSTIC_CODES[classification]) {
    errors.push(`${path}.code does not match ${classification}`);
  }
}

function requireClassification(errors, value, path) {
  requireEnum(errors, value, CLASSIFICATIONS, path);
}

function validateRouteForClassification(errors, classification, route, path) {
  if (
    classification === "unsupported" &&
    (route?.cell !== "diagnostic" || route?.rich !== "diagnostic")
  ) {
    errors.push(`${path} unsupported mappings must diagnose both routes`);
  }
  if (
    classification === "semantic-only" &&
    (route?.cell !== "semantic" || route?.rich !== "semantic")
  ) {
    errors.push(`${path} semantic-only mappings must use the semantic route`);
  }
  if (classification === "approximated-cell-fallback" && route?.cell !== "cell-fallback") {
    errors.push(`${path} approximated mappings must use the cell-fallback route`);
  }
  if (classification === "exact-rich" && route?.rich !== "paintir") {
    errors.push(`${path} exact-rich mappings must use PaintIR on the rich route`);
  }
}

function expectedCatalogClassification(entry) {
  if (!entry) return "unsupported";
  if (entry.access === "context-only") return "semantic-only";
  if (entry.fallback === "cell") return "exact-cell";
  if (entry.fallback === "enhanced-cell") return "approximated-cell-fallback";
  return "unsupported";
}

function validateCatalogRoute(errors, mapping, catalogEntries, path) {
  const property = mapping.property;
  if (property === null || property === undefined) {
    if (mapping.classification !== "unsupported") {
      errors.push(`${path} without a StyleIR property must be unsupported`);
    }
    return;
  }
  const catalogEntry = catalogEntries.get(property);
  if (!catalogEntry) {
    if (mapping.classification !== "unsupported") {
      errors.push(`${path} references an unknown StyleIR property with a supported route`);
    }
    return;
  }
  const expected = expectedCatalogClassification(catalogEntry);
  if (mapping.classification !== expected) {
    errors.push(`${path} claims unsupported StyleIR semantics`);
  }
  if (
    expected === "exact-cell" &&
    (mapping.route.cell !== "cell" || mapping.route.rich !== "cell")
  ) {
    errors.push(`${path} exact-cell route disagrees with StyleIR catalog`);
  }
  if (
    expected === "unsupported" &&
    (mapping.route.cell !== "diagnostic" || mapping.route.rich !== "diagnostic")
  ) {
    errors.push(`${path} unsupported StyleIR entry cannot claim a route`);
  }
}

function validateMappedCollections(errors, manifest, inventory, styleCatalog) {
  const catalogEntries = new Map(styleCatalog.entries.map((entry) => [entry.name, entry]));
  const inventoryEntries = inventory.entries;
  if (!Array.isArray(manifest.entries) || manifest.entries.length !== inventoryEntries.length) {
    errors.push("entries must have one mapping per canonical inventory entry");
  } else {
    const labels = new Set();
    for (const [index, source] of inventoryEntries.entries()) {
      const entry = manifest.entries[index];
      const path = `entries[${index}]`;
      if (!isObject(entry)) {
        errors.push(`${path} must be an object`);
        continue;
      }
      if (entry.label !== source.label) errors.push(`${path}.label does not match inventory order`);
      if (labels.has(entry.label)) errors.push(`${path}.label is duplicated: ${entry.label}`);
      labels.add(entry.label);
      if (JSON.stringify(entry.tokens) !== JSON.stringify(source.tokens)) {
        errors.push(`${path}.tokens do not match the canonical inventory`);
      }
      requireString(errors, entry.label, `${path}.label`);
      requireStringArray(errors, entry.tokens, `${path}.tokens`);
      requireString(errors, entry.kind, `${path}.kind`);
      requireString(errors, entry.category, `${path}.category`);
      requireStringArray(errors, entry.categories, `${path}.categories`);
      requireClassification(errors, entry.classification, `${path}.classification`);
      requireRoute(errors, entry.route, `${path}.route`);
      requireDiagnostic(errors, entry.diagnostic, entry.classification, `${path}.diagnostic`);
      validateRouteForClassification(errors, entry.classification, entry.route, path);
      validateCatalogRoute(errors, entry, catalogEntries, path);
    }
  }

  const expectedNamespaces = new Map();
  for (const page of inventory.utilityNamespaces ?? []) {
    for (const namespace of page.namespaces ?? []) {
      const pages = expectedNamespaces.get(namespace) ?? [];
      pages.push(page.page);
      expectedNamespaces.set(namespace, pages);
    }
  }
  if (
    !Array.isArray(manifest.utilityNamespaces) ||
    manifest.utilityNamespaces.length !== expectedNamespaces.size
  ) {
    errors.push("utilityNamespaces must classify each unique canonical namespace exactly once");
  } else {
    const actual = new Map();
    for (const [index, mapping] of manifest.utilityNamespaces.entries()) {
      const path = `utilityNamespaces[${index}]`;
      requireString(errors, mapping.namespace, `${path}.namespace`);
      if (actual.has(mapping.namespace))
        errors.push(`${path}.namespace is duplicated: ${mapping.namespace}`);
      actual.set(mapping.namespace, mapping);
      const expectedPages = expectedNamespaces.get(mapping.namespace);
      if (!expectedPages) errors.push(`${path}.namespace is not in the canonical inventory`);
      else if (JSON.stringify(mapping.pages) !== JSON.stringify(expectedPages)) {
        errors.push(`${path}.pages do not match the canonical inventory`);
      }
      requireClassification(errors, mapping.classification, `${path}.classification`);
      requireRoute(errors, mapping.route, `${path}.route`);
      requireDiagnostic(errors, mapping.diagnostic, mapping.classification, `${path}.diagnostic`);
      validateRouteForClassification(errors, mapping.classification, mapping.route, path);
      validateCatalogRoute(errors, mapping, catalogEntries, path);
    }
    for (const namespace of expectedNamespaces.keys()) {
      if (!actual.has(namespace)) errors.push(`namespace is unclassified: ${namespace}`);
    }
  }

  const expectedVariants = inventory.variants ?? [];
  if (!Array.isArray(manifest.variants) || manifest.variants.length !== expectedVariants.length) {
    errors.push("variants must classify every canonical variant exactly once");
  } else {
    const names = new Set();
    for (const [index, source] of expectedVariants.entries()) {
      const mapping = manifest.variants[index];
      const path = `variants[${index}]`;
      if (
        mapping.name !== source.name ||
        mapping.token !== source.token ||
        mapping.kind !== source.kind
      ) {
        errors.push(`${path} does not match the canonical inventory`);
      }
      if (names.has(mapping.name)) errors.push(`${path}.name is duplicated: ${mapping.name}`);
      names.add(mapping.name);
      requireClassification(errors, mapping.classification, `${path}.classification`);
      requireRoute(errors, mapping.route, `${path}.route`);
      requireDiagnostic(errors, mapping.diagnostic, mapping.classification, `${path}.diagnostic`);
      validateRouteForClassification(errors, mapping.classification, mapping.route, path);
    }
  }

  const expectedAliases = inventory.legacyAliases ?? [];
  if (
    !Array.isArray(manifest.legacyAliases) ||
    manifest.legacyAliases.length !== expectedAliases.length
  ) {
    errors.push("legacyAliases must classify every canonical alias exactly once");
  } else {
    const labels = new Set();
    for (const [index, source] of expectedAliases.entries()) {
      const mapping = manifest.legacyAliases[index];
      const path = `legacyAliases[${index}]`;
      if (
        mapping.label !== source.label ||
        JSON.stringify(mapping.flags) !== JSON.stringify(source.flags)
      ) {
        errors.push(`${path} does not match the canonical inventory`);
      }
      if (labels.has(mapping.label)) errors.push(`${path}.label is duplicated: ${mapping.label}`);
      labels.add(mapping.label);
      requireClassification(errors, mapping.classification, `${path}.classification`);
      requireRoute(errors, mapping.route, `${path}.route`);
      requireDiagnostic(errors, mapping.diagnostic, mapping.classification, `${path}.diagnostic`);
      validateRouteForClassification(errors, mapping.classification, mapping.route, path);
    }
  }
}

function validateStyleProperties(errors, manifest, styleCatalog) {
  if (!Array.isArray(manifest.styleProperties) || manifest.styleProperties.length === 0) {
    errors.push("styleProperties must be a non-empty array");
    return;
  }
  const catalogEntries = new Map(styleCatalog.entries.map((entry) => [entry.name, entry]));
  const mapped = new Set();
  for (const [index, entry] of manifest.styleProperties.entries()) {
    const path = `styleProperties[${index}]`;
    requireString(errors, entry.property, `${path}.property`);
    requireString(errors, entry.namespace, `${path}.namespace`);
    if (entry.namespace !== entry.property) errors.push(`${path}.namespace must equal property`);
    if (mapped.has(entry.property))
      errors.push(`${path}.property is duplicated: ${entry.property}`);
    mapped.add(entry.property);
    requireString(errors, entry.family, `${path}.family`);
    requireClassification(errors, entry.classification, `${path}.classification`);
    requireString(errors, entry.catalogFallback, `${path}.catalogFallback`);
    requireStringArray(errors, entry.requiredCapabilities, `${path}.requiredCapabilities`);
    requireRoute(errors, entry.route, `${path}.route`);
    requireDiagnostic(errors, entry.diagnostic, entry.classification, `${path}.diagnostic`);
    validateRouteForClassification(errors, entry.classification, entry.route, path);
    const catalogEntry = catalogEntries.get(entry.property);
    if (catalogEntry) {
      if (entry.catalogFallback !== catalogEntry.fallback) {
        errors.push(`${path}.catalogFallback disagrees with StyleIR catalog`);
      }
      const expected = expectedCatalogClassification(catalogEntry);
      if (entry.classification !== expected)
        errors.push(`${path} claims unsupported StyleIR semantics`);
      if (
        expected === "exact-cell" &&
        (entry.route.cell !== "cell" || entry.route.rich !== "cell")
      ) {
        errors.push(`${path} exact-cell route disagrees with StyleIR catalog`);
      }
      if (
        expected === "unsupported" &&
        (entry.route.cell !== "diagnostic" || entry.route.rich !== "diagnostic")
      ) {
        errors.push(`${path} unsupported StyleIR entry cannot claim a route`);
      }
    }
  }
  for (const name of styleCatalog.idNameLock?.map((entry) => entry.name) ?? []) {
    if (!mapped.has(name)) errors.push(`style catalog property is unclassified: ${name}`);
  }
}

/** Validate the mapping against the exact inventory bytes and current StyleIR catalog. */
export function validateMapping(manifest, inventory, styleCatalog, inventoryDigest) {
  const errors = [];
  if (!isObject(manifest)) return ["manifest must be an object"];
  if (!isObject(inventory)) return ["inventory must be an object"];
  if (!isObject(styleCatalog)) return ["style catalog must be an object"];
  if (manifest.contractId !== "sytui.tailwind-terminal-mapping")
    errors.push("contractId is invalid");
  if (manifest.revision !== "0.2") errors.push("revision must be 0.2");
  if (manifest.hashAlgorithm !== "sha256") errors.push('hashAlgorithm must be exactly "sha256"');
  if (manifest.inventory?.path !== "spec/tailwind-compat.json")
    errors.push("inventory path is not canonical");
  if (manifest.inventory?.schemaVersion !== inventory.schemaVersion)
    errors.push("inventory schema revision drifted");
  if (manifest.inventory?.revision !== "1.0") errors.push("inventory revision must be 1.0");
  if (manifest.inventory?.hashAlgorithm !== "sha256")
    errors.push('inventory hashAlgorithm must be exactly "sha256"');
  if (manifest.inventory?.digest !== inventoryDigest)
    errors.push("inventory digest does not match exact inventory bytes");
  if (manifest.mappingDigest !== createMappingDigest(manifest))
    errors.push("mappingDigest is stale or non-canonical");
  if (!Array.isArray(inventory.sources) || inventory.sources.length === 0)
    errors.push("inventory sources are missing");
  for (const source of inventory.sources ?? []) {
    if (source.hashAlgorithm !== "sha256")
      errors.push(`inventory source ${source.id} must use sha256`);
  }
  for (const classification of CLASSIFICATIONS) {
    const descriptor = manifest.classifications?.[classification];
    if (!isObject(descriptor)) {
      errors.push(`classifications.${classification} must be an object`);
      continue;
    }
    requireString(errors, descriptor.code, `classifications.${classification}.code`);
    requireString(errors, descriptor.reason, `classifications.${classification}.reason`);
    requireString(errors, descriptor.remedy, `classifications.${classification}.remedy`);
    if (descriptor.code !== DIAGNOSTIC_CODES[classification])
      errors.push(`classifications.${classification}.code is unstable`);
  }
  validateMappedCollections(errors, manifest, inventory, styleCatalog);
  validateStyleProperties(errors, manifest, styleCatalog);
  return errors;
}

export function createMappingDigest(manifest) {
  const payload = Object.fromEntries(
    Object.entries(manifest).filter(([key]) => key !== "mappingDigest"),
  );
  return sha256(canonicalJson(payload));
}

export function assertMapping(
  manifest = readJson(MANIFEST_PATH),
  inventory = readJson(INVENTORY_PATH),
  styleCatalog = readJson(STYLE_CATALOG_PATH),
  inventoryDigest = sha256(readFileSync(INVENTORY_PATH)),
) {
  const errors = validateMapping(manifest, inventory, styleCatalog, inventoryDigest);
  assert.deepEqual(errors, [], errors.join("\n"));
  return manifest;
}

if (process.argv[1] === import.meta.filename) {
  const manifest = readJson(MANIFEST_PATH);
  const inventoryBytes = readFileSync(INVENTORY_PATH);
  const inventory = JSON.parse(inventoryBytes);
  const styleCatalog = readJson(STYLE_CATALOG_PATH);
  const errors = validateMapping(manifest, inventory, styleCatalog, sha256(inventoryBytes));
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `tailwind terminal mapping: ${manifest.entries.length} entries, ${manifest.utilityNamespaces.length} namespaces, ${manifest.variants.length} variants`,
    );
  }
}
