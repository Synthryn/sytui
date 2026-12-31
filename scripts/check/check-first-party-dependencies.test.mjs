import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  areaDependencyGraph,
  assertDependencyEdges,
  assertDocumentedAreaRules,
  documentedAreaRules,
  npmDependencyGraph,
  readNpmWorkspaceManifests,
  rustDependencyGraph,
} from "./check-first-party-dependencies.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const POLICY = JSON.parse(
  readFileSync(resolve(ROOT, "scripts/check/dependency-edges.json"), "utf8"),
);

void test("root and workspace npm manifests match the canonical first-party policy", () => {
  const manifests = readNpmWorkspaceManifests(ROOT);
  const rootManifest = manifests.find(({ name }) => name === "sytui-workspace");
  assert.ok(rootManifest);
  assert.ok(manifests.some(({ name }) => name === "@synthryn/sytui"));
  assert.match(rootManifest.scripts["check:serial"], /pnpm run check:dependencies/u);
  assert.match(rootManifest.scripts["check:dependencies"], /check-first-party-dependencies/u);
  assertDependencyEdges("npm", npmDependencyGraph(manifests), POLICY.npm);
});

void test("sytui area imports match the canonical layering policy", () => {
  assertDependencyEdges(
    "area",
    areaDependencyGraph(Object.keys(POLICY.areas), join(ROOT, "packages/sytui/src")),
    POLICY.areas,
  );
});

void test("area scan sees static, re-export, dynamic and type imports and the facade", () => {
  const source = mkdtempSync(join(tmpdir(), "sytui-areas-"));
  try {
    for (const area of ["core", "host", "react"])
      mkdirSync(join(source, area), { recursive: true });
    writeFileSync(
      join(source, "core/a.ts"),
      'import type { H } from "../host/h.ts";\nexport type X = H;\n',
    );
    writeFileSync(
      join(source, "host/h.ts"),
      'export * from "../core/a.ts";\nexport const load = () => import("./h.ts");\n',
    );
    writeFileSync(
      join(source, "react/r.tsx"),
      'export type T = import("../index.ts").Y;\nimport "./r.tsx";\n',
    );
    writeFileSync(join(source, "index.ts"), "export type Y = 1;\n");
    assert.deepEqual(areaDependencyGraph(["core", "host", "react"], source), {
      core: ["host"],
      host: ["core"],
      react: ["facade"],
    });
  } finally {
    rmSync(source, { force: true, recursive: true });
  }
});

void test("npm aliases to first-party packages remain visible in the graph", () => {
  assert.deepEqual(
    npmDependencyGraph([
      { name: "consumer", dependencies: { "local-ui": "npm:@synthryn/sytui@0.0.0" } },
      { name: "@synthryn/sytui", dependencies: {} },
    ]),
    { consumer: ["@synthryn/sytui"], "@synthryn/sytui": [] },
  );
});

void test("npm aliases cannot hide a disallowed edge behind an allowed package key", () => {
  const graph = npmDependencyGraph([
    {
      name: "@synthryn/sytui",
      dependencies: { "@example/app": "npm:@example/other@0.0.0" },
    },
    { name: "@example/app", dependencies: {} },
    { name: "@example/other", dependencies: {} },
  ]);
  const allowed = {
    "@synthryn/sytui": ["@example/app"],
    "@example/app": [],
    "@example/other": [],
  };
  assert.deepEqual(graph, {
    "@example/app": [],
    "@example/other": [],
    "@synthryn/sytui": ["@example/other"],
  });
  assert.throws(
    () => assertDependencyEdges("npm", graph, allowed),
    /disallowed edge: @synthryn\/sytui -> @example\/other/u,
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
          { name: "sytui-engine", path: "/repo/crates/sytui-engine", kind: "dev" },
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

void test("disallowed npm, area and Rust edges fail even without a cycle", () => {
  const npm = structuredClone(POLICY.npm);
  npm["@synthryn/sytui-showcase"].push("sytui-extra");
  assert.throws(
    () => assertDependencyEdges("npm", npm, POLICY.npm),
    /disallowed edge: @synthryn\/sytui-showcase -> sytui-extra/u,
  );

  const areas = structuredClone(POLICY.areas);
  areas.controllers.push("host");
  assert.throws(
    () => assertDependencyEdges("area", areas, POLICY.areas),
    /disallowed edge: controllers -> host/u,
  );

  const rust = structuredClone(POLICY.rust);
  rust["sytui-frontend"].push("sytui-terminal");
  assert.throws(
    () => assertDependencyEdges("Rust", rust, POLICY.rust),
    /disallowed edge: sytui-frontend -> sytui-terminal/u,
  );
});

void test("docs/architecture.md documents exactly the area layer rules of the policy", () => {
  const markdown = readFileSync(resolve(ROOT, "docs/architecture.md"), "utf8");
  assertDocumentedAreaRules(documentedAreaRules(markdown), POLICY.areas);
  const drifted = markdown.replace(
    "| `react`       | `env`, `jsx`",
    "| `react`       | `core`, `env`, `jsx`",
  );
  assert.notEqual(drifted, markdown);
  assert.throws(
    () => assertDocumentedAreaRules(documentedAreaRules(drifted), POLICY.areas),
    /differ from scripts\/check\/dependency-edges\.json/u,
  );
});
