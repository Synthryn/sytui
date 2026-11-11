#!/usr/bin/env node
// Restages the verified packaged closure for the private Forgejo npm registry:
// one lockstep version, exact internal pins, no `private`. Source manifests stay
// private at 0.0.0. `--verify` installs the staged tarballs into a clean consumer.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
const DEPENDENCY_FIELDS = ["dependencies", "optionalDependencies", "peerDependencies"];
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const REGISTRY_PATTERN = /^https:\/\/[^\s/]+\/api\/packages\/[^\s/]+\/npm\/$/u;
const NAMES = new Set(CANONICAL_RELEASE_PACKAGE_NAMES);

function nativePackageNames() {
  const root = join(ROOT, "native");
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => JSON.parse(readFileSync(join(root, entry.name, "package.json"), "utf8")).name);
}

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
  return run(invocation.command, [...invocation.args, ...args], options);
}

export function stagedManifest(manifest, { version, registry, repository }) {
  if (!NAMES.has(manifest.name)) throw new Error(`not a published package: ${manifest.name}`);
  const staged = { ...manifest, version, publishConfig: { registry, tag: "alpha" } };
  delete staged.private;
  if (repository !== undefined) staged.repository = { type: "git", url: repository };
  for (const field of DEPENDENCY_FIELDS) {
    if (staged[field] === undefined) continue;
    staged[field] = Object.fromEntries(
      Object.entries(staged[field]).map(([name, range]) => {
        if (!NAMES.has(name)) return [name, range];
        if (range !== manifest.version) {
          throw new Error(
            `${manifest.name} pins ${name}@${String(range)}, expected ${manifest.version}`,
          );
        }
        return [name, version];
      }),
    );
  }
  return withNativeOptionalDependencies(staged, nativePackageNames(), version);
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
  try {
    for (const record of verified.manifest.packages) {
      if (!NAMES.has(record.name)) continue;
      const directory = join(work, record.name.replace(/\W/gu, "-"));
      mkdirSync(directory);
      run("tar", ["-xzf", join(verified.directory, record.archive), "-C", directory]);
      const manifestPath = join(directory, "package", "package.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
      const staged = stagedManifest(manifest, { version, registry, repository });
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
  } finally {
    rmSync(work, { force: true, recursive: true });
  }
  if (records.length !== NAMES.size) throw new Error("closure is missing published packages");
  writeFileSync(
    join(out, "stage.json"),
    `${JSON.stringify({ version, packages: records }, null, 2)}\n`,
  );
  process.stdout.write(`staged ${String(records.length)} packages at ${version}\n`);
}

function verify({ out }) {
  const { version, packages } = JSON.parse(readFileSync(join(out, "stage.json"), "utf8"));
  const files = new Map(packages.map((entry) => [entry.name, resolve(out, entry.file)]));
  for (const entry of packages) {
    const manifest = JSON.parse(
      run("tar", ["-xOzf", files.get(entry.name), "package/package.json"]),
    );
    if (manifest.private !== undefined || manifest.version !== version) {
      throw new Error(`${entry.name} is not a publishable ${version} manifest`);
    }
    for (const field of DEPENDENCY_FIELDS) {
      for (const [name, range] of Object.entries(manifest[field] ?? {})) {
        if (NAMES.has(name) && range !== version) {
          throw new Error(`${entry.name} pins ${name}@${range}, expected ${version}`);
        }
      }
    }
  }
  const consumer = mkdtempSync(join(tmpdir(), "sytui-forgejo-consumer-"));
  try {
    const spec = (name) => `file:${files.get(name)}`;
    writeFileSync(
      join(consumer, "package.json"),
      JSON.stringify({
        name: "sytui-alpha-consumer",
        private: true,
        type: "module",
        dependencies: { sytui: spec("sytui") },
        // Internal packages resolve to the staged tarballs, never the registry.
        overrides: Object.fromEntries([...files.keys()].map((name) => [name, spec(name)])),
      }),
    );
    npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock"], {
      cwd: consumer,
    });
    const probe = `
      const sytui = await import("sytui");
      const hostNode = await import("@sytui/host-node");
      if (Object.keys(sytui).length === 0 || Object.keys(hostNode).length === 0) process.exit(1);
      console.log("consumer import ok");`;
    process.stdout.write(
      run(process.execPath, ["--input-type=module", "-e", probe], { cwd: consumer }),
    );
    const installed = readdirSync(join(consumer, "node_modules", "@sytui"));
    if (installed.length === 0) throw new Error("no internal packages were installed");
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
