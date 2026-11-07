import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertExtensionApiContract, assertReleaseSpecContracts } from "./release-contract.mjs";
import { assertReleaseContract, createReleaseEnvironment } from "./release-check.mjs";
import { writeMinimalReleaseFixture } from "./release-check-fixture.mjs";
import { assertReleaseScriptComposition } from "./release-package-contract.mjs";

function withRustExecution(fixture, callback) {
  const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-release-contract-rust-"));
  try {
    const execution = createReleaseEnvironment({ HOME: join(fixture, "home") }, fixture, {
      temporaryRoot,
    });
    try {
      return callback(execution);
    } finally {
      execution.cleanup();
    }
  } finally {
    rmSync(temporaryRoot, { force: true, recursive: true });
  }
}

function metadata(fixture) {
  return JSON.parse(readFileSync(join(fixture, "packages/sytui/release-metadata.json"), "utf8"));
}

function copyCurrentManifestAliases(fixture) {
  const root = join(import.meta.dirname, "..");
  for (const file of ["manifest-0.12.json", "native-slice-manifest-0.14.json"]) {
    const source = file === "native-slice-manifest-0.14.json" ? "native-slice-manifest.json" : file;
    writeFileSync(
      join(fixture, "spec/sytui", file),
      readFileSync(join(root, "spec/sytui", source)),
    );
  }
}

function futureManifestAlias(fixture, key) {
  const contract = metadata(fixture)[key];
  const [major, minor] = contract.revision.split(".");
  return join(
    fixture,
    contract.manifest.replace(/\.json$/u, `-${major}.${Number(minor) + 1}.json`),
  );
}

