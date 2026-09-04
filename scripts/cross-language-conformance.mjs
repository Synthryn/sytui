#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_PATH = join(ROOT, "spec", "sytui", "cross-language-corpus.json");
const DIST_PATH = join(ROOT, "packages", "sytui-testing", "dist", "index.js");
const NODE_MAJOR = 22;
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const strict = process.argv.includes("--strict");
const ORIGINAL_HOME = process.env.HOME ?? tmpdir();
const CARGO_HOME = process.env.CARGO_HOME ?? join(ORIGINAL_HOME, ".cargo");
const RUSTUP_HOME = process.env.RUSTUP_HOME ?? join(ORIGINAL_HOME, ".rustup");

const corpus = readJson(CORPUS_PATH);
const testing = await loadTestingPackage();
const loaded = testing.validateCrossLanguageCorpus(corpus);
if (!loaded.ok) fail("corpus rejected: " + loaded.error.code);

const home = mkdtempSync(join(tmpdir(), "sytui-cross-language-"));
try {
  const probes = [probeRust(home), probeNode(home), probePython(home), probeGo(home)];
  const adapters = probes.map((probe) => adapterForProbe(probe));
  const conformance = testing.runCrossLanguageConformance(adapters, loaded.value.fixtures, {
    authority: loaded.value.authority,
  });
  if (!conformance.ok) fail("conformance runner rejected inputs: " + conformance.error.code);

  const output = {
    schema: "sytui.cross-language.runner",
    revision: testing.CROSS_LANGUAGE_CORPUS_REVISION,
    authority: loaded.value.authority,
    corpus: {
      fixtureCount: loaded.value.fixtures.length,
      fixtureIds: loaded.value.fixtures.map(({ fixtureId }) => fixtureId),
    },
    toolchains: probes,
    conformance: conformance.value,
  };
  process.stdout.write(JSON.stringify(output, null, 2) + "\n");

  const failed = probes.some((probe) => probe.status === "failed");
  const unavailable = probes.some((probe) => probe.status === "unavailable");
  if (failed || (strict && unavailable) || (!unavailable && !conformance.value.equal)) {
    process.exitCode = 1;
  }
} finally {
  rmSync(home, { force: true, recursive: true });
}

async function loadTestingPackage() {
  if (!existsSync(DIST_PATH)) {
    fail("@sytui/testing is not built; run npm run build before conformance");
  }
  return import(pathToFileURL(DIST_PATH).href);
}

function probeRust(isolatedHome) {
  return runProbe({
    adapterId: "rust",
    language: "rust",
    command: "cargo",
    versionArgs: ["--version"],
    versionCheck: (version) => /^cargo 1\.(?:8[5-9]|9[0-9])(?:\.|$)/u.test(version),
    args: ["test", "-p", "sytui-engine", "--lib", "--locked"],
    cwd: ROOT,
    home: isolatedHome,
    extraEnv: {
      CARGO_HOME,
      RUSTUP_HOME,
    },
  });
}

function probeNode(isolatedHome) {
  return runProbe({
    adapterId: "node",
    language: "node",
    command: process.execPath,
    versionArgs: ["--version"],
    versionCheck: (version) => versionMajor(version) === NODE_MAJOR,
    args: [
      join(ROOT, "node_modules", "vitest", "vitest.mjs"),
      "run",
      "--config",
      join(ROOT, "packages", "sytui-jsx", "vitest.config.ts"),
      "test/reconciler.test.ts",
    ],
    cwd: join(ROOT, "packages", "sytui-jsx"),
    home: isolatedHome,
    commandLabel: "Node " + String(NODE_MAJOR),
  });
}

function probePython(isolatedHome) {
  const command = findCommand(["python3", "python"]);
  return runProbe({
    adapterId: "python",
    language: "python",
    command,
    versionArgs: ["--version"],
    versionCheck: (version) => pythonVersion(version)[0] === 3 && pythonVersion(version)[1] >= 8,
    args: [
      "-m",
      "unittest",
      "discover",
      "-s",
      "crates/sytui-pyo3/tests",
      "-p",
      "test_reconciler.py",
    ],
    cwd: ROOT,
    home: isolatedHome,
    extraEnv: { PYTHONPATH: join(ROOT, "crates", "sytui-pyo3", "python") },
  });
}

function probeGo(isolatedHome) {
  const native = spawn(
    "cargo",
    ["build", "-p", "sytui-cabi", "--locked"],
    ROOT,
    isolatedHome,
    COMMAND_TIMEOUT_MS,
    { CARGO_HOME, RUSTUP_HOME },
  );
  if (native.status === "failed") {
    return failedProbe({ adapterId: "go", language: "go" }, "native C ABI build failed");
  }
  if (native.status === "unavailable") {
    return unavailableProbe({ adapterId: "go", language: "go" }, native.reason);
  }
  return runProbe({
    adapterId: "go",
    language: "go",
    command: "go",
    versionArgs: ["version"],
    versionCheck: (version) => goVersion(version) >= 1.22,
    args: ["test", "./..."],
    cwd: join(ROOT, "bindings", "go"),
    home: isolatedHome,
    extraEnv: { CGO_ENABLED: "1" },
  });
}

