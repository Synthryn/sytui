import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  addBunWorkerProvenance,
  assertLegalAssets,
  assertPackedArchive,
  assertPackedLegalAssets,
  runConsumerJsxVerification,
  runCommand,
} from "./pack-check.mjs";
import { writeConsumerJsxVerification } from "./pack-jsx-check.mjs";
import { assertPackagedGnuProducers } from "./gnu-producer-schema.mjs";
import { assertPackedNativeProvenance, extractPackedFile } from "./pack-native-extraction.mjs";
import {
  PACKED_EXTENSION_HOST_CONTRACT,
  PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
} from "./pack-extension-host-check.mjs";
import {
  assertPackedRemoval,
  assertRepositoryRemoval,
  TASK_157_REMOVAL_RULES,
} from "../../../scripts/check-removal.mjs";
import provenanceSchema from "../../sytui-host-node/native-provenance-schema.json" with { type: "json" };

const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const SOURCE_PACKAGE_ROOT = join(import.meta.dirname, "..");
const REPOSITORY_ROOT = join(SOURCE_PACKAGE_ROOT, "..", "..");

function legalFixtureManifest(name, files = ["LICENSE", "THIRD-PARTY-NOTICES"]) {
  return { name, files };
}

test("executes pragma-free consumer JSX in production and development and rejects broken exports", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-jsx-consumer-harness-"));
  const fixturePackage = join(directory, "node_modules", "sytui");
  const typescriptCli = join(
    dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
    "bin",
    "tsc",
  );
  try {
    mkdirSync(fixturePackage, { recursive: true });
    writeFileSync(join(directory, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(
      join(fixturePackage, "package.json"),
      JSON.stringify({
        name: "sytui",
        type: "module",
        exports: Object.fromEntries(
          [".", "./ui", "./jsx-runtime", "./jsx-dev-runtime"].map((name) => [
            name,
            { types: "./index.d.ts", import: "./index.js" },
          ]),
        ),
      }),
    );
    writeFileSync(
      join(fixturePackage, "index.d.ts"),
      `
export interface UIElement {
  readonly kind: string;
  readonly key: string | null;
  readonly props: Readonly<Record<string, unknown>>;
  readonly children: readonly UIElement[];
}
export function Text(props: Readonly<{ text: string }>): UIElement;
export namespace JSX {
  type Element = UIElement;
  interface ElementChildrenAttribute { children: UIElement; }
  interface IntrinsicAttributes { key?: string | number | bigint; }
  interface IntrinsicElements {
    view: { label?: string; children?: UIElement };
    text: { text: string };
  }
}
`,
    );
    const runtime = `
export function jsx(type, input = {}, explicitKey) {
  const { key, children, ...props } = input;
  const element = typeof type === "function" ? type({ ...props, children }) : {
    kind: type, key: null, props, children: Object.freeze(children === undefined ? [] : [children].flat()),
  };
  return Object.freeze({ ...element, key: String(explicitKey ?? key ?? "") || null });
}
export const jsxs = jsx;
export const jsxDEV = jsx;
export const Fragment = (props) => jsx("fragment", props);
export const Text = (props) => jsx("text", props);
`;
    writeFileSync(join(fixturePackage, "index.js"), runtime);
    writeConsumerJsxVerification(directory);
    assert.doesNotMatch(readFileSync(join(directory, "verify-jsx.tsx"), "utf8"), /@jsx/u);
    runConsumerJsxVerification(directory, process.env, typescriptCli);
    for (const { mode, runtimeSubpath } of [
      { mode: "react-jsx", runtimeSubpath: "jsx-runtime" },
      { mode: "react-jsxdev", runtimeSubpath: "jsx-dev-runtime" },
    ]) {
      const emitted = readFileSync(join(directory, mode, "verify-jsx.js"), "utf8");
      assert.match(emitted, new RegExp(`sytui/${runtimeSubpath}`));
      assert.doesNotMatch(emitted, /createElement/u);
    }
    writeFileSync(
      join(fixturePackage, "index.js"),
      runtime.replace("export const jsxDEV = jsx;", ""),
    );
    assert.throws(
      () =>
        runCommand(process.execPath, ["verify-jsx.mjs"], {
          cwd: directory,
          env: process.env,
          label: "checking missing development runtime export",
        }),
      /does not provide an export named 'jsxDEV'/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function writeLegalFixture(directory, notice, files = ["LICENSE", "THIRD-PARTY-NOTICES"]) {
  writeFileSync(join(directory, "LICENSE"), readFileSync(join(REPOSITORY_ROOT, "LICENSE")));
  if (notice !== null) writeFileSync(join(directory, "THIRD-PARTY-NOTICES"), notice);
  return legalFixtureManifest("sytui", files);
}

function packedSourceManifest() {
  return {
    name: "sytui",
    version: "0.0.0",
    private: true,
    license: "MIT",
    type: "module",
    main: "./dist/index.js",
    types: "./dist/index.d.ts",
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
    dependencies: {},
    peerDependencies: {},
    files: ["LICENSE", "THIRD-PARTY-NOTICES"],
    engines: { node: ">=22.22.1 <23" },
  };
}

function writePackedSourceFixture(directory, notice) {
  const packageDirectory = join(directory, "package");
  mkdirSync(join(packageDirectory, "dist"), { recursive: true });
  writeFileSync(
    join(packageDirectory, "package.json"),
    `${JSON.stringify(packedSourceManifest())}\n`,
  );
  writeFileSync(join(packageDirectory, "README.md"), "# sytui\n");
  writeFileSync(join(packageDirectory, "dist", "index.js"), "export {};\n");
  writeFileSync(join(packageDirectory, "dist", "index.d.ts"), "export {};\n");
  writeFileSync(join(packageDirectory, "LICENSE"), readFileSync(join(REPOSITORY_ROOT, "LICENSE")));
  writeFileSync(join(packageDirectory, "THIRD-PARTY-NOTICES"), notice);
}

function packFixture(directory) {
  const tarball = join(directory, "package.tgz");
  const result = spawnSync(TAR_COMMAND, ["-czf", tarball, "-C", directory, "package"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  return tarball;
}

function assertExactKeysForTest(value, keys, label) {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value), label);
  assert.deepEqual(
    Object.keys(value).toSorted((left, right) => left.localeCompare(right)),
    [...keys].toSorted((left, right) => left.localeCompare(right)),
    label,
  );
  return value;
}

function assertSafeRelativePathValueForTest(value, label) {
  assert.ok(value !== undefined, label);
}

function runDirectChildTest({
  temporaryDirectory,
  commandDirectory,
  scriptPath,
  moduleUrl,
  platform,
}) {
  const outputPath = join(temporaryDirectory, `${platform} output.json`);
  const markerPath = join(temporaryDirectory, `${platform} unexpected-command`);
  const payload = `${join(temporaryDirectory, `${platform} destination`)} & touch ${markerPath}`;
  const command =
    platform === "win32" && process.platform !== "win32" ? "npm.cmd" : process.execPath;
  const args = command === "npm.cmd" ? [outputPath, payload] : [scriptPath, outputPath, payload];
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `Object.defineProperty(process, "platform", { value: ${JSON.stringify(platform)} });\nconst { runCommand } = await import(${JSON.stringify(moduleUrl)});\nrunCommand(${JSON.stringify(command)}, ${JSON.stringify(args)}, { cwd: ${JSON.stringify(temporaryDirectory)}, env: { ...process.env, PATH: ${JSON.stringify(`${commandDirectory}${process.platform === "win32" ? ";" : ":"}${process.env.PATH ?? ""}`)} }, label: "direct child test" });`,
    ],
    { cwd: temporaryDirectory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  return { child, outputPath, markerPath, payload };
}

test("checks source and native package notices against their canonical files", () => {
  const sourceDirectory = join(import.meta.dirname, "..");
  const nativeDirectory = join(sourceDirectory, "..", "sytui-host-node");
  for (const directory of [sourceDirectory, nativeDirectory]) {
    const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
    assert.doesNotThrow(() => assertLegalAssets({ directory, manifest }));
  }
});

test("packed native legal assets include the canonical Unicode data attribution", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-packed-unicode-notice-"));
  const nativeNotice = readFileSync(join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES"), "utf8");
  const unicodeSection = nativeNotice.indexOf("\n## Unicode 17.0.0 line-break data\n");
  assert.notEqual(unicodeSection, -1);
  try {
    const validDirectory = join(temporaryDirectory, "valid");
    mkdirSync(validDirectory);
    writePackedSourceFixture(validDirectory, nativeNotice);
    const validTarball = packFixture(validDirectory);
    assert.doesNotThrow(() =>
      assertPackedLegalAssets("@sytui/host-node", validTarball, process.env),
    );

    const missingDirectory = join(temporaryDirectory, "missing-unicode-notice");
    mkdirSync(missingDirectory);
    const noticeWithoutUnicode = `${nativeNotice.slice(0, unicodeSection).trimEnd()}\n`;
    writePackedSourceFixture(missingDirectory, noticeWithoutUnicode);
    const missingTarball = packFixture(missingDirectory);
    assert.throws(
      () => assertPackedLegalAssets("@sytui/host-node", missingTarball, process.env),
      /packed @sytui\/host-node THIRD-PARTY-NOTICES differs from canonical attribution/u,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("preserves direct child arguments across platform command paths", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui pack-check & args-"));
  const commandDirectory = join(temporaryDirectory, "npm bin & path");
  const commandPath = join(commandDirectory, "npm.cmd");
  const scriptPath = join(temporaryDirectory, "capture args.mjs");
  const moduleUrl = pathToFileURL(join(import.meta.dirname, "pack-check.mjs")).href;
  mkdirSync(commandDirectory, { recursive: true });
  writeFileSync(
    commandPath,
    `#!/bin/sh\nnode --input-type=module -e 'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(1)));' "$@"\n`,
  );
  chmodSync(commandPath, 0o755);
  writeFileSync(
    scriptPath,
    `import { writeFileSync } from "node:fs";\nwriteFileSync(process.argv[2], JSON.stringify(process.argv.slice(2)));\n`,
  );
  try {
    for (const platform of new Set(["win32", process.platform])) {
      const { child, outputPath, markerPath, payload } = runDirectChildTest({
        temporaryDirectory,
        commandDirectory,
        scriptPath,
        moduleUrl,
        platform,
      });
      assert.equal(child.error, undefined, child.stderr);
      assert.equal(child.status, 0, child.stderr);
      assert.equal(existsSync(markerPath), false);
      assert.deepEqual(JSON.parse(readFileSync(outputPath, "utf8")), [outputPath, payload]);
    }
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("rejects mutated packaged GNU dynamic dependency policies", () => {
  const validCargo = JSON.parse(JSON.stringify(provenanceSchema.build.cargo));
  assert.doesNotThrow(() =>
    assertPackagedGnuProducers(
      validCargo,
      assertExactKeysForTest,
      assertSafeRelativePathValueForTest,
    ),
  );

  for (const target of Object.keys(validCargo.gnuTargetConfigurations)) {
    for (const mutate of [
      (dependencies) => [...dependencies, "libattacker.so"],
      (dependencies) => dependencies.toReversed(),
      (dependencies) => dependencies.slice(1),
      (dependencies) => [...dependencies.slice(0, -1), dependencies[0]],
      (dependencies) => ["libattacker.so", ...dependencies.slice(1)],
    ]) {
      const mutatedCargo = JSON.parse(JSON.stringify(validCargo));
      const configuration = mutatedCargo.gnuTargetConfigurations[target];
      configuration.dynamicDependencies = mutate(configuration.dynamicDependencies);
      assert.throws(
        () =>
          assertPackagedGnuProducers(
            mutatedCargo,
            assertExactKeysForTest,
            assertSafeRelativePathValueForTest,
          ),
        new RegExp(`packed native provenance schema Cargo GNU target ${target} is invalid`),
      );
    }
  }
});

test("accepts an absolute Bun worker path on every host platform", () => {
  const executable = realpathSync(process.execPath);
  const environment = addBunWorkerProvenance({ npm_node_execpath: executable }, "1.3.14");
  assert.equal(environment.SYTUI_NODE_WORKER_EXECUTABLE, executable);
  const digest = environment.SYTUI_NODE_WORKER_SHA256;
  assert.equal(typeof digest, "string");
  assert.match(digest, /^[a-f0-9]{64}$/u);
});

test("rejects missing, altered, swapped, and omitted package notices", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-legal-fixture-"));
  const sourceNotice = readFileSync(join(SOURCE_PACKAGE_ROOT, "THIRD-PARTY-NOTICES"));
  const nativeNotice = readFileSync(join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES"));
  try {
    const missingDirectory = join(temporaryDirectory, "missing");
    mkdirSync(missingDirectory);
    const missingManifest = writeLegalFixture(missingDirectory, null);
    assert.throws(
      () => assertLegalAssets({ directory: missingDirectory, manifest: missingManifest }),
      /sytui is missing THIRD-PARTY-NOTICES/u,
    );

    const alteredDirectory = join(temporaryDirectory, "altered");
    mkdirSync(alteredDirectory);
    const alteredManifest = writeLegalFixture(
      alteredDirectory,
      Buffer.concat([sourceNotice, Buffer.from("tampered\n")]),
    );
    assert.throws(
      () => assertLegalAssets({ directory: alteredDirectory, manifest: alteredManifest }),
      /sytui THIRD-PARTY-NOTICES differs from canonical attribution/u,
    );

    for (const [name, notice, expected] of [
      ["sytui", nativeNotice, /sytui THIRD-PARTY-NOTICES differs from canonical attribution/u],
      [
        "@sytui/host-node",
        sourceNotice,
        /@sytui\/host-node THIRD-PARTY-NOTICES differs from canonical attribution/u,
      ],
    ]) {
      const swappedDirectory = join(temporaryDirectory, `swapped-${name.replaceAll("/", "-")}`);
      mkdirSync(swappedDirectory);
      const swappedManifest = writeLegalFixture(swappedDirectory, notice);
      swappedManifest.name = name;
      assert.throws(
        () => assertLegalAssets({ directory: swappedDirectory, manifest: swappedManifest }),
        expected,
      );
    }

    const omittedDirectory = join(temporaryDirectory, "omitted");
    mkdirSync(omittedDirectory);
    const omittedManifest = writeLegalFixture(omittedDirectory, sourceNotice, ["LICENSE"]);
    assert.throws(
      () => assertLegalAssets({ directory: omittedDirectory, manifest: omittedManifest }),
      /sytui files allowlist omits THIRD-PARTY-NOTICES/u,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("rejects altered packed source notices", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-packed-legal-fixture-"));
  const sourceNotice = readFileSync(join(SOURCE_PACKAGE_ROOT, "THIRD-PARTY-NOTICES"));
  try {
    writePackedSourceFixture(
      temporaryDirectory,
      Buffer.concat([sourceNotice, Buffer.from("tampered\n")]),
    );
    const tarball = packFixture(temporaryDirectory);
    assert.throws(
      () => assertPackedArchive("sytui", packedSourceManifest(), tarball, process.env),
      /packed sytui THIRD-PARTY-NOTICES differs from canonical attribution/u,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("extracts a large packed member without buffering its bytes", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-test-"));
  try {
    const sourceDirectory = join(temporaryDirectory, "source");
    const artifactDirectory = join(sourceDirectory, "package", "dist", "native");
    const artifactPath = join(artifactDirectory, "large.node");
    const tarball = join(temporaryDirectory, "package.tgz");
    const extractedPath = join(temporaryDirectory, "extracted.node");
    mkdirSync(artifactDirectory, { recursive: true });
    const artifact = Buffer.alloc(2 * 1024 * 1024 + 17);
    for (let index = 0; index < artifact.length; index += 1) artifact[index] = index % 251;
    writeFileSync(artifactPath, artifact);
    const packed = spawnSync(TAR_COMMAND, ["-czf", tarball, "-C", sourceDirectory, "package"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(packed.error, undefined, packed.error?.message);
    assert.equal(packed.status, 0, packed.stderr);

    extractPackedFile(tarball, "package/dist/native/large.node", extractedPath, process.env);
    const extracted = readFileSync(extractedPath);
    assert.equal(extracted.byteLength, artifact.byteLength);
    assert.equal(
      createHash("sha256").update(extracted).digest("hex"),
      createHash("sha256").update(artifact).digest("hex"),
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

function projectionName(parts) {
  return parts.join("");
}

function projectionPath(parts) {
  return ["packages", "sytui-jsx", "src", `${projectionName(parts)}.ts`].join("/");
}

test("packed removal inventory rejects projection modules and dynamic imports", () => {
  const moduleName = projectionName(["re", "nder"]);
  const packedPath = `package/dist/${moduleName}.mjs`;
  const sourcePath = "package/dist/entry.mjs";
  assert.throws(
    () =>
      assertPackedRemoval(
        "projection fixture",
        new Set([packedPath, sourcePath]),
        new Map([[sourcePath, `await import(${JSON.stringify(`./${moduleName}.mjs`)})`]]),
        [TASK_157_REMOVAL_RULES],
      ),
    /removed engine module|removed module/u,
  );
});

test("packed archive removal rejects source imports with plain and extended tar headers", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-packed-removal-headers-"));
  try {
    const output = join(directory, "package", "dist");
    mkdirSync(output, { recursive: true });
    const moduleName = projectionName(["la", "yout"]);
    writeFileSync(join(output, "entry.js"), `await import("./${moduleName}.js");\n`);
    for (const format of ["ustar", "pax"]) {
      const archive = join(directory, `${format}.tgz`);
      const packed = spawnSync(
        TAR_COMMAND,
        ["--format", format, "-czf", archive, "-C", directory, "package"],
        { encoding: "utf8" },
      );
      assert.equal(packed.status, 0, packed.stderr);
      assert.throws(
        () => assertPackedArchive("@sytui/core", { files: [] }, archive, process.env),
        /removed module/u,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("repository inventory catches projection paths and aliased symbol use", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-removal-inventory-test-"));
  try {
    const sourceDirectory = join(temporaryDirectory, "packages", "sytui-jsx", "src");
    const entryPath = join(sourceDirectory, "entry.ts");
    mkdirSync(sourceDirectory, { recursive: true });
    const moduleName = projectionName(["re", "nder"]);
    const symbolName = projectionName([moduleName, "Element"]);
    writeFileSync(
      entryPath,
      `import { ${symbolName} as render } from ${JSON.stringify(`./${moduleName}.ts`)};\nrender();\n`,
    );
    assert.throws(
      () => assertRepositoryRemoval(temporaryDirectory, [TASK_157_REMOVAL_RULES]),
      /removed module|removed symbol/u,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("task 157 inventory exposes both retired projection paths", () => {
  const expectedPaths = [projectionPath(["s", "cene"]), projectionPath(["re", "nder"])];
  assert.deepEqual(TASK_157_REMOVAL_RULES.paths, expectedPaths);
});

test("rejects an unsafe requested packed member before extraction", () => {
  assert.throws(
    () => extractPackedFile("unused.tgz", "package/../outside", "unused", process.env),
    /archive path is unsafe/u,
  );
});

test(
  "rejects symbolic links in a packed member archive",
  { skip: process.platform === "win32" },
  () => {
    const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-link-test-"));
    try {
      const sourceDirectory = join(temporaryDirectory, "source");
      const packageDirectory = join(sourceDirectory, "package");
      const tarball = join(temporaryDirectory, "package.tgz");
      const extractedPath = join(temporaryDirectory, "extracted.json");
      mkdirSync(packageDirectory, { recursive: true });
      writeFileSync(join(packageDirectory, "target.json"), "{}");
      symlinkSync("target.json", join(packageDirectory, "manifest.json"));
      const packed = spawnSync(TAR_COMMAND, ["-czf", tarball, "-C", sourceDirectory, "package"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      assert.equal(packed.error, undefined, packed.error?.message);
      assert.equal(packed.status, 0, packed.stderr);
      assert.throws(
        () => extractPackedFile(tarball, "package/manifest.json", extractedPath, process.env),
        /archive entry is a link/u,
      );
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  },
);

test(
  "does not follow a symbolic-link extraction destination",
  { skip: process.platform === "win32" },
  () => {
    const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-destination-test-"));
    try {
      const sourceDirectory = join(temporaryDirectory, "source");
      const packageDirectory = join(sourceDirectory, "package");
      const tarball = join(temporaryDirectory, "package.tgz");
      const targetPath = join(temporaryDirectory, "outside.json");
      const extractedPath = join(temporaryDirectory, "extracted.json");
      mkdirSync(packageDirectory, { recursive: true });
      writeFileSync(join(packageDirectory, "manifest.json"), "{}");
      const packed = spawnSync(TAR_COMMAND, ["-czf", tarball, "-C", sourceDirectory, "package"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      assert.equal(packed.error, undefined, packed.error?.message);
      assert.equal(packed.status, 0, packed.stderr);
      writeFileSync(targetPath, "outside");
      symlinkSync(targetPath, extractedPath);
      assert.throws(
        () => extractPackedFile(tarball, "package/manifest.json", extractedPath, process.env),
        /destination is not a regular file/u,
      );
      assert.equal(readFileSync(targetPath, "utf8"), "outside");
    } finally {
      rmSync(temporaryDirectory, { recursive: true, force: true });
    }
  },
);

test("rejects a corrupt compressed native archive before checking provenance", () => {
  const directory = mkdtempSync(join(tmpdir(), "sytui-packed-provenance-corrupt-"));
  try {
    const archive = join(directory, "native.tgz");
    writeFileSync(archive, gzipSync(Buffer.from("tar contents")).subarray(0, 12));
    assert.throws(
      () => assertPackedNativeProvenance(archive, process.env),
      /archive decompression failed/u,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("reads native provenance configuration from the packed archive", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-packed-provenance-source-"));
  try {
    const packageDirectory = join(temporaryDirectory, "package");
    mkdirSync(join(packageDirectory, "dist", "native"), { recursive: true });
    writeFileSync(join(packageDirectory, "native-artifacts.json"), "{ invalid json");
    writeFileSync(join(packageDirectory, "native-provenance-schema.json"), "{}");
    writeFileSync(join(packageDirectory, "dist", "native", "manifest.json"), "{}");
    writeFileSync(join(packageDirectory, "dist", "native", "checksums.json"), "{}");
    writeFileSync(join(packageDirectory, "dist", "native", "provenance.json"), "{}");
    writeFileSync(join(packageDirectory, "LICENSE"), "fixture license\n");
    writeFileSync(join(packageDirectory, "THIRD-PARTY-NOTICES"), "fixture notice\n");
    const tarball = packFixture(temporaryDirectory);
    assert.throws(
      () => assertPackedNativeProvenance(tarball, process.env),
      /native artifact config/u,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("reads native provenance schema from the packed archive", () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-packed-provenance-schema-"));
  try {
    const packageDirectory = join(temporaryDirectory, "package");
    mkdirSync(join(packageDirectory, "dist", "native"), { recursive: true });
    writeFileSync(
      join(packageDirectory, "native-artifacts.json"),
      readFileSync(join(REPOSITORY_ROOT, "packages", "sytui-host-node", "native-artifacts.json")),
    );
    writeFileSync(
      join(packageDirectory, "native-provenance-schema.json"),
      JSON.stringify({ ...provenanceSchema, schemaVersion: "invalid" }),
    );
    writeFileSync(join(packageDirectory, "dist", "native", "manifest.json"), "{}");
    writeFileSync(join(packageDirectory, "dist", "native", "checksums.json"), "{}");
    writeFileSync(join(packageDirectory, "dist", "native", "provenance.json"), "{}");
    writeFileSync(join(packageDirectory, "LICENSE"), "fixture license\n");
    writeFileSync(join(packageDirectory, "THIRD-PARTY-NOTICES"), "fixture notice\n");
    const tarball = packFixture(temporaryDirectory);
    assert.throws(
      () => assertPackedNativeProvenance(tarball, process.env),
      /native provenance schema identity is invalid/u,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("rejects duplicate packed member headers", { skip: process.platform === "win32" }, () => {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-pack-check-duplicate-test-"));
  try {
    const sourceDirectory = join(temporaryDirectory, "source");
    const packageDirectory = join(sourceDirectory, "package");
    const rawArchive = join(temporaryDirectory, "package.tar");
    const tarball = join(temporaryDirectory, "package.tgz");
    const extractedPath = join(temporaryDirectory, "extracted.json");
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(join(packageDirectory, "manifest.json"), "{}");
    const packed = spawnSync(TAR_COMMAND, ["-cf", rawArchive, "-C", sourceDirectory, "package"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    assert.equal(packed.error, undefined, packed.error?.message);
    assert.equal(packed.status, 0, packed.stderr);
    const duplicate = spawnSync(
      TAR_COMMAND,
      ["-rf", rawArchive, "-C", sourceDirectory, "package/manifest.json"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    assert.equal(duplicate.error, undefined, duplicate.error?.message);
    assert.equal(duplicate.status, 0, duplicate.stderr);
    writeFileSync(tarball, gzipSync(readFileSync(rawArchive)));
    assert.throws(
      () => extractPackedFile(tarball, "package/manifest.json", extractedPath, process.env),
      /contains duplicate entry/u,
    );
    assert.throws(
      () => assertPackedNativeProvenance(tarball, process.env),
      /contains duplicate entry/u,
    );
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});

test("packed primordial admission does not serialize a successful supervisor", () => {
  assert.doesNotMatch(
    PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
    /JSON\.stringify\(legitimateResult\)/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
    /if \(!legitimateResult\.ok\) \{\s*assert\.fail\(/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
    /serializeCanonicalJson\(\{\s*code: legitimateResult\.error\.code,/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
    /legitimateHost\.dispatch\(\s*serializeCanonicalJson\(\{/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
    /assert\.equal\(legitimateTurn\.error\.code, "SYTUI_COMPONENT_TRAP"\)/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_PRIMORDIAL_CONTRACT,
    /assert\.equal\(legitimateHost\.snapshot\.phase, "failed"\)/u,
  );
});

test("packed lifecycle contract serializes trapped and restarted turns", () => {
  assert.match(
    PACKED_EXTENSION_HOST_CONTRACT,
    /lifecycleHost\.dispatch\(\s*serializeCanonicalJson\(\{/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_CONTRACT,
    /assert\.equal\(lifecycleTurn\.error\.code, "SYTUI_COMPONENT_TRAP"/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_CONTRACT,
    /assert\.equal\(lifecycleHost\.snapshot\.phase, "failed"\)/u,
  );
  assert.match(
    PACKED_EXTENSION_HOST_CONTRACT,
    /const lifecycleSecondTurn = await lifecycleHost\.dispatch\(\s*serializeCanonicalJson\(\{\s*instanceId: "packed\.instance",\s*generation: "2"/u,
  );
});

test("command failures retain native exit and signal evidence", () => {
  const options = { cwd: REPOSITORY_ROOT, env: process.env, label: "controlled command" };
  assert.throws(
    () => runCommand(process.execPath, ["--eval", "process.exit(17)"], options),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /failed with code 17/u);
      assert.equal(error.cause.status, 17);
      assert.equal(error.cause.signal, null);
      assert.equal(Number.isInteger(error.cause.pid), true);
      assert.ok(error.cause.pid > 0);
      return true;
    },
  );
  const args = ["--eval", "process.kill(process.pid, 'SIGTERM')"];
  const reference = spawnSync(process.execPath, args, {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
    timeout: 3000,
  });
  assert.equal(reference.error, undefined);
  assert.notEqual(reference.status, 0);
  assert.equal(reference.stdout, "");
  assert.equal(reference.stderr, "");
  const termination = Object.entries({ signal: reference.signal, code: reference.status }).find(
    ([, value]) => value !== null,
  );
  assert.ok(termination);
  assert.throws(
    () => runCommand(process.execPath, args, options),
    (error) => {
      assert.ok(error instanceof Error);
      assert.equal(error.cause.status, reference.status);
      assert.equal(error.cause.signal, reference.signal);
      assert.equal(Number.isInteger(error.cause.pid), true);
      assert.ok(error.cause.pid > 0);
      assert.ok(error.message.includes(`failed with ${termination[0]} ${termination[1]}`));
      return true;
    },
  );
});
