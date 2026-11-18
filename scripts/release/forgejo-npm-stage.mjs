#!/usr/bin/env node
// Restages the verified packaged closure for the private Forgejo npm registry:
// one lockstep version, no `private`. Source manifests stay private at 0.0.0.
// `--verify` installs the staged tarball into a clean consumer and draws a frame with it.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertPackagedClosure,
  resolveNpmInvocation,
  sourceRevision,
} from "./packaged-closure.mjs";
import { CANONICAL_RELEASE_PACKAGE_NAMES } from "./release-package-contract.mjs";
import { withNativeOptionalDependencies } from "../../packages/sytui/scripts/native-optional-dependencies.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const REGISTRY_PATTERN = /^https:\/\/[^\s/]+\/api\/packages\/[^\s/]+\/npm\/$/u;
const NAMES = new Set(CANONICAL_RELEASE_PACKAGE_NAMES);
/** The React the consumer installs: the version this package is built and tested against. */
const REACT_VERSION = JSON.parse(
  readFileSync(join(ROOT, "packages", "sytui", "package.json"), "utf8"),
).devDependencies.react;
const PROBE_TEXT = "consumer frame ok";

/** The `native/<cell>` packages that carry a staged binary (`scripts/build/native-packages.mjs`). */
function stagedNativePackages() {
  const root = join(ROOT, "native");
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(root, entry.name, "dist/native")))
    .map((entry) => ({
      directory: join(root, entry.name),
      name: JSON.parse(readFileSync(join(root, entry.name, "package.json"), "utf8")).name,
    }));
}

const isNativeName = (name) => name.startsWith("@sytui/native-");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: "pipe", ...options });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  }
  return result.stdout;
}

function npm(args, options) {
  const invocation = resolveNpmInvocation({ execPath: process.execPath });
  return run(invocation.command, [...invocation.args, ...args], {
    ...options,
    env: { ...process.env, COREPACK_ENABLE_STRICT: "0", ...options?.env },
  });
}

export function stagedManifest(manifest, { version, registry, repository, natives }) {
  if (!NAMES.has(manifest.name) && !isNativeName(manifest.name)) {
    throw new Error(`not a published package: ${manifest.name}`);
  }
  const staged = { ...manifest, version, publishConfig: { registry, tag: "alpha" } };
  delete staged.private;
  if (repository !== undefined) staged.repository = { type: "git", url: repository };
  return withNativeOptionalDependencies(staged, natives, version);
}