function canonicalJson(value) {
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

function rehashManifest(manifest) {
  const payload = Object.fromEntries(
    Object.entries(manifest).filter(([key]) => key !== "manifestDigest"),
  );
  return {
    ...manifest,
    manifestDigest: createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex"),
  };
}

function rehashPropertyOrderArtifact(artifact) {
  const payload = Object.fromEntries(Object.entries(artifact).filter(([key]) => key !== "digest"));
  return {
    ...artifact,
    digest: createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex"),
  };
}

function findMarginEntry(entries) {
  return entries.find((entry) => entry.root === "m" && entry.pattern);
}

function releaseWorkspaceEntries(root) {
  return ["packages", "examples"].flatMap((group) =>
    readdirSync(join(root, group), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({
        manifest: JSON.parse(readFileSync(join(root, group, entry.name, "package.json"), "utf8")),
      })),
  );
}

void test("keeps the selective UI entrypoint test in the canonical release script", () => {
  const root = join(import.meta.dirname, "..");
  const rootManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const workspaceEntries = releaseWorkspaceEntries(root);
  assert.doesNotThrow(() => assertReleaseScriptComposition(rootManifest, workspaceEntries));
  const ui = workspaceEntries.find(({ manifest }) => manifest.name === "@sytui/ui");
  assert.ok(ui);
  const original = ui.manifest.scripts.test;
  for (const drift of [
    original.replace(" test/selective-entrypoints.test.mjs", ""),
    original.replace("test/selective-entrypoints.test.mjs", "test/public-import.test.mjs"),
    original.replace(
      "test/product-docs.test.mjs test/question-queue-public-import.test.mjs test/selective-entrypoints.test.mjs",
      "test/selective-entrypoints.test.mjs test/product-docs.test.mjs test/question-queue-public-import.test.mjs",
    ),
  ]) {
    ui.manifest.scripts.test = drift;
    assert.throws(
      () => assertReleaseScriptComposition(rootManifest, workspaceEntries),
      /release @sytui\/ui script test is not the canonical validator/u,
    );
  }
  ui.manifest.scripts.test = original;
});

void test("keeps checkout bootstrap regressions in the canonical root test chain", () => {
  const root = join(import.meta.dirname, "..");
  const rootManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const workspaceEntries = releaseWorkspaceEntries(root);
  assert.doesNotThrow(() => assertReleaseScriptComposition(rootManifest, workspaceEntries));
  const original = rootManifest.scripts["test:release"];
  const withoutBootstrap = original.replace(" scripts/checkout-bootstrap.test.mjs", "");
  assert.notEqual(withoutBootstrap, original);
  rootManifest.scripts["test:release"] = withoutBootstrap;
  try {
    assert.throws(() => assertReleaseScriptComposition(rootManifest, workspaceEntries), {
      message: "release root script test:release is not the canonical validator",
    });
  } finally {
    rootManifest.scripts["test:release"] = original;
  }
});

void test("keeps scheduler and benchmark regressions in the canonical release script", () => {
  const root = join(import.meta.dirname, "..");
  const rootManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const workspaceEntries = releaseWorkspaceEntries(root);
  assert.doesNotThrow(() => assertReleaseScriptComposition(rootManifest, workspaceEntries));
  const original = rootManifest.scripts["test:release"];
  for (const path of [
    "scripts/check-graph.test.mjs",
    "scripts/check-parallel.test.mjs",
    "scripts/check-scheduler.test.mjs",
    "scripts/bench/run.test.mjs",
    "scripts/bench/completion.test.mjs",
  ]) {
    const drift = original.replace(` ${path}`, "");
    assert.notEqual(drift, original);
    rootManifest.scripts["test:release"] = drift;
    assert.throws(() => assertReleaseScriptComposition(rootManifest, workspaceEntries), {
      message: "release root script test:release is not the canonical validator",
    });
  }
});

void test("keeps lifecycle PTY regressions in the canonical package test chain", () => {
  const root = join(import.meta.dirname, "..");
  const rootManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const workspaceEntries = releaseWorkspaceEntries(root);
  assert.doesNotThrow(() => assertReleaseScriptComposition(rootManifest, workspaceEntries));
  const facade = workspaceEntries.find(({ manifest }) => manifest.name === "sytui");
  assert.ok(facade);
  facade.manifest.scripts.test = facade.manifest.scripts.test.replace(
    " && npm run test:lifecycle:pty",
    "",
  );
  assert.throws(() => assertReleaseScriptComposition(rootManifest, workspaceEntries), {
    message: "release sytui script test is not the canonical validator",
  });
});

void test("keeps the host-node native import-cycle test in the canonical release script", () => {
  const root = join(import.meta.dirname, "..");
  const rootManifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const workspaceEntries = releaseWorkspaceEntries(root);
  const hostNode = workspaceEntries.find(({ manifest }) => manifest.name === "@sytui/host-node");
  assert.ok(hostNode);
  const original = hostNode.manifest.scripts.test;
  const withoutCycle = original.replace("test/native-import-cycle.test.mjs ", "");
  assert.notEqual(withoutCycle, original);
  hostNode.manifest.scripts.test = withoutCycle;
  try {
    assert.throws(() => assertReleaseScriptComposition(rootManifest, workspaceEntries), {
      message: "release @sytui/host-node script test is not the canonical validator",
    });
  } finally {
    hostNode.manifest.scripts.test = original;
  }
});

void test("accepts canonical spec and extension release contracts", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const value = metadata(fixture);
    const contracts = assertReleaseSpecContracts(fixture, value);
    assert.equal(contracts.core.contractId, "sytui.core");
    assert.equal(contracts.native.contractId, "sytui.native.slice");
    assert.equal(contracts.child.contractId, "sytui.child.vt.surface");
    assert.doesNotThrow(() => assertExtensionApiContract(fixture));
    withRustExecution(fixture, (execution) => {
      assert.doesNotThrow(() => assertReleaseContract(fixture, { rustExecution: execution }));
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects a stale Tailwind property-order source hash", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "spec/tailwind-property-order.json");
    const artifact = JSON.parse(readFileSync(path, "utf8"));
    artifact.sources[0].sha256 = "0".repeat(64);
    writeFileSync(path, `${JSON.stringify(artifact)}\n`);
    assert.throws(
      () => assertReleaseSpecContracts(fixture, metadata(fixture)),
      /source hash differs from pinned source/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects a rehashed Tailwind property-order revision", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "spec/tailwind-property-order-0.1.json");
    const artifact = JSON.parse(readFileSync(path, "utf8"));
    const margin = findMarginEntry(artifact.entries);
    assert.ok(margin);
    margin.support = "unsupported";
    const mutated = rehashPropertyOrderArtifact(artifact);
    assert.equal(mutated.revision, "0.1");
    assert.notEqual(mutated.digest, artifact.digest);
    writeFileSync(path, `${JSON.stringify(mutated)}\n`);
    assert.throws(
      () => assertReleaseSpecContracts(fixture, metadata(fixture)),
      /revision artifact is not in the trusted revision ledger/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects spec metadata identity and digest drift", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "packages/sytui/release-metadata.json");
    const value = metadata(fixture);
    value.contract.id = "sytui.other";
    writeFileSync(path, `${JSON.stringify(value)}\n`);
    assert.throws(
      () => assertReleaseSpecContracts(fixture, value),
      /core metadata identity is stale/u,
    );

    const restored = metadata(fixture);
    restored.contract.id = "sytui.core";
    const manifestPath = join(fixture, "spec/sytui/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.semanticHash = "a".repeat(64);
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
    assert.throws(
      () => assertReleaseSpecContracts(fixture, restored),
      /core manifest digest is invalid/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects a stale spec revision ledger", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const ledgerPath = join(fixture, "spec/sytui/revision-ledger.json");
    const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
    const current = ledger.entries.at(-1);
    assert.ok(current);
    current.manifestDigest = "b".repeat(64);
    writeFileSync(ledgerPath, `${JSON.stringify(ledger)}\n`);
    assert.throws(
      () => assertReleaseSpecContracts(fixture, metadata(fixture)),
      /manifest is not in the trusted revision ledger/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects a stale child VT surface manifest", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "spec/sytui/child-vt-surface-manifest.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    manifest.manifestDigest = "c".repeat(64);
    writeFileSync(path, `${JSON.stringify(manifest)}\n`);
    assert.throws(
      () => assertReleaseSpecContracts(fixture, metadata(fixture)),
      /child VT surface manifest digest is (?:invalid|not in lockstep)/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects a rehashed semantic mutation at the same child VT surface revision", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const manifestPath = join(fixture, "spec/sytui/child-vt-surface-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.limits.defaultInputBytes -= 1;
    const mutated = rehashManifest(manifest);
    assert.equal(mutated.revision, "0.1");
    assert.notEqual(mutated.manifestDigest, manifest.manifestDigest);
    writeFileSync(manifestPath, `${JSON.stringify(mutated)}\n`);

    const releaseMetadata = metadata(fixture);
    releaseMetadata.childVtSurfaceContract.manifestDigest = mutated.manifestDigest;
    assert.throws(
      () => assertReleaseSpecContracts(fixture, releaseMetadata),
      /child VT surface metadata is not in the trusted revision history/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects open spec history and forged native revision metadata", () => {
  const cases = [
    {
      label: "missing core history",
      mutate(fixture) {
        rmSync(join(fixture, "spec/sytui/manifest-0.7.json"));
      },
      expected: /historical manifest is missing|revision ledger does not close manifest history/u,
    },
    {
      label: "unlisted core history",
      mutate(fixture) {
        writeFileSync(
          join(fixture, "spec/sytui/manifest-0.9.json"),
          readFileSync(join(fixture, "spec/sytui/manifest.json")),
        );
      },
      expected:
        /manifest is not in the trusted revision ledger|revision ledger does not close manifest history/u,
    },
    {
      label: "native protocol revision",
      mutate(fixture) {
        const path = join(fixture, "spec/sytui/native-slice-manifest.json");
        const manifest = JSON.parse(readFileSync(path, "utf8"));
        manifest.protocolRevision.minor = 2;
        writeFileSync(path, `${JSON.stringify(manifest)}\n`);
      },
      expected: /native manifest digest is invalid/u,
    },
  ];
  for (const testCase of cases) {
    const fixture = writeMinimalReleaseFixture();
    try {
      testCase.mutate(fixture);
      assert.throws(
        () => assertReleaseSpecContracts(fixture, metadata(fixture)),
        testCase.expected,
        testCase.label,
      );
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }

  const fixture = writeMinimalReleaseFixture();
  try {
    const path = join(fixture, "packages/sytui/release-metadata.json");
    const value = metadata(fixture);
    value.nativeContract.protocolRevision = { major: 1, minor: 1 };
    writeFileSync(path, `${JSON.stringify(value)}\n`);
    assert.throws(
      () => assertReleaseSpecContracts(fixture, value),
      /native protocol revision|native manifest revision is not in lockstep/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("accepts only byte-identical current manifest aliases", () => {
  const root = join(import.meta.dirname, "..");
  assert.doesNotThrow(() => {
    assertReleaseSpecContracts(
      root,
      JSON.parse(readFileSync(join(root, "packages/sytui/release-metadata.json"), "utf8")),
    );
  });

  const cases = [
    {
      label: "byte-identical aliases",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
      },
      expected: undefined,
    },
    {
      label: "unknown core alias",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        writeFileSync(
          futureManifestAlias(fixture, "contract"),
          readFileSync(join(fixture, "spec/sytui/manifest.json")),
        );
      },
      expected: /revision ledger does not close manifest history/u,
    },
    {
      label: "unknown native alias",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        writeFileSync(
          futureManifestAlias(fixture, "nativeContract"),
          readFileSync(join(fixture, "spec/sytui/native-slice-manifest.json")),
        );
      },
      expected: /revision ledger does not close manifest history/u,
    },
    {
      label: "unknown core suffix",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        writeFileSync(
          join(fixture, "spec/sytui/manifest-foo.json"),
          readFileSync(join(fixture, "spec/sytui/manifest.json")),
        );
      },
      expected: /revision ledger does not close manifest history/u,
    },
    {
      label: "unknown native suffix",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        writeFileSync(
          join(fixture, "spec/sytui/native-slice-manifest-foo.json"),
          readFileSync(join(fixture, "spec/sytui/native-slice-manifest.json")),
        );
      },
      expected: /revision ledger does not close manifest history/u,
    },
    {
      label: "unknown empty core suffix",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        writeFileSync(
          join(fixture, "spec/sytui/manifest-.json"),
          readFileSync(join(fixture, "spec/sytui/manifest.json")),
        );
      },
      expected: /revision ledger does not close manifest history/u,
    },
    {
      label: "unknown nonhyphenated native suffix",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        writeFileSync(
          join(fixture, "spec/sytui/native-slice-manifestfoo.json"),
          readFileSync(join(fixture, "spec/sytui/native-slice-manifest.json")),
        );
      },
      expected: /revision ledger does not close manifest history/u,
    },
    {
      label: "unknown newline core suffix",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        writeFileSync(
          join(fixture, "spec/sytui/manifest\nfoo.json"),
          readFileSync(join(fixture, "spec/sytui/manifest.json")),
        );
      },
      expected: /revision ledger does not close manifest history/u,
    },
    {
      label: "unknown newline native suffix",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        writeFileSync(
          join(fixture, "spec/sytui/native-slice-manifest\nfoo.json"),
          readFileSync(join(fixture, "spec/sytui/native-slice-manifest.json")),
        );
      },
      expected: /revision ledger does not close manifest history/u,
    },
    {
      label: "modified core alias",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        const path = join(fixture, "spec/sytui/manifest-0.12.json");
        writeFileSync(path, `${readFileSync(path, "utf8")}\n`);
      },
      expected: /current manifest alias is not byte-identical/u,
    },
    {
      label: "modified native alias",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        const path = join(fixture, "spec/sytui/native-slice-manifest-0.14.json");
        writeFileSync(path, `${readFileSync(path, "utf8")}\n`);
      },
      expected: /current manifest alias is not byte-identical/u,
    },
    {
      label: "missing trusted history with aliases",
      mutate(fixture) {
        copyCurrentManifestAliases(fixture);
        rmSync(join(fixture, "spec/sytui/manifest-0.10.json"));
      },
      expected: /historical manifest is missing|revision ledger does not close manifest history/u,
    },
  ];
  for (const testCase of cases) {
    const fixture = writeMinimalReleaseFixture();
    try {
      testCase.mutate(fixture);
      if (testCase.expected === undefined) {
        assert.doesNotThrow(
          () => assertReleaseSpecContracts(fixture, metadata(fixture)),
          testCase.label,
        );
      } else {
        assert.throws(
          () => assertReleaseSpecContracts(fixture, metadata(fixture)),
          testCase.expected,
          testCase.label,
        );
      }
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

void test("rejects extension API drift, alias cycles, and symlinked source", () => {
  const fixture = writeMinimalReleaseFixture();
  const sourcePath = join(fixture, "packages/sytui-extension-sdk/src/extension-api.ts");
  try {
    const source = readFileSync(sourcePath, "utf8");
    writeFileSync(sourcePath, source.replace('"0.4" as const', '"0.3" as const'));
    assert.throws(() => assertExtensionApiContract(fixture), /not canonical/u);

    writeFileSync(
      sourcePath,
      [
        "export const SYTUI_EXTENSION_API_VERSION = EXTENSION_API_VERSION;",
        "export const SYTUI_EXTENSION_API_RANGE = EXTENSION_API_RANGE;",
        "export const EXTENSION_API_VERSION = SYTUI_EXTENSION_API_VERSION;",
        "export const EXTENSION_API_RANGE = SYTUI_EXTENSION_API_RANGE;",
        "",
      ].join("\n"),
    );
    assert.throws(() => assertExtensionApiContract(fixture), /constant is missing/u);

    const external = mkdtempSync(join(tmpdir(), "sytui-extension-api-external-"));
    try {
      const replacement = join(external, "extension-api.ts");
      writeFileSync(replacement, source);
      rmSync(sourcePath);
      symlinkSync(replacement, sourcePath);
      assert.equal(lstatSync(sourcePath).isSymbolicLink(), true);
      assert.throws(() => assertExtensionApiContract(fixture), /not a regular file/u);
    } finally {
      rmSync(external, { force: true, recursive: true });
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("release contract refuses extension API drift before Rust checks", () => {
  const fixture = writeMinimalReleaseFixture();
  try {
    const sourcePath = join(fixture, "packages/sytui-extension-sdk/src/extension-api.ts");
    const source = readFileSync(sourcePath, "utf8");
    writeFileSync(sourcePath, source.replace('"0.4" as const', '"0.3" as const'));
    withRustExecution(fixture, (execution) => {
      assert.throws(
        () => assertReleaseContract(fixture, { rustExecution: execution }),
        /extension API version or range is not canonical/u,
      );
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects no-op and partial critical release scripts", () => {
  const fixture = writeMinimalReleaseFixture();
  const rootManifestPath = join(fixture, "package.json");
  const packageManifestPath = join(fixture, "packages/sytui/package.json");
  try {
    withRustExecution(fixture, (execution) => {
      const rootManifest = JSON.parse(readFileSync(rootManifestPath, "utf8"));
      for (const name of [
        "check:dependencies",
        "build",
        "test",
        "lint",
        "pack",
        "check:rust",
        "check:removal",
        "catalogue:check",
        "python:style-schema:check",
        "native:authoring-data:check",
        "check",
        "check:serial",
      ]) {
        const original = rootManifest.scripts[name];
        rootManifest.scripts[name] = "true";
        writeFileSync(rootManifestPath, `${JSON.stringify(rootManifest)}\n`);
        assert.throws(
          () => assertReleaseContract(fixture, { rustExecution: execution }),
          /canonical validator/u,
          name,
        );
        rootManifest.scripts[name] = original;
      }

      const canonicalCheck = rootManifest.scripts["check:serial"];
      const reorderedCheck = canonicalCheck.replace(
        "npm run catalogue:check && npm run protocol:check --workspace=@sytui/spec",
        "npm run protocol:check --workspace=@sytui/spec && npm run catalogue:check",
      );
      const missingDependencyCheck = canonicalCheck.replace("npm run check:dependencies && ", "");
      const missingCheck = canonicalCheck.replace("npm run catalogue:check && ", "");
      const alteredCheck = canonicalCheck.replace(
        "npm run python:style-schema:check",
        "npm run python:style-schema:check --write",
      );
      for (const check of [reorderedCheck, missingDependencyCheck, missingCheck, alteredCheck]) {
        rootManifest.scripts["check:serial"] = check;
        writeFileSync(rootManifestPath, `${JSON.stringify(rootManifest)}\n`);
        assert.throws(
          () => assertReleaseContract(fixture, { rustExecution: execution }),
          /canonical validator/u,
        );
      }
      rootManifest.scripts["check:serial"] = canonicalCheck;
      writeFileSync(rootManifestPath, `${JSON.stringify(rootManifest)}\n`);

      const exampleManifestPath = join(fixture, "examples/sytui-showcase/package.json");
      for (const mutation of [
        { path: packageManifestPath, name: "sytui", script: "test" },
        { path: packageManifestPath, name: "sytui", script: "build" },
        { path: exampleManifestPath, name: "@example/sytui-showcase", script: "test" },
      ]) {
        const manifest = JSON.parse(readFileSync(mutation.path, "utf8"));
        const originalScripts = { ...manifest.scripts };
        assert.doesNotThrow(() => assertReleaseContract(fixture, { rustExecution: execution }));
        manifest.scripts[mutation.script] = "true";
        writeFileSync(mutation.path, `${JSON.stringify(manifest)}\n`);
        assert.throws(() => assertReleaseContract(fixture, { rustExecution: execution }), {
          message: `release ${mutation.name} script ${mutation.script} is not the canonical validator`,
        });
        manifest.scripts = originalScripts;
        writeFileSync(mutation.path, `${JSON.stringify(manifest)}\n`);
        assert.doesNotThrow(() => assertReleaseContract(fixture, { rustExecution: execution }));
      }
    });
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("rejects repointed workspace links and extra internal lock edges", () => {
  const cases = [
    {
      mutate(lockfile) {
        lockfile.packages["node_modules/@sytui/core"].resolved = "packages/sytui";
      },
      expected: /internal link target is stale/u,
    },
    {
      mutate(lockfile) {
        lockfile.packages["packages/sytui"].dependencies = { "@sytui/spec": "0.0.0" };
      },
      expected: /internal dependencies are not bidirectional/u,
    },
    {
      mutate(lockfile) {
        lockfile.packages["node_modules/@sytui/rogue"] = {
          link: true,
          resolved: "packages/sytui",
        };
      },
      expected: /internal link records are not exact|unexpected internal link/u,
    },
  ];
  for (const testCase of cases) {
    const fixture = writeMinimalReleaseFixture();
    try {
      const path = join(fixture, "package-lock.json");
      const lockfile = JSON.parse(readFileSync(path, "utf8"));
      testCase.mutate(lockfile);
      writeFileSync(path, `${JSON.stringify(lockfile)}\n`);
      withRustExecution(fixture, (execution) => {
        assert.throws(
          () => assertReleaseContract(fixture, { rustExecution: execution }),
          testCase.expected,
        );
      });
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

void test("rejects root engine key and value drift", () => {
  for (const mutate of [
    (engines) => {
      engines.bun = ">=1.3 <2";
    },
    (engines) => {
      engines.node = ">=22";
    },
  ]) {
    const fixture = writeMinimalReleaseFixture();
    try {
      const path = join(fixture, "package.json");
      const manifest = JSON.parse(readFileSync(path, "utf8"));
      mutate(manifest.engines);
      writeFileSync(path, `${JSON.stringify(manifest)}\n`);
      withRustExecution(fixture, (execution) => {
        assert.throws(
          () => assertReleaseContract(fixture, { rustExecution: execution }),
          /root engines are not canonical/u,
        );
      });
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

void test("binds the private package set to its channel and lockfile", () => {
  const cases = [
    {
      label: "React missing from release closure",
      mutate: (fixture) => {
        const path = join(fixture, "packages/sytui/release-metadata.json");
        const releaseMetadata = JSON.parse(readFileSync(path, "utf8"));
        releaseMetadata.packageSet.packageNames = releaseMetadata.packageSet.packageNames.filter(
          (name) => name !== "@sytui/react",
        );
        writeFileSync(path, `${JSON.stringify(releaseMetadata)}\n`);
      },
      expected: /package set/u,
    },
    ...[
      ["dependencies", "@sytui/jsx", "^0.0.0", /pin is not exact/u],
      ["dependencies", "react-reconciler", "^0.34.0", /exact react-reconciler/u],
      ["peerDependencies", "react", ">=18 <20", /requires react/u],
    ].map(([field, dependency, version, expected]) => ({
      label: `React ${dependency} compatibility drift`,
      mutate: (fixture) => {
        const path = join(fixture, "packages/sytui-react/package.json");
        const manifest = JSON.parse(readFileSync(path, "utf8"));
        manifest[field][dependency] = version;
        writeFileSync(path, `${JSON.stringify(manifest)}\n`);
        const lockPath = join(fixture, "package-lock.json");
        const lock = JSON.parse(readFileSync(lockPath, "utf8"));
        lock.packages["packages/sytui-react"][field][dependency] = version;
        writeFileSync(lockPath, `${JSON.stringify(lock)}\n`);
      },
      expected,
    })),
    {
      label: "channel version",
      mutate: (fixture) => {
        const path = join(fixture, "packages/sytui/release-metadata.json");
        const metadataValueValue = JSON.parse(readFileSync(path, "utf8"));
        metadataValueValue.channels[metadataValueValue.currentChannel].version = "0.0.1";
        writeFileSync(path, `${JSON.stringify(metadataValueValue)}\n`);
      },
      expected: /package set version does not match current channel/u,
    },
    {
      label: "lock root version",
      mutate: (fixture) => {
        const path = join(fixture, "package-lock.json");
        const lockfile = JSON.parse(readFileSync(path, "utf8"));
        lockfile.packages[""].version = "0.0.1";
        writeFileSync(path, `${JSON.stringify(lockfile)}\n`);
      },
      expected: /package lockfile root record is stale/u,
    },
    {
      label: "lock workspace version",
      mutate: (fixture) => {
        const path = join(fixture, "package-lock.json");
        const lockfile = JSON.parse(readFileSync(path, "utf8"));
        lockfile.packages["packages/sytui-core"].version = "0.0.1";
        writeFileSync(path, `${JSON.stringify(lockfile)}\n`);
      },
      expected: /package lockfile record is stale/u,
    },
  ];
  for (const testCase of cases) {
    const fixture = writeMinimalReleaseFixture();
    try {
      testCase.mutate(fixture);
      withRustExecution(fixture, (execution) => {
        assert.throws(
          () => assertReleaseContract(fixture, { rustExecution: execution }),
          testCase.expected,
          testCase.label,
        );
      });
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});

void test("requires exact native and non-native engine key sets", () => {
  const cases = [
    {
      label: "native extra engine",
      directory: "packages/sytui-host-node",
      mutate: (engines) => {
        engines.deno = ">=2";
      },
    },
    {
      label: "non-native Bun engine",
      directory: "packages/sytui-core",
      mutate: (engines) => {
        engines.bun = ">=1.3 <2";
      },
    },
  ];
  for (const testCase of cases) {
    const fixture = writeMinimalReleaseFixture();
    try {
      const path = join(fixture, testCase.directory, "package.json");
      const manifest = JSON.parse(readFileSync(path, "utf8"));
      testCase.mutate(manifest.engines);
      writeFileSync(path, `${JSON.stringify(manifest)}\n`);
      withRustExecution(fixture, (execution) => {
        assert.throws(
          () => assertReleaseContract(fixture, { rustExecution: execution }),
          /non-canonical engine set/u,
          testCase.label,
        );
      });
    } finally {
      rmSync(fixture, { force: true, recursive: true });
    }
  }
});
