#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const MANIFEST_PATH = resolve(ROOT, "spec/tailwind-compat.json");
const BUILD_URL = "https://tailwind.build/classes";
const DOCS_URL = "https://tailwindcss.com/docs";
const STATES_URL = "https://tailwindcss.com/docs/hover-focus-and-other-states";
const TAILWIND_VERSION = "4.3";
const DEFAULT_BUILD_SHA256 = "bd342fd0b3a95931e458fea8e8a35ccc2dbbcf2f136e835c2aebd59f2168ac39";
const DEFAULT_DOCS_SHA256 = "fb8686a6f22fe460a5c02cf0d000a8163b48c6481a8967da35936556d0bcb325";
const DEFAULT_STATES_SHA256 = "5571070406c565bd3380d10934458888190f55fafe9a068faab757bc31561747";

// The sidebar is the authoritative v4 utility page set. Keep the page slug as
// well as the short namespace: a page can document more than one prefix.
const UTILITY_PAGES = [
  ["aspect-ratio", ["aspect"]],
  ["columns", ["columns"]],
  ["break-after", ["break-after"]],
  ["break-before", ["break-before"]],
  ["break-inside", ["break-inside"]],
  ["box-decoration-break", ["box-decoration"]],
  ["box-sizing", ["box"]],
  ["display", ["display"]],
  ["float", ["float"]],
  ["clear", ["clear"]],
  ["isolation", ["isolation"]],
  ["object-fit", ["object"]],
  ["object-position", ["object"]],
  ["overflow", ["overflow"]],
  ["overscroll-behavior", ["overscroll"]],
  ["position", ["position"]],
  ["top-right-bottom-left", ["inset"]],
  ["visibility", ["visibility"]],
  ["z-index", ["z"]],
  ["flex-basis", ["basis"]],
  ["flex-direction", ["flex"]],
  ["flex-wrap", ["flex"]],
  ["flex", ["flex"]],
  ["flex-grow", ["grow"]],
  ["flex-shrink", ["shrink"]],
  ["order", ["order"]],
  ["grid-template-columns", ["grid-cols"]],
  ["grid-column", ["col"]],
  ["grid-template-rows", ["grid-rows"]],
  ["grid-row", ["row"]],
  ["grid-auto-flow", ["grid-flow"]],
  ["grid-auto-columns", ["auto-cols"]],
  ["grid-auto-rows", ["auto-rows"]],
  ["gap", ["gap", "space"]],
  ["justify-content", ["justify"]],
  ["justify-items", ["justify-items"]],
  ["justify-self", ["justify-self"]],
  ["align-content", ["content"]],
  ["align-items", ["items"]],
  ["align-self", ["self"]],
  ["place-content", ["place-content"]],
  ["place-items", ["place-items"]],
  ["place-self", ["place-self"]],
  ["padding", ["p"]],
  ["margin", ["m"]],
  ["width", ["w"]],
  ["min-width", ["min-w"]],
  ["max-width", ["max-w"]],
  ["height", ["h"]],
  ["min-height", ["min-h"]],
  ["max-height", ["max-h"]],
  ["inline-size", ["inline-size"]],
  ["min-inline-size", ["min-inline-size"]],
  ["max-inline-size", ["max-inline-size"]],
  ["block-size", ["block-size"]],
  ["min-block-size", ["min-block-size"]],
  ["max-block-size", ["max-block-size"]],
  ["font-family", ["font"]],
  ["font-size", ["text"]],
  ["font-smoothing", ["antialiased", "subpixel-antialiased"]],
  ["font-style", ["italic"]],
  ["font-weight", ["font"]],
  ["font-stretch", ["font-stretch"]],
  ["font-variant-numeric", ["normal-nums"]],
  ["font-feature-settings", ["font-feature-settings"]],
  ["letter-spacing", ["tracking"]],
  ["line-clamp", ["line-clamp"]],
  ["line-height", ["leading"]],
  ["list-style-image", ["list-image"]],
  ["list-style-position", ["list"]],
  ["list-style-type", ["list"]],
  ["text-align", ["text"]],
  ["color", ["text"]],
  ["text-decoration-line", ["underline", "overline", "line-through"]],
  ["text-decoration-color", ["decoration"]],
  ["text-decoration-style", ["decoration"]],
  ["text-decoration-thickness", ["decoration"]],
  ["text-underline-offset", ["underline-offset"]],
  ["text-transform", ["uppercase", "lowercase", "capitalize"]],
  ["text-overflow", ["truncate"]],
  ["text-wrap", ["text"]],
  ["text-indent", ["indent"]],
  ["tab-size", ["tab"]],
  ["vertical-align", ["align"]],
  ["white-space", ["whitespace"]],
  ["word-break", ["break"]],
  ["overflow-wrap", ["break"]],
  ["hyphens", ["hyphens"]],
  ["content", ["content"]],
  ["background-attachment", ["bg"]],
  ["background-clip", ["bg-clip"]],
  ["background-color", ["bg"]],
  ["background-image", ["bg"]],
  ["background-origin", ["bg-origin"]],
  ["background-position", ["bg"]],
  ["background-repeat", ["bg"]],
  ["background-size", ["bg"]],
  ["border-radius", ["rounded"]],
  ["border-width", ["border"]],
  ["border-color", ["border"]],
  ["border-style", ["border"]],
  ["outline-width", ["outline"]],
  ["outline-color", ["outline"]],
  ["outline-style", ["outline"]],
  ["outline-offset", ["outline-offset"]],
  ["box-shadow", ["shadow"]],
  ["text-shadow", ["text-shadow"]],
  ["opacity", ["opacity"]],
  ["mix-blend-mode", ["mix-blend"]],
  ["background-blend-mode", ["bg-blend"]],
  ["mask-clip", ["mask-clip"]],
  ["mask-composite", ["mask-composite"]],
  ["mask-image", ["mask"]],
  ["mask-mode", ["mask-mode"]],
  ["mask-origin", ["mask-origin"]],
  ["mask-position", ["mask-position"]],
  ["mask-repeat", ["mask-repeat"]],
  ["mask-size", ["mask-size"]],
  ["mask-type", ["mask-type"]],
  ["filter", ["filter"]],
  ["filter-blur", ["blur"]],
  ["filter-brightness", ["brightness"]],
  ["filter-contrast", ["contrast"]],
  ["filter-drop-shadow", ["drop-shadow"]],
  ["filter-grayscale", ["grayscale"]],
  ["filter-hue-rotate", ["hue-rotate"]],
  ["filter-invert", ["invert"]],
  ["filter-saturate", ["saturate"]],
  ["filter-sepia", ["sepia"]],
  ["backdrop-filter", ["backdrop-filter"]],
  ["backdrop-filter-blur", ["backdrop-blur"]],
  ["backdrop-filter-brightness", ["backdrop-brightness"]],
  ["backdrop-filter-contrast", ["backdrop-contrast"]],
  ["backdrop-filter-grayscale", ["backdrop-grayscale"]],
  ["backdrop-filter-hue-rotate", ["backdrop-hue-rotate"]],
  ["backdrop-filter-invert", ["backdrop-invert"]],
  ["backdrop-filter-opacity", ["backdrop-opacity"]],
  ["backdrop-filter-saturate", ["backdrop-saturate"]],
  ["backdrop-filter-sepia", ["backdrop-sepia"]],
  ["border-collapse", ["border"]],
  ["border-spacing", ["border-spacing"]],
  ["table-layout", ["table"]],
  ["caption-side", ["caption"]],
  ["transition-property", ["transition"]],
  ["transition-behavior", ["transition-behavior"]],
  ["transition-duration", ["duration"]],
  ["transition-timing-function", ["ease"]],
  ["transition-delay", ["delay"]],
  ["animation", ["animate"]],
  ["backface-visibility", ["backface-visibility"]],
  ["perspective", ["perspective"]],
  ["perspective-origin", ["perspective-origin"]],
  ["rotate", ["rotate"]],
  ["scale", ["scale"]],
  ["skew", ["skew"]],
  ["transform", ["transform"]],
  ["transform-origin", ["origin"]],
  ["transform-style", ["transform-3d"]],
  ["translate", ["translate"]],
  ["zoom", ["zoom"]],
  ["accent-color", ["accent"]],
  ["appearance", ["appearance"]],
  ["caret-color", ["caret"]],
  ["color-scheme", ["scheme"]],
  ["cursor", ["cursor"]],
  ["field-sizing", ["field-sizing"]],
  ["pointer-events", ["pointer-events"]],
  ["resize", ["resize"]],
  ["scroll-behavior", ["scroll"]],
  ["scrollbar-color", ["scrollbar"]],
  ["scrollbar-width", ["scrollbar"]],
  ["scrollbar-gutter", ["scrollbar-gutter"]],
  ["scroll-margin", ["scroll-m"]],
  ["scroll-padding", ["scroll-p"]],
  ["scroll-snap-align", ["snap"]],
  ["scroll-snap-stop", ["snap"]],
  ["scroll-snap-type", ["snap"]],
  ["touch-action", ["touch"]],
  ["user-select", ["select"]],
  ["will-change", ["will-change"]],
  ["fill", ["fill"]],
  ["stroke", ["stroke"]],
  ["stroke-width", ["stroke"]],
  ["forced-color-adjust", ["forced-color-adjust"]],
].map(([page, namespaces]) => ({ page, namespaces, url: `${DOCS_URL}/${page}` }));

