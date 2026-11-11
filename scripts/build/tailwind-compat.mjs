#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(new URL("../..", import.meta.url).pathname);
const MANIFEST_PATH = resolve(ROOT, "spec/tailwind-compat.json");
const BUILD_URL = "https://tailwind.build/classes";
const DOCS_URL = "https://tailwindcss.com/docs";
const STATES_URL = "https://tailwindcss.com/docs/hover-focus-and-other-states";
const RESPONSIVE_URL = "https://tailwindcss.com/docs/responsive-design";
const UTILITIES_URL =
  "https://raw.githubusercontent.com/tailwindlabs/tailwindcss/v4.3.0/packages/tailwindcss/src/utilities.ts";
const VARIANTS_URL =
  "https://raw.githubusercontent.com/tailwindlabs/tailwindcss/v4.3.0/packages/tailwindcss/src/variants.ts";
const THEME_URL =
  "https://raw.githubusercontent.com/tailwindlabs/tailwindcss/v4.3.0/packages/tailwindcss/theme.css";
const TAILWIND_VERSION = "4.3.0";
const DEFAULT_DATE = "2026-09-07";

const SOURCES = {
  "tailwind.build": {
    url: BUILD_URL,
    version: "legacy class inventory",
    file: "spec/tailwind-compat-tailwind-build.html",
  },
  "tailwindcss.docs": {
    url: DOCS_URL,
    version: TAILWIND_VERSION,
    file: "spec/tailwind-compat-tailwind-docs.html",
  },
  "tailwindcss.states": {
    url: STATES_URL,
    version: TAILWIND_VERSION,
    file: "spec/tailwind-compat-tailwind-states.html",
  },
  "tailwindcss.responsive": {
    url: RESPONSIVE_URL,
    version: TAILWIND_VERSION,
    file: "spec/tailwind-compat-tailwind-responsive.html",
  },
  "tailwindcss.utilities": {
    url: UTILITIES_URL,
    version: TAILWIND_VERSION,
    file: "spec/tailwind-compat-tailwind-utilities.ts",
  },
  "tailwindcss.variants": {
    url: VARIANTS_URL,
    version: TAILWIND_VERSION,
    file: "spec/tailwind-compat-tailwind-variants.ts",
  },
  "tailwindcss.theme": {
    url: THEME_URL,
    version: TAILWIND_VERSION,
    file: "spec/tailwind-compat-tailwind-theme.css",
  },
};
export const CANONICAL_SOURCE_IDS = Object.freeze(Object.keys(SOURCES));

const UTILITY_EXCLUSIONS = new Set([
  "installation",
  "editor-setup",
  "compatibility",
  "upgrade-guide",
  "styling-with-utility-classes",
  "hover-focus-and-other-states",
  "responsive-design",
  "dark-mode",
  "theme",
  "colors",
  "adding-custom-styles",
  "detecting-classes-in-source-files",
  "functions-and-directives",
  "preflight",
]);

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function unescapeHtml(value) {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

function parseInventory(html) {
  const rows = [];
  let category = null;
  const pattern =
    /<h5\b[^>]*>([^<]+)<\/h5>|<a\b[^>]*href="([^"]*\/classes\/[^"]*)"[^>]*>([^<]*)<\/a>/gu;
  for (const match of html.matchAll(pattern)) {
    if (match[1]) {
      category = unescapeHtml(match[1].trim());
      continue;
    }
    if (!category) throw new Error("tailwind.build class link appeared before a category");
    const label = unescapeHtml(match[3].trim());
    if (!label) throw new Error("tailwind.build class link has an empty label");
    rows.push({ category, label, path: `https://tailwind.build${match[2]}` });
  }
  if (!rows.length) throw new Error("tailwind.build inventory contained no class links");
  return rows;
}

function classTokens(label) {
  return label
    .split(/\s+\/\s+/u)
    .map((token) => token.trim())
    .filter(Boolean);
}

function legacyFlags(label) {
  const flags = [];
  if (label.includes("doubble") || label.includes("inding")) flags.push("typo");
  if (
    /(?:bg|border|divide|placeholder|text|ring)-opacity|hairline|clearfix|no-wrap|shadow-outline/u.test(
      label,
    )
  )
    flags.push("legacy-alias");
  return flags;
}

function buildEntries(rows) {
  const byLabel = new Map();
  for (const row of rows) {
    const previous = byLabel.get(row.label);
    if (previous) {
      previous.occurrences.push({ category: row.category, path: row.path });
      if (!previous.categories.includes(row.category)) previous.categories.push(row.category);
      continue;
    }
    const tokens = classTokens(row.label);
    byLabel.set(row.label, {
      label: row.label,
      tokens,
      kind: tokens.some((token) => /[*#]/u.test(token)) ? "pattern" : "token",
      category: row.category,
      categories: [row.category],
      occurrences: [{ category: row.category, path: row.path }],
      flags: legacyFlags(row.label),
    });
  }
  return [...byLabel.values()];
}

function parseUtilityPages(html) {
  const seen = new Set();
  const pages = [];
  for (const match of html.matchAll(/href="\/docs\/([^"/]+)"/gu)) {
    const page = match[1];
    if (UTILITY_EXCLUSIONS.has(page) || seen.has(page)) continue;
    seen.add(page);
    pages.push({ page, url: `${DOCS_URL}/${page}` });
  }
  if (!pages.length) throw new Error("Tailwind docs snapshot contained no utility pages");
  return pages;
}

function findMatchingDelimiter(source, open, opening, closing) {
  let depth = 0;
  let quote = null;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      continue;
    }
    if (character === opening) depth += 1;
    else if (character === closing && --depth === 0) return index;
  }
  return source.length;
}

