import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { assertCleanReleaseSource, runReleaseCheck } from "./release-check.mjs";
import { writeMinimalReleaseFixture } from "./release-check-fixture.mjs";
import {
  assertDependencyEdges,
  npmDependencyGraph,
  readNpmWorkspaceManifests,
  rustDependencyGraph,
} from "./check-first-party-dependencies.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const POLICY = JSON.parse(readFileSync(resolve(ROOT, "scripts/dependency-edges.json"), "utf8"));

function hasCycle(graph) {
  const visiting = new Set();
  const visited = new Set();
  function visit(source) {
    if (visiting.has(source)) return true;
    if (visited.has(source)) return false;
    visiting.add(source);
    for (const target of graph[source] ?? []) {
      if (visit(target)) return true;
    }
    visiting.delete(source);
    visited.add(source);
    return false;
  }
  return Object.keys(graph).some(visit);
}

void test("root and workspace npm manifests match the canonical first-party policy", () => {
  const manifests = readNpmWorkspaceManifests(ROOT);
  const rootManifest = manifests.find(({ name }) => name === "sytui-workspace");
  assert.ok(rootManifest);
  assert.ok(manifests.some(({ name }) => name === "@sytui/spec"));
  assert.match(rootManifest.scripts.check, /npm run check:dependencies/u);
  assert.match(rootManifest.scripts["check:dependencies"], /check-first-party-dependencies/u);
  assertDependencyEdges("npm", npmDependencyGraph(manifests), POLICY.npm);
});

void test("npm aliases to first-party packages remain visible in the graph", () => {
  assert.deepEqual(
    npmDependencyGraph([
      { name: "consumer", dependencies: { "local-ui": "npm:@sytui/ui@0.0.0" } },
      { name: "@sytui/ui", dependencies: {} },
    ]),
    { "@sytui/ui": [], consumer: ["@sytui/ui"] },
  );
});

void test("npm aliases cannot hide a disallowed edge behind an allowed package key", () => {
  const graph = npmDependencyGraph([
    { name: "@sytui/controllers", dependencies: { "@sytui/core": "npm:@sytui/ui@0.0.0" } },
    { name: "@sytui/core", dependencies: {} },
    { name: "@sytui/ui", dependencies: {} },
  ]);
  const allowed = {
    "@sytui/controllers": ["@sytui/core"],
    "@sytui/core": [],
    "@sytui/ui": [],
  };
  assert.deepEqual(graph, {
    "@sytui/controllers": ["@sytui/ui"],
    "@sytui/core": [],
    "@sytui/ui": [],
  });
  assert.throws(
    () => assertDependencyEdges("npm", graph, allowed),
    /disallowed edge: @sytui\/controllers -> @sytui\/ui/u,
  );
});

void test("Cargo metadata paths identify only direct workspace crate dependencies", () => {
  const metadata = {
    workspace_members: ["protocol-id", "engine-id", "other-id"],
    packages: [
      {
        id: "protocol-id",
        name: "sytui-protocol",
        manifest_path: "/repo/crates/sytui-protocol/Cargo.toml",
        dependencies: [],
      },
      {
        id: "engine-id",
        name: "sytui-engine",
        manifest_path: "/repo/crates/sytui-engine/Cargo.toml",
        dependencies: [
          { name: "sytui-protocol", path: "/repo/crates/sytui-protocol" },
          { name: "serde" },
        ],
      },
      {
        id: "other-id",
        name: "fixture-only",
        manifest_path: "/repo/crates/fixture-only/Cargo.toml",
        dependencies: [{ name: "sytui-protocol", path: "/external/sytui-protocol" }],
      },
    ],
  };
  assert.deepEqual(rustDependencyGraph(metadata, "/repo"), {
    "fixture-only": [],
    "sytui-engine": ["sytui-protocol"],
    "sytui-protocol": [],
  });
});

void test("synthetic disallowed npm and Rust edges fail without creating cycles", () => {
  const npm = structuredClone(POLICY.npm);
  npm["@sytui/extension-sdk"].push("@sytui/ui");
  assert.equal(hasCycle(npm), false);
  assert.throws(
    () => assertDependencyEdges("npm", npm, POLICY.npm),
    /disallowed edge: @sytui\/extension-sdk -> @sytui\/ui/u,
  );

  const rust = structuredClone(POLICY.rust);
  rust["sytui-secure-publish"].push("sytui-protocol");
  assert.equal(hasCycle(rust), false);
  assert.throws(
    () => assertDependencyEdges("Rust", rust, POLICY.rust),
    /disallowed edge: sytui-secure-publish -> sytui-protocol/u,
  );
});

void test("private release fails before dry-run success on a dependency policy mismatch", () => {
  const root = writeMinimalReleaseFixture();
  const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-environment-"));
  const source = assertCleanReleaseSource(root);
  const labels = [];
  try {
    assert.throws(
      () =>
        runReleaseCheck({
          root,
          publishDryRun: true,
          temporaryRoot,
          execute(_command, args, commandRoot, label) {
            labels.push(label);
            assert.equal(commandRoot, root);
            assert.equal(assertCleanReleaseSource(commandRoot).revision, source.revision);
            if (label === "check:dependencies") {
              assert.deepEqual(args, ["run", "check:dependencies"]);
              const npm = structuredClone(POLICY.npm);
              npm["@sytui/extension-sdk"].push("@sytui/ui");
              assertDependencyEdges("npm", npm, POLICY.npm);
            }
          },
        }),
      /disallowed edge: @sytui\/extension-sdk -> @sytui\/ui/u,
    );
    assert.deepEqual(labels, ["native provenance", "check:dependencies"]);
  } finally {
    rmSync(root, { force: true, recursive: true });
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
});
