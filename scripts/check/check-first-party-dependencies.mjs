#!/usr/bin/env node

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve, sep } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const NPM_SECTIONS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];

function readJson(path, description) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `cannot read ${description}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

export function readNpmWorkspaceManifests(root = ROOT) {
  const rootManifest = readJson(resolve(root, "package.json"), "root package.json");
  const workspaces = Array.isArray(rootManifest.workspaces)
    ? rootManifest.workspaces
    : rootManifest.workspaces?.packages;
  if (!Array.isArray(workspaces)) throw new Error("root package.json must declare workspaces");

  const directories = new Set([resolve(root)]);
  for (const workspace of workspaces) {
    if (typeof workspace !== "string") throw new Error("npm workspace entries must be strings");
    if (workspace.endsWith("/*")) {
      const parent = resolve(root, workspace.slice(0, -2));
      if (!existsSync(parent))
        throw new Error(`npm workspace directory does not exist: ${workspace}`);
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory()) directories.add(resolve(parent, entry.name));
      }
    } else {
      if (workspace.includes("*"))
        throw new Error(`unsupported npm workspace pattern: ${workspace}`);
      directories.add(resolve(root, workspace));
    }
  }

  const manifests = [...directories]
    .map((directory) => resolve(directory, "package.json"))
    .filter(existsSync)
    .map((path) => readJson(path, path));
  const names = new Set();
  for (const manifest of manifests) {
    if (typeof manifest.name !== "string" || manifest.name.length === 0) {
      throw new Error("every root/workspace package.json must have a package name");
    }
    if (names.has(manifest.name))
      throw new Error(`duplicate npm workspace package name: ${manifest.name}`);
    names.add(manifest.name);
  }
  return manifests;
}

function npmAliasTarget(specifier) {
  if (typeof specifier !== "string" || !specifier.startsWith("npm:")) return undefined;
  const packageSpec = specifier.slice(4);
  if (!packageSpec.startsWith("@")) return packageSpec.split("@", 1)[0];
  const scopeEnd = packageSpec.indexOf("/");
  if (scopeEnd < 0) return undefined;
  const versionStart = packageSpec.indexOf("@", scopeEnd + 1);
  return versionStart < 0 ? packageSpec : packageSpec.slice(0, versionStart);
}

export function npmDependencyGraph(manifests) {
  const firstParty = new Set(manifests.map(({ name }) => name));
  return Object.fromEntries(
    manifests
      .map((manifest) => {
        const dependencies = new Set();
        for (const section of NPM_SECTIONS) {
          for (const [name, specifier] of Object.entries(manifest[section] ?? {})) {
            const target = npmAliasTarget(specifier) ?? name;
            if (firstParty.has(target)) dependencies.add(target);
          }
        }
        return [
          manifest.name,
          [...dependencies].toSorted((left, right) => left.localeCompare(right)),
        ];
      })
      .toSorted(([left], [right]) => left.localeCompare(right)),
  );
}

export function rustDependencyGraph(metadata, root = ROOT) {
  if (!Array.isArray(metadata.workspace_members) || !Array.isArray(metadata.packages)) {
    throw new Error("Cargo metadata must include packages and workspace_members");
  }
  const members = new Set(metadata.workspace_members);
  const packages = metadata.packages.filter(({ id }) => members.has(id));
  if (packages.length !== members.size)
    throw new Error("Cargo metadata omitted a workspace member");

  const packageDirectories = new Map();
  for (const { id, name, manifest_path: manifestPath } of packages) {
    if (typeof id !== "string" || typeof name !== "string" || typeof manifestPath !== "string") {
      throw new Error("Cargo workspace package metadata is malformed");
    }
    const directory = resolve(root, dirname(manifestPath));
    if (packageDirectories.has(directory))
      throw new Error(`duplicate Cargo workspace package path: ${directory}`);
    packageDirectories.set(directory, name);
  }

  return Object.fromEntries(
    packages
      .map((pkg) => {
        if (!Array.isArray(pkg.dependencies))
          throw new Error(`Cargo dependencies are malformed: ${pkg.name}`);
        const dependencies = new Set();
        for (const dependency of pkg.dependencies) {
          if (typeof dependency.path !== "string") continue;
          const target = packageDirectories.get(resolve(root, dependency.path));
          if (target !== undefined) dependencies.add(target);
        }
        return [pkg.name, [...dependencies].toSorted((left, right) => left.localeCompare(right))];
      })
      .toSorted(([left], [right]) => left.localeCompare(right)),
  );
}

export function assertDependencyEdges(ecosystem, actual, allowed) {
  if (
    actual === null ||
    typeof actual !== "object" ||
    allowed === null ||
    typeof allowed !== "object"
  ) {
    throw new Error(`${ecosystem} dependency graph and policy must be objects`);
  }
  const problems = [];
  const sources = new Set([...Object.keys(actual), ...Object.keys(allowed)]);
  for (const source of [...sources].toSorted((left, right) => left.localeCompare(right))) {
    if (!Object.hasOwn(allowed, source)) {
      problems.push(`unlisted first-party package: ${source}`);
      continue;
    }
    if (!Object.hasOwn(actual, source)) {
      problems.push(`stale policy package: ${source}`);
      continue;
    }
    if (!Array.isArray(allowed[source]))
      throw new Error(`${ecosystem} policy edges must be arrays: ${source}`);
    const current = new Set(actual[source]);
    const permitted = new Set(allowed[source]);
    for (const target of [...current].toSorted((left, right) => left.localeCompare(right))) {
      if (!permitted.has(target)) problems.push(`disallowed edge: ${source} -> ${target}`);
    }
    for (const target of [...permitted].toSorted((left, right) => left.localeCompare(right))) {
      if (!current.has(target)) problems.push(`stale policy edge: ${source} -> ${target}`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `${ecosystem} first-party dependency policy mismatch:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }
}