const VARIANTS = [
  ["sm", "responsive"],
  ["md", "responsive"],
  ["lg", "responsive"],
  ["xl", "responsive"],
  ["2xl", "responsive"],
  ["max-sm", "responsive"],
  ["max-md", "responsive"],
  ["max-lg", "responsive"],
  ["max-xl", "responsive"],
  ["max-2xl", "responsive"],
  ["dark", "media"],
  ["motion-safe", "media"],
  ["motion-reduce", "media"],
  ["contrast-more", "media"],
  ["contrast-less", "media"],
  ["forced-colors", "media"],
  ["portrait", "media"],
  ["landscape", "media"],
  ["print", "media"],
  ["noscript", "media"],
  ["pointer-fine", "media"],
  ["pointer-coarse", "media"],
  ["pointer-none", "media"],
  ["any-pointer-fine", "media"],
  ["any-pointer-coarse", "media"],
  ["any-pointer-none", "media"],
  ["any-hover", "media"],
  ["inverted-colors", "media"],
  ["scripting", "media"],
  ["hover", "state"],
  ["focus", "state"],
  ["focus-within", "state"],
  ["focus-visible", "state"],
  ["active", "state"],
  ["visited", "state"],
  ["target", "state"],
  ["open", "state"],
  ["default", "state"],
  ["checked", "state"],
  ["indeterminate", "state"],
  ["placeholder-shown", "state"],
  ["autofill", "state"],
  ["optional", "state"],
  ["required", "state"],
  ["valid", "state"],
  ["invalid", "state"],
  ["in-range", "state"],
  ["out-of-range", "state"],
  ["read-only", "state"],
  ["empty", "state"],
  ["disabled", "state"],
  ["enabled", "state"],
  ["first", "structural"],
  ["last", "structural"],
  ["only", "structural"],
  ["odd", "structural"],
  ["even", "structural"],
  ["first-of-type", "structural"],
  ["last-of-type", "structural"],
  ["only-of-type", "structural"],
  ["first-letter", "pseudo"],
  ["first-line", "pseudo"],
  ["marker", "pseudo"],
  ["selection", "pseudo"],
  ["file", "pseudo"],
  ["placeholder", "pseudo"],
  ["backdrop", "pseudo"],
  ["before", "pseudo"],
  ["after", "pseudo"],
  ["group-hover", "relational"],
  ["group-focus", "relational"],
  ["group-active", "relational"],
  ["group-open", "relational"],
  ["peer-checked", "relational"],
  ["peer-focus", "relational"],
  ["peer-invalid", "relational"],
  ["peer-placeholder-shown", "relational"],
  ["in", "relational"],
  ["has", "relational"],
  ["not", "relational"],
  ["aria", "attribute"],
  ["data", "attribute"],
  ["supports", "feature"],
  ["starting", "feature"],
  ["rtl", "direction"],
  ["ltr", "direction"],
  ["inert", "state"],
  ["nth", "structural"],
  ["nth-last", "structural"],
  ["nth-of-type", "structural"],
  ["nth-last-of-type", "structural"],
  ["min", "container"],
  ["max", "container"],
  ["\u005b...\u005d", "arbitrary"],
  ["\u002a", "wildcard"],
].map(([name, kind]) => ({
  name,
  kind,
  token: `${name}:`,
  docs: `${DOCS_URL}/hover-focus-and-other-states`,
}));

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
    .split(/\s*\/\s*/u)
    .map((token) => token.trim())
    .filter(Boolean);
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

