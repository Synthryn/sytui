#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rustDevEnvironment } from "../../../scripts/build/cargo-dev.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const PROFILE = process.env.SYTUI_TEST_NATIVE_PROFILE === "release" ? "release" : "debug";
const TARGET = process.env.CARGO_BUILD_TARGET?.trim();
const TARGET_ROOT = resolve(REPOSITORY_ROOT, process.env.CARGO_TARGET_DIR?.trim() || "target");
const EXECUTABLE = process.platform === "win32" ? "sytui-native-test.exe" : "sytui-native-test";
const HELPER_PROTOCOL_REVISION = Object.freeze({ major: 0, minor: 3 });
const ARTIFACT = join(TARGET_ROOT, ...(TARGET === undefined ? [] : [TARGET]), PROFILE, EXECUTABLE);
const PROVENANCE = `${ARTIFACT}.provenance.json`;
const SHA256 = /^[a-f0-9]{64}$/u;

function fail(message) {
  throw new Error(`SYTUI_NATIVE_TEST_BUILD_FAILED: ${message}`);
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const cargoArgs = [
  "build",
  "--locked",
  "--no-default-features",
  "--package",
  "sytui-native-test",
  ...(TARGET === undefined ? [] : ["--target", TARGET]),
  ...(PROFILE === "release" ? ["--release"] : []),
];
const cargoEnvironment = rustDevEnvironment({
  ...process.env,
  // With debug information the executable is three times as large as `createNativeTestHelper` takes.
  CARGO_PROFILE_DEV_DEBUG: "0",
  ...(process.env.SYTUI_LOCAL_VALIDATION_LIMITS === "1" ? { CARGO_BUILD_JOBS: "1" } : {}),
});
const built = spawnSync("cargo", cargoArgs, {
  cwd: REPOSITORY_ROOT,
  env: cargoEnvironment,
  stdio: "inherit",
});
if (built.error !== undefined) fail(built.error.message);
if (built.status !== 0) fail(`cargo exited with ${String(built.status)}`);

const bytes = readFileSync(ARTIFACT);
const artifactDigest = digest(bytes);
const handshakeRun = spawnSync(ARTIFACT, [], {
  cwd: REPOSITORY_ROOT,
  encoding: "utf8",
  input: "",
  maxBuffer: 1024 * 1024,
});
if (handshakeRun.error !== undefined) fail(handshakeRun.error.message);
if (handshakeRun.status !== 0) {
  fail(
    `helper handshake exited with ${String(handshakeRun.status)}: ${handshakeRun.stderr.trim()}`,
  );
}
const line = handshakeRun.stdout.split(/\r?\n/u)[0];
let handshake;
try {
  handshake = JSON.parse(line);
} catch (error) {
  fail(
    `helper handshake is invalid JSON (${error instanceof Error ? error.message : "parse failed"})`,
  );
}
if (
  !record(handshake) ||
  handshake.kind !== "ready" ||
  handshake.protocol !== "sytui-native-test" ||
  !record(handshake.artifact) ||
  handshake.artifact.kind !== "executable" ||
  handshake.artifact.digest !== artifactDigest ||
  handshake.artifact.bytes !== bytes.byteLength ||
  !record(handshake.build) ||
  handshake.build.digest !== handshake.buildDigest ||
  typeof handshake.build.sourceDigest !== "string" ||
  !SHA256.test(handshake.build.sourceDigest) ||
  typeof handshake.build.compilerVersion !== "string" ||
  handshake.build.compilerVersion.length === 0 ||
  typeof handshake.build.compilerDigest !== "string" ||
  !SHA256.test(handshake.build.compilerDigest) ||
  handshake.build.target !== (TARGET ?? rustHostTarget()) ||
  handshake.build.profile !== PROFILE ||
  handshake.protocolRevision?.major !== HELPER_PROTOCOL_REVISION.major ||
  handshake.protocolRevision?.minor !== HELPER_PROTOCOL_REVISION.minor ||
  typeof handshake.buildDigest !== "string" ||
  !SHA256.test(handshake.buildDigest)
) {
  fail("helper handshake does not attest the built executable");
}

const provenance = {
  schema: "sytui.native-test-helper:0.1",
  artifact: realpathSync(ARTIFACT),
  sha256: artifactDigest,
  bytes: statSync(ARTIFACT).size,
  buildDigest: handshake.buildDigest,
  sourceDigest: handshake.build.sourceDigest,
  compilerVersion: handshake.build.compilerVersion,
  compilerDigest: handshake.build.compilerDigest,
  target: handshake.build.target,
  profile: PROFILE,
  cargoArgs,
  cargoEnvironment: Object.fromEntries(
    [
      "CARGO_BUILD_JOBS",
      "CARGO_INCREMENTAL",
      "CARGO_PROFILE_DEV_DEBUG",
      "CARGO_PROFILE_DEV_CODEGEN_UNITS",
      "CARGO_PROFILE_TEST_DEBUG",
      "CARGO_PROFILE_TEST_CODEGEN_UNITS",
    ].flatMap((key) => (cargoEnvironment[key] === undefined ? [] : [[key, cargoEnvironment[key]]])),
  ),
  protocol: handshake.protocol,
  protocolRevision: handshake.protocolRevision,
  productionPackageExcluded: true,
};
writeFileSync(PROVENANCE, `${JSON.stringify(provenance, null, 2)}\n`);
process.stdout.write(`${ARTIFACT}\n`);

function rustHostTarget() {
  const output = spawnSync("rustc", ["-vV"], { encoding: "utf8" });
  if (output.error !== undefined || output.status !== 0) fail("rustc host target is unavailable");
  const host = output.stdout.match(/^host: (.+)$/mu)?.[1];
  if (host === undefined) fail("rustc host target is malformed");
  return host;
}
