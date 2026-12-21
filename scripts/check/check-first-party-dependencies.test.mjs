import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runReleaseCheck } from "../release/release-check.mjs";
import { assertCleanReleaseSource } from "../release/release-check-git.mjs";
import {
  editFixtureLockfile,
  runFixtureGit,
  writeMinimalReleaseFixture,
} from "../release/release-check-fixture.mjs";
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
  npm["sytui-showcase"].push("sytui-extra");
  assert.equal(hasCycle(npm), false);
  assert.throws(
    () => assertDependencyEdges("npm", npm, POLICY.npm),
    /disallowed edge: sytui-showcase -> sytui-extra/u,
  );

  const areas = structuredClone(POLICY.areas);
  areas.controllers.push("host");
  assert.equal(hasCycle(areas), false);
  assert.throws(
    () => assertDependencyEdges("area", areas, POLICY.areas),
    /disallowed edge: controllers -> host/u,
  );

  const rust = structuredClone(POLICY.rust);
  rust["sytui-frontend"].push("sytui-terminal");
  assert.equal(hasCycle(rust), false);
  assert.throws(
    () => assertDependencyEdges("Rust", rust, POLICY.rust),
    /disallowed edge: sytui-frontend -> sytui-terminal/u,
  );
});

void test(
  "private release fails before dry-run success on a dependency policy mismatch",
  { skip: process.platform === "win32" },
  () => {
    const root = writeMinimalReleaseFixture();
    const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-environment-"));
    const labels = [];
    try {
      const scripts = join(root, "scripts/check");
      mkdirSync(scripts, { recursive: true });
      cpSync(
        join(ROOT, "scripts/check/check-first-party-dependencies.mjs"),
        join(scripts, "check-first-party-dependencies.mjs"),
      );
      cpSync(
        join(ROOT, "scripts/check/workspace-patterns.mjs"),
        join(scripts, "workspace-patterns.mjs"),
      );
      writeFileSync(
        join(scripts, "check-first-party-dependencies.test.mjs"),
        'import test from "node:test";\nvoid test("fixture harness", () => {});\n',
      );
      mkdirSync(join(root, "docs"), { recursive: true });
      writeFileSync(join(root, "docs/architecture.md"), "## Area layer rules\n");
      writeFileSync(
        join(scripts, "dependency-edges.json"),
        `${JSON.stringify(
          {
            npm: npmDependencyGraph(readNpmWorkspaceManifests(root)),
            rust: POLICY.rust,
            areas: {},
          },
          null,
          2,
        )}\n`,
      );
      const commitFixture = (message) => {
        runFixtureGit(root, ["add", "--all"]);
        runFixtureGit(root, [
          "-c",
          "user.name=SyTUI release fixture",
          "-c",
          "user.email=release-fixture@example.invalid",
          "commit",
          "--quiet",
          "-m",
          message,
        ]);
      };
      commitFixture("dependency gate fixture");

      const executeDependencyGate = (command, args, commandRoot, label, environment) => {
        labels.push(label);
        if (label !== "check:dependencies") return;
        assert.equal(command, "pnpm");
        assert.deepEqual(args, ["run", "check:dependencies"]);
        // The unit test runs the script body itself so it needs no package manager.
        const script = JSON.parse(readFileSync(join(commandRoot, "package.json"), "utf8")).scripts[
          args[1]
        ];
        const result = spawnSync(script, {
          cwd: commandRoot,
          env: environment,
          encoding: "utf8",
          shell: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        if (result.error !== undefined) throw result.error;
        if (result.status !== 0) throw new Error(result.stderr || result.stdout);
      };
      const runPrivateDryRun = () =>
        runReleaseCheck({
          root,
          publishDryRun: true,
          temporaryRoot,
          execute: executeDependencyGate,
        });

      assert.doesNotThrow(runPrivateDryRun);
      assert.ok(labels.includes("check:dependencies"));
      labels.length = 0;
      const cleanRevision = assertCleanReleaseSource(root).revision;

      const manifestPath = join(root, "packages/sytui/package.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      // Lockstep pins are exact, so the forbidden edge must be the only fault.
      const { version } = JSON.parse(readFileSync(join(root, "showcase/package.json"), "utf8"));
      manifest.dependencies["sytui-showcase"] = version;
      writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
      editFixtureLockfile(root, (lockfile) => {
        lockfile.importers["packages/sytui"].dependencies["sytui-showcase"] = {
          specifier: version,
          version: "link:../../showcase",
        };
      });
      commitFixture("forbidden first-party dependency edge");
      assert.notEqual(assertCleanReleaseSource(root).revision, cleanRevision);

      assert.throws(
        runPrivateDryRun,
        /npm first-party dependency policy mismatch[\s\S]*disallowed edge: @synthryn\/sytui -> sytui-showcase/u,
      );
      assert.deepEqual(labels, ["native provenance", "check:dependencies"]);
    } finally {
      rmSync(root, { force: true, recursive: true });
      rmSync(temporaryRoot, { force: true, recursive: true });
    }
  },
);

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
