#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = resolve(repositoryRoot, "spec/sytui/component-catalogue.json");
const mode = process.argv[2] ?? "--write";
const requestedRevision = process.argv[3];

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
      "component catalogue spec is stale; run node scripts/export-component-catalogue.mjs --write",
    );
  }
} else {
  if (
    existing !== undefined &&
    existing.hash !== manifest.hash &&
    requestedRevision === undefined
  ) {
    throw new Error(
      `component catalogue metadata changed from revision ${existing.revision}; pass --write ${nextRevision(existing.revision)}`,
    );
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
    const value = DEFINITIONS.map(({ name, aliases, group, props, states, contract }) => ({
      name,
      aliases: [...(aliases ?? [])],
      group,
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
  const canonical = JSON.stringify({ components: canonicalComponents, revision: manifestRevision });
  return {
    contractId: "sytui.component-catalogue",
    revision: manifestRevision,
    hashAlgorithm: "sha256",
    digestScope: "canonical-json-with-hash-omitted",
    hash: sha256(canonical),
    components: canonicalComponents,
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
      !isRecord(component.recipes)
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

function nextRevision(currentRevision) {
  const [, minor] = currentRevision.match(/^(\d+)\.(\d+)$/u) ?? [];
  return `${currentRevision.split(".")[0]}.${Number(minor) + 1}`;
}

function compare(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