function stage({ closure, version, registry, out, repository }) {
  if (!VERSION_PATTERN.test(version)) throw new Error(`invalid version: ${version}`);
  if (!REGISTRY_PATTERN.test(registry)) throw new Error(`invalid registry URL: ${registry}`);
  const verified = assertPackagedClosure(closure, {
    expectedSourceRevision: sourceRevision(ROOT),
    repositoryRoot: ROOT,
  });
  mkdirSync(out, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), "sytui-forgejo-stage-"));
  const records = [];
  const natives = stagedNativePackages();
  try {
    for (const record of verified.manifest.packages) {
      if (!NAMES.has(record.name)) continue;
      const directory = join(work, record.name.replace(/\W/gu, "-"));
      mkdirSync(directory);
      run("tar", ["-xzf", join(verified.directory, record.archive), "-C", directory]);
      const manifestPath = join(directory, "package", "package.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const staged = stagedManifest(manifest, {
        version,
        registry,
        repository,
        natives: natives.map((native) => native.name),
      });
      writeFileSync(manifestPath, `${JSON.stringify(staged, null, 2)}\n`);
      const [{ filename }] = JSON.parse(
        npm(["pack", "--ignore-scripts", "--json", "--pack-destination", out], {
          cwd: join(directory, "package"),
        }),
      );
      const bytes = readFileSync(join(out, filename));
      records.push({
        name: record.name,
        file: filename,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
    }
    for (const native of natives) {
      const directory = join(work, native.name.replace(/\W/gu, "-"));
      cpSync(native.directory, directory, { recursive: true });
      const manifestPath = join(directory, "package.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      writeFileSync(
        manifestPath,
        `${JSON.stringify(stagedManifest(manifest, { version, registry, repository, natives: [] }), null, 2)}\n`,
      );
      const [{ filename }] = JSON.parse(
        npm(["pack", "--ignore-scripts", "--json", "--pack-destination", out], { cwd: directory }),
      );
      records.push({
        name: native.name,
        file: filename,
        sha256: createHash("sha256")
          .update(readFileSync(join(out, filename)))
          .digest("hex"),
      });
    }
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
  if (records.length !== NAMES.size + natives.length) {
    throw new Error("closure is missing published packages");
  }
  writeFileSync(
    join(out, "stage.json"),
    `${JSON.stringify({ version, packages: records }, null, 2)}\n`,
  );
  process.stdout.write(`staged ${String(records.length)} packages at ${version}\n`);
}

function verify({ out }) {
  const { version, packages } = JSON.parse(readFileSync(join(out, "stage.json"), "utf8"));
  const files = new Map(packages.map((entry) => [entry.name, resolve(out, entry.file)]));
  const nativeNames = packages
    .map((entry) => entry.name)
    .filter(isNativeName)
    .toSorted((a, b) => a.localeCompare(b));
  if (nativeNames.length === 0) throw new Error("no native package was staged");
  for (const entry of packages) {
    const manifest = JSON.parse(
      run("tar", ["-xOzf", files.get(entry.name), "package/package.json"]),
    );
    if (manifest.private !== undefined || manifest.version !== version) {
      throw new Error(`${entry.name} is not a publishable ${version} manifest`);
    }
    const expected = isNativeName(entry.name)
      ? undefined
      : Object.fromEntries(nativeNames.map((n) => [n, version]));
    if (JSON.stringify(manifest.optionalDependencies) !== JSON.stringify(expected)) {
      throw new Error(`${entry.name} native optional dependencies are not the staged native set`);
    }
    if (Object.keys(manifest.dependencies ?? {}).some((name) => name.startsWith("@sytui/"))) {
      throw new Error(`${entry.name} depends on an internal package`);
    }
  }
  const consumer = mkdtempSync(join(tmpdir(), "sytui-forgejo-consumer-"));
  try {
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify({
        name: "sytui-alpha-consumer",
        private: true,
        type: "module",
        dependencies: { sytui: `file:${files.get("sytui")}`, react: REACT_VERSION },
        // The staged natives are not on any registry yet; resolve them from their tarballs.
        overrides: Object.fromEntries(nativeNames.map((n) => [n, `file:${files.get(n)}`])),
      }),
    );
    npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock"], {
      cwd: consumer,
    });
    // Importing the package never opens the native addon; drawing a frame does. A tarball
    // without an addon for this platform, or with a broken one, fails here.
    const probe = `
      const { createElement } = await import("react");
      const { render } = await import("sytui/testing");
      const view = await render(createElement("text", null, "${PROBE_TEXT}"), { columns: 40, rows: 4 });
      const frame = view.frame();
      await view.unmount();
      if (!frame.includes("${PROBE_TEXT}")) process.exit(1);
      console.log(frame.trim());`;
    process.stdout.write(
      run(process.execPath, ["--input-type=module", "-e", probe], { cwd: consumer }),
    );
  } finally {
    rmSync(consumer, { force: true, recursive: true });
  }
}

function option(name) {
  const prefix = `--${name}=`;
  return process.argv.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    const out = resolve(option("out") ?? "dist/forgejo-npm");
    if (process.argv.includes("--verify")) verify({ out });
    else {
      stage({
        closure: option("closure") ?? "dist/packaged-closure",
        version: option("version") ?? "",
        registry: option("registry") ?? "",
        repository: option("repository"),
        out,
      });
    }
  } catch (error) {
    process.stderr.write(
      `forgejo-npm-stage: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
