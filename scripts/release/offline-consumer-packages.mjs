import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  externalPackageDirectories,
  withUnlinkedCopy,
} from "../../packages/sytui/scripts/pack-registry.mjs";
import { packageEntries } from "../../packages/sytui/scripts/pack-smoke-support.mjs";

/** The tarball name in `npm pack --json`: npm 10 prints an array, npm 12 an object keyed by name. */
export function packedFilename(output) {
  return Object.values(JSON.parse(output))[0]?.filename;
}

/**
 * Packs every third-party package the given SyTUI packages need from this checkout's installed
 * dependencies, so an offline consumer installs them as `file:` tarballs: no registry, no npm cache.
 * Returns `{ name: "file:<tarball>" }` to merge into the consumer's `dependencies`.
 */
export function packExternalDependencies(packageNames, destination) {
  mkdirSync(destination, { recursive: true });
  const windows = process.platform === "win32";
  const dependencies = {};
  for (const [name, directory] of externalPackageDirectories(packageNames, packageEntries())) {
    const output = withUnlinkedCopy(directory, (unlinked) =>
      execFileSync(
        windows ? "npm.cmd" : "npm",
        [
          "pack",
          "--ignore-scripts",
          "--pack-destination",
          destination,
          "--json",
          "--loglevel=error",
        ],
        {
          cwd: unlinked,
          encoding: "utf8",
          shell: windows,
          env: { ...process.env, COREPACK_ENABLE_STRICT: "0" },
        },
      ),
    );
    const filename = packedFilename(output);
    if (typeof filename !== "string") throw new Error(`npm pack did not archive ${name}`);
    dependencies[name] = `file:${join(destination, filename)}`;
  }
  return dependencies;
}