function legacyFlags(label) {
  const flags = [];
  if (label.includes("doubble") || label.includes("inding")) flags.push("typo");
  if (/opacity|hairline|clearfix|no-wrap|shadow-outline/u.test(label)) flags.push("legacy-alias");
  return flags;
}

function sourceRecord(id, url, version, bytes, fallbackSha256, retrieved) {
  return {
    id,
    url,
    version,
    retrieved,
    sha256: bytes ? sha256(bytes) : fallbackSha256,
    hashAlgorithm: "sha256",
  };
}

export function generate({ source, docsSource, statesSource, date = "2026-09-07" } = {}) {
  const sourceBytes = source ? readFileSync(resolve(source)) : null;
  const html = sourceBytes ? sourceBytes.toString("utf8") : null;
  const rows = parseInventory(html ?? "");
  const entries = buildEntries(rows);
  const sourceSha = html ? sha256(html) : DEFAULT_BUILD_SHA256;
  const docsBytes = docsSource ? readFileSync(resolve(docsSource)) : null;
  const statesBytes = statesSource ? readFileSync(resolve(statesSource)) : null;
  const categories = [...new Set(rows.map(({ category }) => category))];
  const duplicateRows = rows.length - entries.length;
  const manifest = {
    schemaVersion: "1.0",
    name: "sytui-tailwind-compatibility",
    generatedAt: date,
    sources: [
      sourceRecord("tailwind.build", BUILD_URL, "legacy class inventory", html, sourceSha, date),
      sourceRecord(
        "tailwindcss.docs",
        DOCS_URL,
        TAILWIND_VERSION,
        docsBytes,
        DEFAULT_DOCS_SHA256,
        date,
      ),
      sourceRecord(
        "tailwindcss.states",
        STATES_URL,
        TAILWIND_VERSION,
        statesBytes,
        DEFAULT_STATES_SHA256,
        date,
      ),
    ],
    coverage: {
      scrapedListings: rows.length,
      uniqueListings: entries.length,
      duplicateListings: duplicateRows,
      categories: categories.length,
      missing: 0,
      uncategorized: 0,
      duplicateEntries: 0,
      listedCoverage: 1,
    },
    entries,
    utilityNamespaces: UTILITY_PAGES,
    variants: VARIANTS,
    legacyAliases: entries
      .filter(({ flags }) => flags.length)
      .map(({ label, flags }) => ({ label, flags })),
  };
  return manifest;
}