const AREA_SOURCE_PATTERN = /\.(?:ts|tsx|mts|cts)$/u;
const FACADE = "facade";

function* walkSources(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) yield* walkSources(path);
    else if (AREA_SOURCE_PATTERN.test(entry.name)) yield path;
  }
}

function relativeSpecifiers(source, file) {
  const specifiers = [];
  const collect = (node) => {
    if (typeof node?.source?.value === "string") specifiers.push(node.source.value);
  };
  // Loaded on first area scan: release fixtures copy this script without node_modules.
  const { parseSync, Visitor } = createRequire(import.meta.url)("oxc-parser");
  const { program, errors } = parseSync(file, source);
  const fatal = errors[0];
  if (fatal !== undefined) throw new Error(`cannot parse ${file}: ${fatal.message}`);
  new Visitor({
    ImportDeclaration: collect,
    ExportAllDeclaration: collect,
    ExportNamedDeclaration: collect,
    ImportExpression: collect,
    TSImportType: collect,
  }).visit(program);
  return specifiers.filter((specifier) => specifier.startsWith("."));
}

/**
 * Edges between the area directories of `packages/sytui/src`, from relative
 * imports. Files outside every area are the root facade; areas must not
 * import it, so it appears as the `facade` target.
 */
export function areaDependencyGraph(areas, sourceRoot) {
  const roots = new Map(areas.map((area) => [area, resolve(sourceRoot, area)]));
  const areaOf = (path) =>
    areas.find((area) => path === roots.get(area) || path.startsWith(`${roots.get(area)}${sep}`));
  const edges = new Map(areas.map((area) => [area, new Set()]));
  for (const area of areas) {
    for (const file of walkSources(roots.get(area))) {
      for (const specifier of relativeSpecifiers(readFileSync(file, "utf8"), file)) {
        const target = areaOf(resolve(dirname(file), specifier)) ?? FACADE;
        if (target !== area) edges.get(area).add(target);
      }
    }
  }
  return Object.fromEntries(
    areas.map((area) => [area, [...edges.get(area)].toSorted((a, b) => a.localeCompare(b))]),
  );
}

function cargoMetadata(root, spawn) {
  const result = spawn(
    process.platform === "win32" ? "cargo.exe" : "cargo",
    ["metadata", "--no-deps", "--format-version", "1", "--locked"],
    {
      cwd: root,
      encoding: "utf8",
      shell: false,
      windowsHide: true,
    },
  );
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    const detail = typeof result.stderr === "string" ? result.stderr.trim() : "";
    throw new Error(detail || `cargo metadata failed with status ${String(result.status)}`);
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(
      `cargo metadata returned invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

/** The area table of `docs/architecture.md` as `{ area: [allowed areas] }`. */
export function documentedAreaRules(markdown) {
  const start = markdown.indexOf("## Area layer rules");
  if (start === -1) throw new Error("docs/architecture.md has no 'Area layer rules' section");
  const rest = markdown.slice(start + 1);
  const end = rest.indexOf("\n## ");
  const rules = {};
  for (const line of rest.slice(0, end === -1 ? undefined : end).split("\n")) {
    const row = /^\|\s*`(\w+)`\s*\|(.*)\|\s*$/u.exec(line);
    if (row === null) continue;
    rules[row[1]] = [...row[2].matchAll(/`(\w+)`/gu)].map((match) => match[1]);
  }
  return rules;
}

const canonicalRules = (rules) =>
  JSON.stringify(
    Object.keys(rules)
      .toSorted()
      .map((area) => [area, rules[area].toSorted()]),
  );

export function assertDocumentedAreaRules(documented, policy) {
  if (canonicalRules(documented) !== canonicalRules(policy)) {
    throw new Error(
      "docs/architecture.md area layer rules differ from scripts/check/dependency-edges.json:\n" +
        `  documented: ${canonicalRules(documented)}\n  policy:     ${canonicalRules(policy)}`,
    );
  }
}

export function checkDependencyEdges({ root = ROOT, spawn = spawnSync } = {}) {
  const policy = readJson(
    resolve(root, "scripts/check/dependency-edges.json"),
    "dependency policy",
  );
  assertDependencyEdges("npm", npmDependencyGraph(readNpmWorkspaceManifests(root)), policy.npm);
  assertDependencyEdges("Rust", rustDependencyGraph(cargoMetadata(root, spawn), root), policy.rust);
  assertDependencyEdges(
    "area",
    areaDependencyGraph(Object.keys(policy.areas), resolve(root, "packages/sytui/src")),
    policy.areas,
  );
  assertDocumentedAreaRules(
    documentedAreaRules(readFileSync(resolve(root, "docs/architecture.md"), "utf8")),
    policy.areas,
  );
  console.log(
    "First-party npm, Rust and sytui area dependency edges match scripts/check/dependency-edges.json.",
  );
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  checkDependencyEdges();
}
