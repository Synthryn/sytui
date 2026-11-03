import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve, win32 } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  assertPackagedClosure,
  createPackagedClosure,
  packagedClosureArchives,
  packagedClosureInventory,
  parseNpmPackOutput,
  resolveNpmInvocation,
  writePackagedClosureManifest,
} from "./packaged-closure.mjs";

const execPath = "C:\\Program Files\\nodejs\\node.exe";
const npmCli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
const regularFile = Object.freeze({ isFile: () => true, isSymbolicLink: () => false });
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function runGit(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writePackage(root, directory, name) {
  const path = join(root, directory);
  mkdirSync(path, { recursive: true });
  writeFileSync(
    join(path, "package.json"),
    `${JSON.stringify({ name, version: "1.0.0", type: "module", files: ["index.js"] }, null, 2)}\n`,
  );
  writeFileSync(join(path, "index.js"), "export const fixture = true;\n");
}

function sourceFixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-packaged-closure-"));
  writePackage(root, "packages/fixture-package", "@fixture/package");
  writePackage(root, "examples/fixture-example", "@example/fixture");
  writeFileSync(join(root, ".gitignore"), "/closure/\n");
  runGit(root, ["init", "--quiet"]);
  runGit(root, ["config", "user.name", "SyTUI Test"]);
  runGit(root, ["config", "user.email", "test@example.invalid"]);
  runGit(root, ["add", ".gitignore", "packages", "examples"]);
  runGit(root, ["commit", "--quiet", "-m", "fixture"]);
  const revision = runGit(root, ["rev-parse", "HEAD"]);
  const closure = createPackagedClosure({
    repositoryRoot: root,
    outputDirectory: join(root, "closure"),
  });
  return { root, revision, closure };
}

function runIsolatedWorkflowVerifier(root, closure, revision) {
  const workflow = readFileSync(join(repositoryRoot, ".github/workflows/ci.yml"), "utf8");
  const copyArguments = workflow.match(
    /^\s+cp (scripts\/packaged-closure\.mjs [^\n]+) "\$CLOSURE_CHECK_ROOT\/scripts\/"$/mu,
  )?.[1];
  assert.ok(copyArguments, "musl closure verifier copy command is missing");

  const isolatedRoot = join(root, "isolated");
  const scriptRoot = join(isolatedRoot, "scripts");
  const closureRoot = join(isolatedRoot, "dist/packaged-closure");
  mkdirSync(scriptRoot, { recursive: true });
  for (const source of copyArguments.split(" ")) {
    copyFileSync(join(repositoryRoot, source), join(scriptRoot, source.slice("scripts/".length)));
  }
  cpSync(closure.directory, closureRoot, { recursive: true });

  const moduleUrl = pathToFileURL(join(scriptRoot, "packaged-closure.mjs")).href;
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { assertPackagedClosure } from ${JSON.stringify(moduleUrl)}; assertPackagedClosure(${JSON.stringify(closureRoot)}, { expectedSourceRevision: process.env.SYTUI_SOURCE_REVISION });`,
    ],
    {
      cwd: isolatedRoot,
      env: { ...process.env, SYTUI_SOURCE_REVISION: revision },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

function windowsFixture({ symlinkPath, reparsePath, reparseTarget, available = npmCli } = {}) {
  const files = new Map();
  let current = available;
  while (true) {
    const entry = current;
    files.set(current, {
      isDirectory: () => entry !== available,
      isFile: () => entry === available,
      isSymbolicLink: () => entry === symlinkPath,
    });
    const parent = win32.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  files.set(execPath, {
    isDirectory: () => false,
    isFile: () => true,
    isSymbolicLink: () => false,
  });
  return {
    lstat(path) {
      const metadata = files.get(path);
      if (metadata === undefined) throw new Error("ENOENT");
      return metadata;
    },
    realpath(path) {
      if (path === reparsePath) return reparseTarget;
      if (!files.has(path)) throw new Error("ENOENT");
      return path;
    },
  };
}

function windowsInvocation(options = {}) {
  const fixture = windowsFixture(options.fixture);
  return resolveNpmInvocation({
    platform: "win32",
    execPath,
    lstat: (path) => fixture.lstat(path),
    realpath: (path) => fixture.realpath(path),
    ...options,
  });
}

function staleRevision(revision) {
  return `${revision[0] === "0" ? "1" : "0"}${revision.slice(1)}`;
}

function withTarGzipGuard(callback) {
  const root = mkdtempSync(join(tmpdir(), "sytui-tar-gzip-guard-"));
  const bin = join(root, "bin");
  const wrapper = join(bin, "tar");
  mkdirSync(bin);
  const realTar = execFileSync("which", ["tar"], { encoding: "utf8" }).trim().split(/\r?\n/u)[0];
  writeFileSync(
    wrapper,
    `#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
if (!args.some((argument) => argument.includes("z"))) process.exit(42);
const result = spawnSync(${JSON.stringify(realTar)}, args, { stdio: "inherit" });
if (result.error) throw result.error;
process.exit(result.status ?? 1);
`,
  );
  chmodSync(wrapper, 0o755);
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${previousPath ?? ""}`;
  try {
    return callback();
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
    rmSync(root, { force: true, recursive: true });
  }
}