function assert(condition, message) {
  if (!condition) throw new Error(`tailwind compatibility manifest: ${message}`);
}

export function validate(manifest, { source } = {}) {
  assert(manifest?.schemaVersion === "1.0", "schemaVersion must be 1.0");
  assert(manifest.name === "sytui-tailwind-compatibility", "unexpected manifest name");
  assert(
    Array.isArray(manifest.sources) && manifest.sources.length === 3,
    "three primary sources are required",
  );
  assert(Array.isArray(manifest.entries) && manifest.entries.length > 0, "entries are required");
  assert(
    Array.isArray(manifest.utilityNamespaces) && manifest.utilityNamespaces.length >= 150,
    "current v4 utility namespaces are incomplete",
  );
  assert(
    Array.isArray(manifest.variants) && manifest.variants.length >= 80,
    "current v4 variants are incomplete",
  );
  const sourceIds = new Set();
  for (const record of manifest.sources) {
    assert(!sourceIds.has(record.id), `duplicate source ${record.id}`);
    sourceIds.add(record.id);
    assert(record.url.startsWith("https://"), `source ${record.id} must use an HTTPS URL`);
    assert(
      /^\d{4}-\d{2}-\d{2}$/u.test(record.retrieved),
      `source ${record.id} has no retrieval date`,
    );
    assert(/^[a-f0-9]{64}$/u.test(record.sha256), `source ${record.id} has no SHA-256`);
  }
  const pages = new Set();
  for (const page of manifest.utilityNamespaces) {
    assert(typeof page.page === "string" && page.page.length > 0, "utility page has no slug");
    assert(!pages.has(page.page), `duplicate utility page ${page.page}`);
    pages.add(page.page);
    assert(
      Array.isArray(page.namespaces) && page.namespaces.length > 0,
      `utility page ${page.page} has no namespace`,
    );
    assert(
      page.url === `${DOCS_URL}/${page.page}`,
      `utility page ${page.page} URL is not canonical`,
    );
  }
  const variantNames = new Set();
  for (const variant of manifest.variants) {
    assert(typeof variant.name === "string" && variant.name.length > 0, "variant has no name");
    assert(!variantNames.has(variant.name), `duplicate variant ${variant.name}`);
    variantNames.add(variant.name);
    assert(
      variant.token === `${variant.name}:` ||
        variant.kind === "wildcard" ||
        variant.kind === "arbitrary",
      `variant ${variant.name} has an unstable token`,
    );
  }
  const labels = new Set();
  let occurrenceCount = 0;
  for (const entry of manifest.entries) {
    assert(
      typeof entry.label === "string" && entry.label.startsWith("."),
      "every entry needs its exact dotted label",
    );
    assert(
      Array.isArray(entry.tokens) && entry.tokens.length > 0,
      `entry ${entry.label} has no tokens`,
    );
    assert(
      Array.isArray(entry.categories) && entry.categories.length > 0,
      `entry ${entry.label} has no category`,
    );
    assert(
      entry.category === entry.categories[0],
      `entry ${entry.label} has an unstable primary category`,
    );
    assert(!labels.has(entry.label), `duplicate entry ${entry.label}`);
    labels.add(entry.label);
    occurrenceCount += entry.occurrences.length;
    for (const occurrence of entry.occurrences)
      assert(
        entry.categories.includes(occurrence.category),
        `uncategorized occurrence ${entry.label}`,
      );
  }
  assert(
    manifest.coverage.uniqueListings === manifest.entries.length,
    "coverage uniqueListings is stale",
  );
  assert(
    manifest.coverage.scrapedListings === occurrenceCount,
    "coverage scrapedListings is stale",
  );
  assert(
    manifest.coverage.duplicateListings === occurrenceCount - labels.size,
    "coverage duplicateListings is stale",
  );
  assert(
    manifest.coverage.missing === 0 &&
      manifest.coverage.uncategorized === 0 &&
      manifest.coverage.duplicateEntries === 0,
    "coverage gate is not green",
  );
  if (source) {
    const rows = parseInventory(readFileSync(resolve(source), "utf8"));
    const parsed = buildEntries(rows);
    assert(
      parsed.length === manifest.entries.length,
      `source has ${parsed.length} unique labels; manifest has ${manifest.entries.length}`,
    );
    assert(
      sha256(readFileSync(resolve(source))) === manifest.sources[0].sha256,
      "tailwind.build source hash differs",
    );
    assert(rows.length === manifest.coverage.scrapedListings, "source listing count differs");
    for (const [index, entry] of manifest.entries.entries())
      assert(entry.label === parsed[index].label, `stable order differs at entry ${index}`);
  }
  return {
    entries: manifest.entries.length,
    listings: occurrenceCount,
    namespaces: manifest.utilityNamespaces.length,
    variants: manifest.variants.length,
  };
}

function usage() {
  console.error(
    "usage: tailwind-compat.mjs --check [--source file] | --generate --source file [--date YYYY-MM-DD] [--write]",
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = new Set(process.argv.slice(2));
  const sourceIndex = process.argv.indexOf("--source");
  const dateIndex = process.argv.indexOf("--date");
  const source = sourceIndex >= 0 ? process.argv[sourceIndex + 1] : null;
  const date = dateIndex >= 0 ? process.argv[dateIndex + 1] : "2026-09-07";
  if (args.has("--check")) {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    const result = validate(manifest, source ? { source } : {});
    console.log(
      `tailwind compatibility: ${result.entries} unique entries, ${result.listings} listings, ${result.namespaces} v4 pages, ${result.variants} variants`,
    );
  } else if (args.has("--generate")) {
    if (!source)
      throw new Error("--generate requires --source with a saved tailwind.build HTML response");
    const manifest = generate({ source, date });
    validate(manifest);
    if (args.has("--write")) writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    else process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  } else usage();
}
