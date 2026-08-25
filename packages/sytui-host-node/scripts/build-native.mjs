#!/usr/bin/env node

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const PROFILE = process.env.SYTUI_NATIVE_PROFILE === "debug" ? "debug" : "release";
const CARGO_TARGET_ROOT = process.env.CARGO_TARGET_DIR
  ? resolve(REPOSITORY_ROOT, process.env.CARGO_TARGET_DIR)
  : join(REPOSITORY_ROOT, "target");
const CARGO_TARGET = process.env.CARGO_BUILD_TARGET;
const TARGET_ROOT =
  CARGO_TARGET === undefined ? CARGO_TARGET_ROOT : join(CARGO_TARGET_ROOT, CARGO_TARGET);
const BUILD_ROOT = join(TARGET_ROOT, PROFILE);
const ARTIFACT_ROOT = join(PACKAGE_ROOT, "dist", "native");
const ARTIFACT_PATH = join(ARTIFACT_ROOT, "sytui-napi.node");

const nativeLibraryNames = {
  darwin: ["libsytui_napi.dylib", "sytui_napi.dylib"],
  linux: ["libsytui_napi.so", "sytui_napi.so"],
  win32: ["sytui_napi.dll", "libsytui_napi.dll"],
};

const candidates = nativeLibraryNames[process.platform];
if (candidates === undefined) {
  throw new Error(
    `SYTUI_NATIVE_PLATFORM_UNSUPPORTED: no sytui-napi artifact mapping for ${process.platform}`,
  );
}

const args = ["build", "--locked", "--package", "sytui-napi"];
if (PROFILE === "release") args.push("--release");

const result = spawnSync("cargo", args, {
  cwd: REPOSITORY_ROOT,
  env: process.env,
  stdio: "inherit",
  windowsHide: true,
});
if (result.error !== undefined) throw result.error;
if (result.status !== 0) {
  throw new Error(`SYTUI_NATIVE_BUILD_FAILED: cargo exited with ${String(result.status)}`);
}

const sourcePath = candidates
  .map((name) => join(BUILD_ROOT, name))
  .find((path) => existsSync(path));
if (sourcePath === undefined) {
  throw new Error(
    `SYTUI_NATIVE_ARTIFACT_MISSING: cargo produced no sytui-napi library in ${BUILD_ROOT}`,
  );
}

mkdirSync(ARTIFACT_ROOT, { recursive: true });
copyFileSync(sourcePath, ARTIFACT_PATH);
process.stdout.write(`native: ${ARTIFACT_PATH.slice(REPOSITORY_ROOT.length + 1)}\n`);