void test("resolves a trusted Windows npm CLI with path spaces on non-Windows hosts", () => {
  const seen = [];
  const invocation = windowsInvocation({
    environment: { npm_execpath: "npm-cli.js" },
    lstat: (path) => {
      seen.push(path);
      return windowsFixture().lstat(path);
    },
  });

  assert.deepEqual(invocation, { command: execPath, args: [npmCli] });
  assert.equal(seen.at(-1), npmCli);
  assert.equal(seen.includes("npm-cli.js"), false);
});

void test("canonicalizes a symlinked Windows Node installation before locating npm", () => {
  const linkedExecPath = "C:\\nvm4w\\nodejs\\node.exe";
  const canonicalExecPath = "C:\\Users\\schup\\AppData\\Local\\nvm\\v22.23.2\\node.exe";
  const canonicalNpmCli =
    "C:\\Users\\schup\\AppData\\Local\\nvm\\v22.23.2\\node_modules\\npm\\bin\\npm-cli.js";
  const invocation = windowsInvocation({
    execPath: linkedExecPath,
    fixture: {
      available: canonicalNpmCli,
      reparsePath: linkedExecPath,
      reparseTarget: canonicalExecPath,
    },
  });

  assert.deepEqual(invocation, { command: canonicalExecPath, args: [canonicalNpmCli] });
});
void test("keeps the npm command fallback for direct non-Windows invocation", () => {
  for (const platform of ["darwin", "linux"]) {
    assert.deepEqual(resolveNpmInvocation({ platform }), { command: "npm", args: [] });
  }
});

void test("rejects a relative process executable before resolving a CLI", () => {
  let lstatCalls = 0;
  assert.throws(
    () =>
      resolveNpmInvocation({
        platform: "win32",
        execPath: "node.exe",
        lstat: () => {
          lstatCalls += 1;
          return regularFile;
        },
      }),
    /packaged closure npm CLI is unavailable/u,
  );
  assert.equal(lstatCalls, 0);
});

void test("fails closed for missing, arbitrary, and symlinked npm CLIs", () => {
  const cases = [
    { name: "missing", fixture: { available: "C:\\other\\npm-cli.js" } },
    { name: "symlink", fixture: { symlinkPath: npmCli } },
    {
      name: "arbitrary canonical path",
      fixture: { reparsePath: npmCli, reparseTarget: "C:\\Temp\\untrusted.js" },
    },
    {
      name: "reparse-point parent",
      fixture: {
        reparsePath: "C:\\Program Files\\nodejs\\node_modules\\npm",
        reparseTarget: "D:\\untrusted\\npm",
      },
    },
    {
      name: "relative canonical path",
      fixture: { reparsePath: npmCli, reparseTarget: "npm-cli.js" },
    },
  ];

  for (const { name, fixture } of cases) {
    assert.throws(
      () => windowsInvocation({ fixture }),
      /packaged closure npm CLI is unavailable/u,
      name,
    );
  }
});

