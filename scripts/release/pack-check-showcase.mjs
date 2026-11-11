#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertPackedRemoval } from "../check/check-removal.mjs";
import { packagedClosureArchives } from "./packaged-closure.mjs";

const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const TAR_COMMAND = process.platform === "win32" ? "tar.exe" : "tar";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ARCHIVE_TEXT_FILE =
  /\.(?:[cm]?(?:js|ts|jsx|tsx)|d\.[cm]?ts|css|json|map|md|mdx|toml|ya?ml)$/u;

function run(command, args, cwd, environment) {
  return execFileSync(command, args, {
    cwd,
    env: environment,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function targetDirectory(directory) {
  const requested = directory ?? process.env.npm_package_json ?? process.cwd();
  const resolved = resolve(requested);
  return basename(resolved) === "package.json" ? dirname(resolved) : resolved;
}

function readManifest(directory) {
  const path = join(directory, "package.json");
  if (!existsSync(path)) throw new Error(`showcase package manifest is missing: ${path}`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (cause) {
    throw new Error(`showcase package manifest is invalid: ${path}`, { cause });
  }
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    typeof manifest.name !== "string" ||
    manifest.name !== "sytui-showcase"
  ) {
    throw new Error(`not the SyTUI showcase package: ${directory}`);
  }
  return Object.freeze({ path, directory, manifest });
}

function archiveFiles(archive, environment) {
  return new Set(
    run(TAR_COMMAND, ["-tf", archive], ROOT, environment).split(/\r?\n/u).filter(Boolean),
  );
}

function archiveContents(archive, files, environment) {
  const contents = new Map();
  for (const path of files) {
    if (!ARCHIVE_TEXT_FILE.test(path)) continue;
    const bytes = Buffer.from(run(TAR_COMMAND, ["-xOf", archive, path], ROOT, environment));
    if (bytes.includes(0)) continue;
    contents.set(path, bytes.toString("utf8"));
  }
  return contents;
}

export function assertShowcaseArchive(name, archive, environment = process.env) {
  const files = archiveFiles(archive, environment);
  assertPackedRemoval(name, files, archiveContents(archive, files, environment));
}

export function runShowcasePackCheck(directory) {
  const entry = readManifest(targetDirectory(directory));
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-showcase-pack-check-"));
  const environment = {
    ...process.env,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_loglevel: "error",
    npm_config_progress: "false",
    npm_config_update_notifier: "false",
  };
  try {
    const closureDirectory = process.env.SYTUI_PACKAGED_CLOSURE_DIR;
    const closureArchive =
      closureDirectory === undefined
        ? undefined
        : packagedClosureArchives(closureDirectory).get(entry.manifest.name);
    let archive = closureArchive;
    if (archive === undefined) {
      mkdirSync(join(temporaryDirectory, "packs"), { recursive: true });
      const output = run(
        NPM_COMMAND,
        [
          "pack",
          "--ignore-scripts",
          "--pack-destination",
          join(temporaryDirectory, "packs"),
          "--json",
          "--loglevel=error",
        ],
        entry.directory,
        environment,
      );
      let records;
      try {
        records = JSON.parse(output);
      } catch (cause) {
        throw new Error(`showcase ${entry.manifest.name} returned invalid npm metadata`, { cause });
      }
      const filename = records?.[0]?.filename;
      if (typeof filename !== "string" || filename.length === 0) {
        throw new Error(`showcase ${entry.manifest.name} returned no archive`);
      }
      archive = join(temporaryDirectory, "packs", filename);
    }
    assertShowcaseArchive(entry.manifest.name, archive, environment);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
  process.stdout.write(`sytui-pack: ${entry.manifest.name} removal inventory verified\n`);
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    runShowcasePackCheck(process.argv[2]);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    process.stderr.write(`sytui-pack: ${message}\n`);
    process.exitCode = 1;
  }
}
