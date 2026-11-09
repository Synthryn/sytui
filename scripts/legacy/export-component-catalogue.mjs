#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { validateRevisionUpdate } from "./component-catalogue-revision.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const outputPath = resolve(repositoryRoot, "spec/sytui/component-catalogue.json");
const mode = process.argv[2] ?? "--write";
const requestedRevision = process.argv[3];
const COMPONENT_KEYS = [
  "aliases",
  "dataAttributes",
  "description",
  "events",
  "examples",
  "group",
  "name",
  "parts",
  "props",
  "recipes",
  "semantics",
  "states",
];
const EXAMPLE_KEYS = ["id", "props", "source", "title"];
const RECIPE_KEYS = ["default", "precedence"];

if (mode !== "--write" && mode !== "--check") {
  throw new Error("use --write or --check");
}
if (requestedRevision !== undefined && !/^\d+\.\d+$/u.test(requestedRevision)) {
  throw new Error("component catalogue revision must be major.minor");
}

const existing = existsSync(outputPath) ? readJson(outputPath) : undefined;
const revision = requestedRevision ?? existing?.revision ?? "0.24";
const exported = exportDefinitions();
const manifest = buildManifest(exported, revision);

if (mode === "--check") {
  const current = readFileSync(outputPath, "utf8");
  const expected = renderManifest(manifest);
  if (current !== expected) {
    throw new Error(
      "component catalogue spec is stale; run node scripts/legacy/export-component-catalogue.mjs --write",
    );
  }
} else {
  if (existing !== undefined) {
    const contentChanged =
      JSON.stringify(existing.components) !== JSON.stringify(manifest.components);
    validateRevisionUpdate(existing.revision, requestedRevision, contentChanged);
  }
  writeFileSync(outputPath, renderManifest(manifest), "utf8");
}

process.stdout.write(`component catalogue spec is ${mode === "--check" ? "clean" : "updated"}\n`);

function exportDefinitions() {
  const modulePath = pathToFileURL(
    resolve(repositoryRoot, "packages/sytui-ui/src/catalogue/definitions.ts"),
  ).href;
  const source = `
    import { DEFINITIONS } from ${JSON.stringify(modulePath)};
    const value = DEFINITIONS.map(({ name, aliases, description, examples, group, props, states, contract }) => ({
      name,
      aliases: [...(aliases ?? [])],
      group,
      description,
      props: [...props],
      states: [...states],
      parts: [...contract.parts],
      dataAttributes: [...contract.dataAttributes],
      events: [...contract.events],
      semantics: [...contract.semantics],
      recipes: {
        default: contract.defaultRecipe,
        precedence: [...contract.recipePrecedence],
      },
      examples: examples.map(({ id, props, source, title }) => ({ id, props, source, title })),
    }));
    process.stdout.write(JSON.stringify(value));
  `;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--eval", source], {
    cwd: repositoryRoot,
    encoding: "utf8",
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`unable to export TypeScript catalogue definitions: ${result.stderr}`);
  }
  return JSON.parse(result.stdout);
}

function buildManifest(components, manifestRevision) {
  validateComponents(components);
  const canonicalComponents = [...components].toSorted((left, right) =>
    compare(left.name, right.name),
  );
  const artifact = {
    contractId: "sytui.component-catalogue",
    revision: manifestRevision,
    hashAlgorithm: "sha256",
    digestScope: "canonical-json-with-hash-omitted",
    components: canonicalComponents,
  };
  const hash = sha256(JSON.stringify(artifact));
  return {
    contractId: artifact.contractId,
    revision: artifact.revision,
    hashAlgorithm: artifact.hashAlgorithm,
    digestScope: artifact.digestScope,
    hash,
    components: artifact.components,
  };
}

function renderManifest(artifact) {
  const directory = mkdtempSync(join(tmpdir(), "sytui-component-catalogue-"));
  const path = join(directory, "component-catalogue.json");
  try {
    writeFileSync(path, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
    const require = createRequire(import.meta.url);
    const formatter = resolve(dirname(require.resolve("oxfmt/package.json")), "bin/oxfmt");
    const result = spawnSync(
      process.execPath,
      [formatter, "--config", resolve(repositoryRoot, ".oxfmtrc.json"), "--write", path],
      { encoding: "utf8" },
    );
    if (result.error !== undefined || result.status !== 0) {
      throw new Error("unable to format component catalogue spec", { cause: result.error });
    }
    return readFileSync(path, "utf8");
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function validateComponents(components) {
  if (!Array.isArray(components) || components.length === 0) {
    throw new Error("component catalogue must contain components");
  }
  const names = new Set();
  const aliases = new Set();
  for (const component of components) {
    assertExactKeys(component, COMPONENT_KEYS, "component");
    if (
      !isRecord(component) ||
      typeof component.name !== "string" ||
      component.name.length === 0 ||
      names.has(component.name) ||
      !Array.isArray(component.aliases) ||
      !Array.isArray(component.props) ||
      !Array.isArray(component.states) ||
      !Array.isArray(component.parts) ||
      !Array.isArray(component.dataAttributes) ||
      !Array.isArray(component.events) ||
      !Array.isArray(component.semantics) ||
      !isRecord(component.recipes) ||
      typeof component.description !== "string" ||
      !Array.isArray(component.examples) ||
      !isStringArray(component.props) ||
      !isStringArray(component.states) ||
      !isStringArray(component.parts) ||
      !isStringArray(component.dataAttributes) ||
      !isStringArray(component.events) ||
      !isStringArray(component.semantics) ||
      !isRecipe(component.recipes) ||
      !component.examples.every(isExample)
    ) {
      throw new Error("component catalogue metadata is malformed or duplicated");
    }
    names.add(component.name);
  }
  for (const component of components) {
    for (const alias of component.aliases) {
      if (
        typeof alias !== "string" ||
        alias.length === 0 ||
        names.has(alias) ||
        aliases.has(alias)
      ) {
        throw new Error(`component catalogue aliases are malformed or duplicated: ${alias}`);
      }
      aliases.add(alias);
    }
  }
}

function isExample(value) {
  return (
    isRecord(value) &&
    hasExactKeys(value, EXAMPLE_KEYS) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.source === "string" &&
    isJsonRecord(value.props)
  );
}

function isRecipe(value) {
  return (
    isRecord(value) &&
    hasExactKeys(value, RECIPE_KEYS) &&
    (value.default === null || typeof value.default === "string") &&
    isStringArray(value.precedence)
  );
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    throw new Error(`component catalogue spec is invalid JSON: ${cause.message}`, { cause });
  }
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function compare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value) {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string" && entry.length > 0)
  );
}

function isJsonRecord(value) {
  return isRecord(value) && isJsonValue(value, 0, { count: 0 });
}

function isJsonValue(value, depth, budget) {
  if (depth > 8 || budget.count++ > 4096) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.length <= 256 && value.every((entry) => isJsonValue(entry, depth + 1, budget));
  }
  if (!isRecord(value)) return false;
  const keys = Object.keys(value);
  return keys.length <= 256 && keys.every((key) => isJsonValue(value[key], depth + 1, budget));
}

function assertExactKeys(value, expected, label) {
  if (!hasExactKeys(value, expected)) throw new Error(`${label} contains unknown fields`);
}

function hasExactKeys(value, expected) {
  if (!isRecord(value)) return false;
  const actual = Object.keys(value).toSorted(compare);
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === [...expected].toSorted(compare)[index])
  );
}