void test("binds producer Git HEAD and verifies a source-free closure with an explicit revision", () => {
  const { root, revision, closure } = sourceFixture();
  try {
    assert.equal(closure.manifest.sourceRevision, revision);
    assert.equal(runGit(root, ["status", "--porcelain"]), "");

    writePackage(root, "packages/extra-package", "@fixture/extra");
    assert.throws(
      () =>
        assertPackagedClosure(closure.directory, {
          expectedSourceRevision: revision,
          repositoryRoot: root,
        }),
      /packaged closure packages records are not a complete source set/u,
    );

    rmSync(join(root, ".git"), { force: true, recursive: true });
    rmSync(join(root, "packages"), { force: true, recursive: true });
    rmSync(join(root, "examples"), { force: true, recursive: true });
    assert.equal(
      assertPackagedClosure(closure.directory, { expectedSourceRevision: revision }).manifest
        .sourceRevision,
      revision,
    );
    runIsolatedWorkflowVerifier(root, closure, revision);
    assert.equal(
      packagedClosureArchives(closure.directory, undefined, {
        expectedSourceRevision: revision,
      }).size,
      2,
    );
    assert.throws(
      () => assertPackagedClosure(closure.directory),
      /packaged closure expected source revision is missing or invalid/u,
    );
    assert.throws(
      () =>
        packagedClosureArchives(closure.directory, undefined, {
          expectedSourceRevision: undefined,
        }),
      /packaged closure expected source revision is missing or invalid/u,
    );

    const staleRevisionValue = staleRevision(revision);
    assert.throws(
      () =>
        assertPackagedClosure(closure.directory, { expectedSourceRevision: staleRevisionValue }),
      /packaged closure source revision is stale/u,
    );

    const manifestPath = join(closure.directory, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.sourceRevision = staleRevisionValue;
    const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
    writeFileSync(manifestPath, manifestBytes);
    writeFileSync(
      `${manifestPath}.sha256`,
      `${createHash("sha256").update(manifestBytes).digest("hex")}  manifest.json\n`,
    );
    assert.throws(
      () => assertPackagedClosure(closure.directory, { expectedSourceRevision: revision }),
      /packaged closure source revision is stale/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("rejects valid-byte ABA replacements against the immutable inventory", () => {
  const { root, revision, closure } = sourceFixture();
  const archivePath = join(closure.directory, closure.manifest.packages[0].archive);
  const original = readFileSync(archivePath);
  const expectedInventory = packagedClosureInventory(closure.directory);
  try {
    const replacements = ["first", "second"].map((suffix) => {
      const replacement = `${archivePath}.${suffix}`;
      writeFileSync(replacement, original);
      return replacement;
    });
    for (const replacement of replacements) {
      renameSync(replacement, archivePath);
    }
    assert.throws(
      () =>
        assertPackagedClosure(closure.directory, {
          expectedSourceRevision: revision,
          expectedInventory,
        }),
      /packaged closure .* identity changed/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test(
  "passes explicit gzip mode to every tar operation over packed archives",
  { skip: process.platform === "win32" },
  () => {
    withTarGzipGuard(() => {
      const { root, closure } = sourceFixture();
      try {
        assert.equal(closure.manifest.packages.length, 1);
        assert.equal(closure.manifest.examples.length, 1);
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    });
  },
);

void test("reuses archive validation without trusting stale records or changed bytes", () => {
  const { root, revision, closure } = sourceFixture();
  const originalExec = childProcess.execFileSync;
  let tarCalls = 0;
  childProcess.execFileSync = (command, ...args) => {
    if (command === "tar" || command === "tar.exe") tarCalls += 1;
    return originalExec(command, ...args);
  };
  syncBuiltinESMExports();
  try {
    const options = { expectedSourceRevision: revision };
    assert.equal(packagedClosureArchives(closure.directory, undefined, options).size, 2);
    assert.equal(tarCalls, 0, "unchanged archive semantics are validated once per process");
    const manifest = JSON.parse(readFileSync(join(closure.directory, "manifest.json"), "utf8"));
    const record = manifest.packages[0];
    const originalVersion = record.version;
    record.version = "9.0.0";
    writePackagedClosureManifest(closure.directory, manifest);
    assert.throws(
      () => assertPackagedClosure(closure.directory, options),
      /archive metadata is stale/u,
    );
    record.version = originalVersion;
    const originalManifestDigest = record.packageJsonSha256;
    record.packageJsonSha256 = "0".repeat(64);
    writePackagedClosureManifest(closure.directory, manifest);
    assert.throws(
      () => assertPackagedClosure(closure.directory, options),
      /manifest digest is stale/u,
    );
    record.packageJsonSha256 = originalManifestDigest;
    writePackagedClosureManifest(closure.directory, manifest);
    const path = join(closure.directory, record.archive);
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from("changed")]));
    assert.throws(
      () => assertPackagedClosure(closure.directory, options),
      /archive digest is stale/u,
    );
  } finally {
    childProcess.execFileSync = originalExec;
    syncBuiltinESMExports();
    rmSync(root, { force: true, recursive: true });
  }
});

for (const format of ["ustar", "pax"]) {
  void test(`scans changed ${format} archives after warming the digest cache`, () => {
    const { root, revision, closure } = sourceFixture();
    try {
      const manifest = JSON.parse(readFileSync(join(closure.directory, "manifest.json"), "utf8"));
      const record = manifest.packages[0];
      const staging = join(root, "staging");
      const packageRoot = join(staging, "package");
      mkdirSync(packageRoot, { recursive: true });
      copyFileSync(
        join(root, "packages/fixture-package/package.json"),
        join(packageRoot, "package.json"),
      );
      // Exercise ustar prefixes as well as PAX extended path records.
      const nested = join(packageRoot, "nested".repeat(15));
      mkdirSync(nested);
      const member = join(nested, "member".repeat(12) + ".js");
      const archive = join(closure.directory, record.archive);
      for (const source of [
        "export const valid = true;",
        'void import("@sytui/core/layout.js");',
      ]) {
        writeFileSync(member, source);
        execFileSync(process.platform === "win32" ? "tar.exe" : "tar", [
          `--format=${format}`,
          "-czf",
          archive,
          "-C",
          staging,
          "package",
        ]);
        const bytes = readFileSync(archive);
        record.bytes = bytes.byteLength;
        record.sha256 = createHash("sha256").update(bytes).digest("hex");
        writePackagedClosureManifest(closure.directory, manifest);
        const verify = () =>
          assertPackagedClosure(closure.directory, { expectedSourceRevision: revision });
        if (source.startsWith("export")) {
          assert.equal(verify().manifest.packages.length, 1);
          assert.equal(verify().manifest.packages.length, 1);
        } else {
          assert.throws(verify, /removed module layout/u);
          assert.throws(verify, /removed module layout/u);
        }
      }
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
}

void test("parses both npm pack JSON formats and still selects exactly one named archive", () => {
  const entry = { manifest: { name: "@fixture/package" } };
  const record = { filename: "fixture-package-1.0.0.tgz" };

  assert.equal(parseNpmPackOutput(JSON.stringify([record]), entry), record.filename);
  assert.equal(
    parseNpmPackOutput(JSON.stringify({ [entry.manifest.name]: record }), entry),
    record.filename,
  );

  for (const output of [
    "[]",
    JSON.stringify([record, record]),
    JSON.stringify({}),
    JSON.stringify({ "@fixture/other": record }),
    JSON.stringify({ [entry.manifest.name]: record, "@fixture/other": record }),
    JSON.stringify({ [entry.manifest.name]: { filename: "" } }),
    JSON.stringify({ [entry.manifest.name]: {} }),
  ]) {
    assert.throws(() => parseNpmPackOutput(output, entry), /returned no archive/u, output);
  }
  assert.throws(() => parseNpmPackOutput("not json", entry), /npm pack output is invalid/u);
});
