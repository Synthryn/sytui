#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const MANIFEST_PATH = join(
  import.meta.dirname,
  "..",
  "spec",
  "tailwind-terminal-mapping.json",
);
export const STYLE_CATALOG_PATH = join(
  import.meta.dirname,
  "..",
  "spec",
  "sytui",
  "styleir-layout-catalog.json",
);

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
    value.some((item) => typeof item !== "string")
  ) {
    errors.push(`${path} must be a non-empty string array`);
  }
}

function requireEnum(errors, value, allowed, path) {
  if (!allowed.includes(value)) errors.push(`${path} must be one of ${allowed.join(", ")}`);
}

/**
 * Validate the compatibility manifest against the canonical StyleIR catalog.
 * Keeping this gate independent of the runtime parser makes a missing mapping
 * fail before any class or declaration can become a silent no-op.
 */
export function validateMapping(manifest, styleCatalog) {
  const errors = [];
  if (!isObject(manifest)) return ["manifest must be an object"];
  if (!isObject(styleCatalog)) return ["style catalog must be an object"];
  if (manifest.contractId !== "sytui.tailwind-terminal-mapping") {
    errors.push("contractId must be sytui.tailwind-terminal-mapping");
  }
  if (manifest.revision !== "0.1") errors.push("revision must be 0.1");
  requireString(errors, manifest.hashAlgorithm, "hashAlgorithm");
  requireString(errors, manifest.styleCatalog, "styleCatalog");
  if (!isObject(manifest.classifications)) errors.push("classifications must be an object");
  if (!isObject(manifest.routes)) errors.push("routes must be an object");
  requireStringArray(errors, manifest.capabilities, "capabilities");
  if (!Array.isArray(manifest.families) || manifest.families.length === 0) {
    errors.push("families must be a non-empty array");
  }
  if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
    errors.push("entries must be a non-empty array");
  }
  if (errors.length > 0) return errors;

  for (const classification of CLASSIFICATIONS) {
    const descriptor = manifest.classifications[classification];
    if (!isObject(descriptor)) {
      errors.push(`classifications.${classification} must be an object`);
      continue;
    }
    requireString(errors, descriptor.label, `classifications.${classification}.label`);
    requireString(errors, descriptor.description, `classifications.${classification}.description`);
    requireString(errors, descriptor.code, `classifications.${classification}.code`);
    requireString(errors, descriptor.reason, `classifications.${classification}.reason`);
    requireString(errors, descriptor.remedy, `classifications.${classification}.remedy`);
    if (descriptor.code !== DIAGNOSTIC_CODES[classification]) {
      errors.push(`classifications.${classification}.code is not stable`);
    }
  }

  for (const [routeName, route] of Object.entries(manifest.routes)) {
    requireString(errors, routeName, `routes key`);
    if (!isObject(route)) {
      errors.push(`routes.${routeName} must be an object`);
      continue;
    }
    requireString(errors, route.description, `routes.${routeName}.description`);
    requireString(errors, route.capability, `routes.${routeName}.capability`);
  }

  const familyIds = new Set();
  const familyProperties = new Set();
  for (const [index, family] of manifest.families.entries()) {
    const path = `families[${index}]`;
    if (!isObject(family)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    requireString(errors, family.id, `${path}.id`);
    if (familyIds.has(family.id)) errors.push(`${path}.id is duplicated: ${family.id}`);
    familyIds.add(family.id);
    requireString(errors, family.ticket, `${path}.ticket`);
    requireStringArray(errors, family.properties, `${path}.properties`);
    requireString(errors, family.description, `${path}.description`);
    for (const property of family.properties ?? []) {
      if (familyProperties.has(property))
        errors.push(`property is listed in multiple families: ${property}`);
      familyProperties.add(property);
    }
  }

  const entryProperties = new Set();
  const capabilities = new Set(Array.isArray(manifest.capabilities) ? manifest.capabilities : []);
  for (const [index, entry] of manifest.entries.entries()) {
    const path = `entries[${index}]`;
    if (!isObject(entry)) {
      errors.push(`${path} must be an object`);
      continue;
    }
    requireString(errors, entry.property, `${path}.property`);
    requireString(errors, entry.namespace, `${path}.namespace`);
    if (entry.namespace !== entry.property) errors.push(`${path}.namespace must equal property`);
    if (entryProperties.has(entry.property))
      errors.push(`entry property is duplicated: ${entry.property}`);
    entryProperties.add(entry.property);
    requireString(errors, entry.family, `${path}.family`);
    if (!familyIds.has(entry.family))
      errors.push(`${path}.family is not declared: ${entry.family}`);
    requireEnum(errors, entry.classification, CLASSIFICATIONS, `${path}.classification`);
    requireString(errors, entry.source, `${path}.source`);
    requireStringArray(errors, entry.requiredCapabilities, `${path}.requiredCapabilities`);
    for (const capability of entry.requiredCapabilities ?? []) {
      if (!capabilities.has(capability)) {
        errors.push(
          `${path}.requiredCapabilities contains an undeclared capability: ${capability}`,
        );
      }
    }
    if (!isObject(entry.route)) {
      errors.push(`${path}.route must be an object`);
    } else {
      for (const key of ["cell", "rich"])
        requireEnum(errors, entry.route[key], ROUTES, `${path}.route.${key}`);
      requireString(errors, entry.route.reason, `${path}.route.reason`);
    }
    if (!isObject(entry.diagnostic)) {
      errors.push(`${path}.diagnostic must be an object`);
    } else {
      requireString(errors, entry.diagnostic.code, `${path}.diagnostic.code`);
      requireString(errors, entry.diagnostic.reason, `${path}.diagnostic.reason`);
      requireString(errors, entry.diagnostic.remedy, `${path}.diagnostic.remedy`);
      if (entry.diagnostic.code !== DIAGNOSTIC_CODES[entry.classification]) {
        errors.push(`${path}.diagnostic.code does not match its classification`);
      }
    }
    if (entry.classification === "unsupported" && entry.route?.cell !== "diagnostic") {
      errors.push(`${path} unsupported entries must diagnose the cell route`);
    }
    if (entry.classification === "exact-rich" && entry.route?.rich !== "paintir") {
      errors.push(`${path} exact-rich entries must use PaintIR on the rich route`);
    }
    if (
      entry.classification === "approximated-cell-fallback" &&
      entry.route?.cell !== "cell-fallback"
    ) {
      errors.push(`${path} approximated entries must use the cell-fallback route`);
    }
    if (entry.classification === "semantic-only" && entry.route?.cell !== "semantic") {
      errors.push(`${path} semantic-only entries must use the semantic route`);
    }
  }

  const catalogNames = styleCatalog.idNameLock?.map((entry) => entry.name);
  if (!Array.isArray(catalogNames) || catalogNames.some((name) => typeof name !== "string")) {
    errors.push("style catalog idNameLock must contain names");
  } else {
    const catalogSet = new Set(catalogNames);
    for (const name of catalogNames) {
      if (!entryProperties.has(name))
        errors.push(`style catalog property is unclassified: ${name}`);
    }
    for (const name of entryProperties) {
      if (catalogSet.has(name) && !familyProperties.has(name)) {
        errors.push(`style catalog property is not assigned to a family: ${name}`);
      }
    }
  }
  for (const property of familyProperties) {
    if (!entryProperties.has(property))
      errors.push(`family property has no mapping entry: ${property}`);
  }
  if (familyProperties.size !== entryProperties.size) {
    errors.push("families and entries must cover the same property set");
  }
  return errors;
}

export function assertMapping(
  manifest = readJson(MANIFEST_PATH),
  styleCatalog = readJson(STYLE_CATALOG_PATH),
) {
  const errors = validateMapping(manifest, styleCatalog);
  assert.deepEqual(errors, [], errors.join("\n"));
  return manifest;
}

if (process.argv[1] === import.meta.filename) {
  const manifest = readJson(MANIFEST_PATH);
  const styleCatalog = readJson(STYLE_CATALOG_PATH);
  const errors = validateMapping(manifest, styleCatalog);
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `tailwind terminal mapping: ${manifest.entries.length} properties across ${manifest.families.length} families`,
    );
  }
}
