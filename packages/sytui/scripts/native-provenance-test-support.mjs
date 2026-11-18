import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative, resolve, win32 } from "node:path";
import { tmpdir } from "node:os";
import { nativeBuildInputPaths } from "./native-provenance.mjs";

export const REPOSITORY_ROOT = resolve(import.meta.dirname, "../../..");
export const HOST_ROOT = join(REPOSITORY_ROOT, "packages/sytui");
export const INVENTORY_PATH = join(HOST_ROOT, "native-dependency-inventory.json");
export const NOTICE_PATH = join(REPOSITORY_ROOT, "THIRD-PARTY-NOTICES");
export const CONFIG = JSON.parse(readFileSync(join(HOST_ROOT, "native-artifacts.json"), "utf8"));
const TEST_PATH = process.env.PATH ?? "";

export function testEnvironment(home, overrides = {}) {
  return {
    PATH: TEST_PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...overrides,
  };
}

export function digestFileRecord(path, logicalPath) {
  const bytes = readFileSync(path);
  return {
    path: logicalPath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.byteLength,
  };
}

export function rebindBuildRecord(metadata, field, path) {
  const bytes = readFileSync(path);
  const digest = createHash("sha256").update(bytes).digest("hex");
  metadata.buildRecords[field].sha256 = digest;
  metadata.buildRecords[field].bytes = bytes.byteLength;
  metadata[`${field}Sha256`] = digest;
}

export function createCommittedSourceFixture(prefix) {
  const fixture = mkdtempSync(join(tmpdir(), `${prefix}-`));
  const fixedInputs = [
    "packages/sytui/native-artifacts.json",
    "packages/sytui/native-dependency-inventory.json",
    "packages/sytui/native-license-sources.json",
    "packages/sytui/scripts/build-native.mjs",
    "packages/sytui/scripts/native-provenance.mjs",
    "packages/sytui/scripts/native-provenance-inventory.mjs",
    "scripts/lib/canonical-json.mjs",
    "spec/sytui/native-slice-manifest.json",
    "spec/sytui/manifest.json",
    "LICENSE",
    "THIRD-PARTY-NOTICES",
  ];
  const inputPaths = [
    ...nativeBuildInputPaths().map((path) => relative(REPOSITORY_ROOT, path)),
    ...fixedInputs,
  ];
  const fixtureEnvironment = testEnvironment(fixture);
  try {
    for (const inputPath of new Set(inputPaths)) {
      const sourcePath = join(REPOSITORY_ROOT, inputPath);
      assert.ok(existsSync(sourcePath), inputPath);
      const fixturePath = join(fixture, inputPath);
      mkdirSync(dirname(fixturePath), { recursive: true });
      cpSync(sourcePath, fixturePath, { recursive: true });
    }
    execFileSync("git", ["init", "--quiet"], {
      cwd: fixture,
      env: fixtureEnvironment,
      stdio: "ignore",
    });
    execFileSync("git", ["add", "--all"], {
      cwd: fixture,
      env: fixtureEnvironment,
      stdio: "ignore",
    });
    // Automatic maintenance may detach and outlive this temporary repository.
    execFileSync(
      "git",
      [
        "-c",
        "user.email=sytui-test@example.invalid",
        "-c",
        "user.name=SyTUI test fixture",
        "-c",
        "maintenance.auto=false",
        "commit",
        "--quiet",
        "-m",
        "fixture",
      ],
      {
        cwd: fixture,
        env: {
          ...fixtureEnvironment,
          GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z",
          GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z",
        },
        stdio: "ignore",
      },
    );
    return realpathSync(fixture);
  } catch (error) {
    rmSync(fixture, { force: true, recursive: true });
    throw error;
  }
}

export function missingPathError() {
  const error = new Error("missing");
  error.code = "ENOENT";
  return error;
}

export function windowsFixture(availablePath, { symlinkPath, reparsePath, reparseTarget } = {}) {
  const files = new Map();
  let current = availablePath;
  while (true) {
    const entry = current;
    files.set(current, {
      isDirectory: () => entry !== availablePath,
      isFile: () => entry === availablePath,
      isSymbolicLink: () => entry === symlinkPath,
    });
    const parent = win32.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const lstatPaths = [];
  const realpathPaths = [];
  return {
    lstat(path) {
      lstatPaths.push(path);
      const metadata = files.get(path);
      if (metadata === undefined) throw missingPathError();
      return metadata;
    },
    lstatPaths,
    realpath(path) {
      realpathPaths.push(path);
      if (path === reparsePath) return reparseTarget;
      if (!files.has(path)) throw missingPathError();
      return path;
    },
    realpathPaths,
  };
}