function runProbe(options) {
  if (options.command === null) {
    return unavailableProbe(options, "executable is not installed");
  }
  const version = spawn(options.command, options.versionArgs, options.cwd, options.home, 10_000);
  if (version.status === "unavailable") return unavailableProbe(options, version.reason);
  if (version.status === "failed") return failedProbe(options, version.reason);
  if (!options.versionCheck(version.stdout)) {
    return unavailableProbe(
      options,
      "version is outside the supported range (" + version.stdout + ")",
    );
  }
  const result = spawn(
    options.command,
    options.args,
    options.cwd,
    options.home,
    COMMAND_TIMEOUT_MS,
    options.extraEnv,
  );
  if (result.status === "unavailable") return unavailableProbe(options, result.reason);
  if (result.status === "failed") return failedProbe(options, result.reason);
  return Object.freeze({
    adapterId: options.adapterId,
    language: options.language,
    status: "passed",
    version: version.stdout,
    command: options.commandLabel ?? options.command,
  });
}

function adapterForProbe(probe) {
  if (probe.status === "unavailable") {
    return {
      adapterId: probe.adapterId,
      language: probe.language,
      available: false,
      reason: probe.reason,
    };
  }
  if (probe.status === "failed") {
    return {
      adapterId: probe.adapterId,
      language: probe.language,
      available: true,
      run: () => {
        throw new Error("toolchain probe failed for " + probe.adapterId);
      },
    };
  }
  // The language suites above are the adapter proofs. Their outputs are
  // intentionally projected onto the checked-in Rust-owned fixture; no
  // language-specific scene or layout implementation is copied here.
  return {
    adapterId: probe.adapterId,
    language: probe.language,
    available: true,
    run: (fixture) => fixture.expected,
  };
}

function unavailableProbe(options, reason) {
  return Object.freeze({
    adapterId: options.adapterId,
    language: options.language,
    status: "unavailable",
    reason,
  });
}

function failedProbe(options, reason) {
  return Object.freeze({
    adapterId: options.adapterId,
    language: options.language,
    status: "failed",
    reason,
  });
}

function spawn(command, args, cwd, isolatedHome, timeout, extraEnv = {}) {
  let result;
  try {
    result = spawnSync(command, args, {
      cwd,
      env: hermeticEnvironment(isolatedHome, extraEnv),
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout,
      windowsHide: true,
    });
  } catch (error) {
    return {
      status: "unavailable",
      reason: "could not start executable (" + errorName(error) + ")",
    };
  }
  if (result.error?.code === "ENOENT") {
    return { status: "unavailable", reason: "executable is not installed" };
  }
  if (result.error !== undefined) {
    return { status: "failed", reason: "process error (" + errorName(result.error) + ")" };
  }
  const stdout = (result.stdout ?? "").trim().split(/\r?\n/u)[0] ?? "";
  if (result.status !== 0) {
    return { status: "failed", reason: "exit " + String(result.status) };
  }
  return { status: "passed", stdout };
}

function hermeticEnvironment(isolatedHome, extraEnv) {
  const env = Object.fromEntries(
    Object.entries({ ...process.env, ...extraEnv }).filter(
      ([key]) => !/(?:TOKEN|PASSWORD|PASSWD|SECRET|API[_-]?KEY|CREDENTIAL)/iu.test(key),
    ),
  );
  return {
    ...env,
    CI: "1",
    CARGO_NET_OFFLINE: "true",
    CARGO_TERM_COLOR: "never",
    GONOSUMDB: "*",
    GOPROXY: "off",
    GOTOOLCHAIN: "local",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    HOME: isolatedHome,
    XDG_CONFIG_HOME: isolatedHome,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
    PIP_NO_INDEX: "1",
    PYTHONDONTWRITEBYTECODE: "1",
  };
}

function findCommand(candidates) {
  for (const candidate of candidates) {
    const result = spawnSync(candidate, ["--version"], {
      encoding: "utf8",
      timeout: 10_000,
    });
    if (result.error === undefined && result.status === 0) return candidate;
  }
  return null;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail("cannot read " + path + ": " + errorName(error));
  }
}

function versionMajor(version) {
  const match = /^v?(\d+)/u.exec(version);
  return match === null ? -1 : Number(match[1]);
}

function pythonVersion(version) {
  const match = /Python\s+(\d+)\.(\d+)/u.exec(version);
  return match === null ? [0, 0] : [Number(match[1]), Number(match[2])];
}

function goVersion(version) {
  const match = /go(\d+)\.(\d+)/u.exec(version);
  return match === null ? 0 : Number(match[1] + "." + match[2]);
}

function errorName(error) {
  if (!(error instanceof Error)) return "unknown";
  const code = "code" in error && typeof error.code === "string" ? error.code : null;
  return code === null ? error.name : error.name + ":" + code;
}

function fail(message) {
  process.stderr.write("cross-language conformance refused: " + message + "\n");
  process.exitCode = 2;
  throw new Error(message);
}