function findMatchingBrace(source, open) {
  return findMatchingDelimiter(source, open, "{", "}");
}

function topLevelItems(source) {
  const items = [];
  let start = 0;
  let depth = 0;
  let quote = null;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === "\\") index += 1;
      else if (character === quote) quote = null;
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      continue;
    }
    if (character === "[" || character === "(" || character === "{") depth += 1;
    else if (character === "]" || character === ")" || character === "}") depth -= 1;
    else if (character === "," && depth === 0) {
      items.push(source.slice(start, index));
      start = index + 1;
    }
  }
  items.push(source.slice(start));
  return items;
}

function loopPairNames(source) {
  const names = [];
  const loop = /for\s*\(\s*let\s+\[/gu;
  for (const match of source.matchAll(loop)) {
    const bindingStart = match.index + match[0].length - 1;
    const bindingEnd = findMatchingDelimiter(source, bindingStart, "[", "]");
    const header = source.slice(bindingEnd + 1).match(/^\s+of\s+\[/u);
    if (!header) continue;
    const initializerOpen = bindingEnd + header[0].length;
    const initializerStart = initializerOpen + 1;
    const initializerEnd = findMatchingDelimiter(source, initializerOpen, "[", "]");
    const trailer = source.slice(initializerEnd + 1).match(/^\s*(?:as\s+[^)]*)?\)\s*\{/u);
    if (!trailer) continue;
    const bodyStart = initializerEnd + 1 + trailer[0].length - 1;
    const body = source.slice(bodyStart, findMatchingBrace(source, bodyStart));
    if (!body.includes("spacingUtility(")) continue;
    for (const item of topLevelItems(source.slice(initializerStart, initializerEnd))) {
      const pair = item.match(/^\s*\[\s*['"]([^'"]+)['"]/u);
      const name = pair?.[1];
      if (name && !name.startsWith("--") && !name.includes(" ") && !name.includes(":"))
        names.push(name);
    }
  }
  return names;
}

function loopTemplateNames(source) {
  const names = [];
  const loop = /for\s*\(\s*let\s+([A-Za-z_$][\w$]*)\s+of\s+\[/gu;
  for (const match of source.matchAll(loop)) {
    const initializerOpen = match.index + match[0].length - 1;
    const initializerEnd = findMatchingDelimiter(source, initializerOpen, "[", "]");
    const trailer = source.slice(initializerEnd + 1).match(/^\s*(?:as\s+[^)]*)?\)\s*\{/u);
    if (!trailer) continue;
    const bodyStart = initializerEnd + 1 + trailer[0].length - 1;
    const body = source.slice(bodyStart, findMatchingBrace(source, bodyStart));
    const values = topLevelItems(source.slice(initializerOpen + 1, initializerEnd))
      .map((item) => item.match(/^\s*['"]([^'"]+)['"]\s*$/u)?.[1])
      .filter((value) => value !== undefined);
    if (!values.length) continue;
    for (const registration of body.matchAll(/\bfunctionalUtility\(\s*`([^`]*)`/gu)) {
      const template = registration[1];
      const expressions = [...template.matchAll(/\$\{([^}]+)\}/gu)].map(
        ([, expression]) => expression,
      );
      if (!expressions.length || expressions.some((expression) => expression !== match[1]))
        continue;
      for (const value of values) {
        const name = template.replaceAll(`\${${match[1]}}`, value);
        names.push([name, "functional"]);
      }
    }
  }
  return names;
}

function parseUtilityNamespaces(source) {
  const roots = new Map();
  const add = (name, kind) => {
    if (!name || name.includes("${") || name.includes("var(") || name.startsWith("--")) return;
    if (!roots.has(name))
      roots.set(name, { namespace: name, kind, source: "tailwindcss.utilities" });
  };
  for (const match of source.matchAll(
    /\b(spacingUtility|functionalUtility|staticUtility)\(\s*['"]([^'"]+)['"]/gu,
  )) {
    add(match[2], match[1].replace("Utility", "").toLowerCase());
  }
  for (const match of source.matchAll(/\butilities\.functional\(\s*['"]([^'"]+)['"]/gu))
    add(match[1], "functional");
  for (const match of source.matchAll(/\butilities\.static\(\s*['"]([^'"]+)['"]/gu))
    add(match[1], "static");
  for (const name of loopPairNames(source)) add(name, "spacing");
  for (const [name, kind] of loopTemplateNames(source)) add(name, kind);
  return [...roots.values()].toSorted((left, right) =>
    left.namespace.localeCompare(right.namespace),
  );
}

function parseVariants(source, responsiveSource, statesSource, themeSource) {
  const variants = new Map();
  const add = (name, kind) => {
    if (!name || variants.has(name)) return;
    variants.set(name, { name, kind, token: `${name}:`, docs: STATES_URL });
  };
  for (const match of source.matchAll(
    /\b(?:staticVariant|variants\.(?:static|functional|compound))\(\s*['"]([^'"]+)['"]/gu,
  ))
    add(match[1], "source");
  for (const match of statesSource.matchAll(
    /<a href="#[^"]+"[^>]*>([a-z*@][a-z0-9*@_-]*)<\/a>/gu,
  )) {
    if (match[1] !== "@supports" && match[1] !== "@starting-style") add(match[1], "docs");
  }
  for (const match of themeSource.matchAll(/--breakpoint-([a-z0-9-]+)\s*:/gu))
    add(match[1], "responsive");
  for (const match of responsiveSource.matchAll(
    /@(?:3xs|2xs|xs|sm|md|lg|xl|2xl|3xl|4xl|5xl|6xl|7xl)(?:\/[a-z0-9_-]+)?/gu,
  ))
    add(match[0], "responsive");
  for (const match of responsiveSource.matchAll(/@(?:max|min)-(?:sm|md|lg|xl|2xl|\[[^\]]+\])/gu))
    add(match[0], "container");
  for (const match of responsiveSource.matchAll(
    /\b(?:max|min)-(?:sm|md|lg|xl|2xl)(?:-\[[^\]]+\])?/gu,
  ))
    add(match[0], "responsive");
  if (responsiveSource.includes("@container-size")) add("@container-size", "container");
  return [...variants.values()].toSorted((left, right) => left.name.localeCompare(right.name));
}

function sourcePaths(overrides = {}) {
  return Object.fromEntries(
    Object.entries(SOURCES).map(([id, source]) => {
      const override = overrides[id] ?? (id === "tailwind.build" ? overrides.build : null);
      return [id, override ? resolve(override) : resolve(ROOT, source.file)];
    }),
  );
}

export function sourceOverridesFromArgs(args = process.argv) {
  const flags = {
    build: "tailwind.build",
    docs: "tailwindcss.docs",
    states: "tailwindcss.states",
    responsive: "tailwindcss.responsive",
    utilities: "tailwindcss.utilities",
    variants: "tailwindcss.variants",
    theme: "tailwindcss.theme",
  };
  const overrides = {};
  for (const [flag, id] of Object.entries(flags)) {
    const index = args.indexOf(`--${flag}-source`);
    if (index >= 0) overrides[id] = args[index + 1];
  }
  return overrides;
}

function readSources(overrides) {
  return Object.fromEntries(
    Object.entries(sourcePaths(overrides)).map(([id, path]) => {
      const bytes = readFileSync(path);
      return [id, { bytes, text: bytes.toString("utf8"), path }];
    }),
  );
}

function sourceRecord(id, date, loaded) {
  const source = SOURCES[id];
  return {
    id,
    url: source.url,
    version: source.version,
    retrieved: date,
    snapshotPath: source.file,
    sha256: sha256(loaded.bytes),
    hashAlgorithm: "sha256",
  };
}

export function derive(sources) {
  const rows = parseInventory(sources["tailwind.build"].text);
  const entries = buildEntries(rows);
  const utilityPages = parseUtilityPages(sources["tailwindcss.docs"].text);
  const utilityNamespaces = parseUtilityNamespaces(sources["tailwindcss.utilities"].text);
  const variants = parseVariants(
    sources["tailwindcss.variants"].text,
    sources["tailwindcss.responsive"].text,
    sources["tailwindcss.states"].text,
    sources["tailwindcss.theme"].text,
  );
  const labels = new Set(entries.map(({ label }) => label));
  return {
    rows,
    entries,
    utilityPages,
    utilityNamespaces,
    variants,
    coverage: {
      scrapedListings: rows.length,
      uniqueListings: labels.size,
      duplicateListings: rows.length - labels.size,
      categories: new Set(rows.map(({ category }) => category)).size,
      utilityPages: utilityPages.length,
      utilityNamespaces: utilityNamespaces.length,
      variants: variants.length,
      missing: 0,
      uncategorized: entries.filter(({ categories }) => categories.length === 0).length,
      duplicateEntries: entries.length - labels.size,
      listedCoverage: 1,
    },
  };
}

export function generate({ source, sources: overrides, date = DEFAULT_DATE } = {}) {
  const loaded = readSources({ ...overrides, build: source ?? overrides?.build });
  const derived = derive(loaded);
  return {
    schemaVersion: "1.1",
    name: "sytui-tailwind-compatibility",
    generatedAt: date,
    sources: Object.keys(SOURCES).map((id) => sourceRecord(id, date, loaded[id])),
    coverage: derived.coverage,
    entries: derived.entries,
    utilityPages: derived.utilityPages,
    utilityNamespaces: derived.utilityNamespaces,
    variants: derived.variants,
    legacyAliases: derived.entries
      .filter(({ flags }) => flags.length)
      .map(({ label, flags }) => ({ label, flags })),
  };
}

function assert(condition, message) {
  if (!condition) throw new Error(`tailwind compatibility manifest: ${message}`);
}

function compareJson(left, right, label) {
  assert(JSON.stringify(left) === JSON.stringify(right), `${label} differs from pinned sources`);
}

export function validate(manifest, { source, sources: overrides } = {}) {
  assert(manifest?.schemaVersion === "1.1", "schemaVersion must be 1.1");
  assert(manifest.name === "sytui-tailwind-compatibility", "unexpected manifest name");
  const loaded = readSources({ ...overrides, build: source ?? overrides?.build });
  const derived = derive(loaded);
  assert(
    Array.isArray(manifest.sources) && manifest.sources.length === CANONICAL_SOURCE_IDS.length,
    "all pinned sources are required",
  );
  for (const [index, id] of CANONICAL_SOURCE_IDS.entries()) {
    const record = manifest.sources[index];
    assert(record.id === id, `source order differs at ${id}`);
    assert(record.url === SOURCES[id].url, `source ${id} URL differs`);
    assert(record.version === SOURCES[id].version, `source ${id} version differs`);
    assert(record.retrieved === manifest.generatedAt, `source ${id} retrieval date differs`);
    assert(record.snapshotPath === SOURCES[id].file, `source ${id} snapshot path differs`);
    assert(record.hashAlgorithm === "sha256", `source ${id} hash algorithm differs`);
    assert(record.sha256 === sha256(loaded[id].bytes), `source ${id} digest differs`);
  }
  const labels = new Set();
  for (const entry of manifest.entries ?? []) {
    assert(!labels.has(entry.label), `duplicate entry ${entry.label}`);
    labels.add(entry.label);
    assert(
      entry.category === entry.categories?.[0],
      `entry ${entry.label} has an unstable primary category`,
    );
    assert(
      entry.occurrences?.every(({ category }) => entry.categories.includes(category)),
      `uncategorized occurrence ${entry.label}`,
    );
  }
  compareJson(manifest.coverage, derived.coverage, "coverage");
  compareJson(manifest.entries, derived.entries, "entries");
  compareJson(manifest.utilityPages, derived.utilityPages, "utility pages");
  compareJson(manifest.utilityNamespaces, derived.utilityNamespaces, "utility namespaces");
  compareJson(manifest.variants, derived.variants, "variants");
  return {
    entries: derived.entries.length,
    listings: derived.rows.length,
    namespaces: derived.utilityNamespaces.length,
    variants: derived.variants.length,
  };
}

function usage() {
  console.error(
    "usage: tailwind-compat.mjs --check [--source file] | --generate [--source file] [--write]",
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = new Set(process.argv.slice(2));
  const sourceIndex = process.argv.indexOf("--source");
  const dateIndex = process.argv.indexOf("--date");
  const source = sourceIndex >= 0 ? process.argv[sourceIndex + 1] : null;
  const date = dateIndex >= 0 ? process.argv[dateIndex + 1] : DEFAULT_DATE;
  const sourceOverrides = sourceOverridesFromArgs();
  if (source) sourceOverrides["tailwind.build"] = source;
  if (args.has("--check")) {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    const result = validate(manifest, { sources: sourceOverrides });
    console.log(
      `tailwind compatibility: ${result.entries} unique entries, ${result.listings} listings, ${result.namespaces} v4 namespaces, ${result.variants} variants`,
    );
  } else if (args.has("--generate")) {
    const manifest = generate({ sources: sourceOverrides, date });
    validate(manifest, { sources: sourceOverrides });
    if (args.has("--write")) writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    else process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  } else usage();
}
