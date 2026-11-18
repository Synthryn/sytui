import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * The job's offline npm cache holds the tarballs `npm ci` fetched but no packuments, so a bare
 * lockfile-less resolve cannot find react or sytui's dependencies. Seed the consumer lockfile from
 * the repository lockfile (registry URL + integrity per package) so npm installs straight from that
 * cache. The consumer's `package.json` must already exist in `consumerDirectory`; every
 * `file:` dependency in it needs its source package directory in `packageDirectories`.
 */
export function writeOfflineConsumerLock(consumerDirectory, packageDirectories) {
  const repository = JSON.parse(readFileSync(join(REPOSITORY_ROOT, "package-lock.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(consumerDirectory, "package.json"), "utf8"));
  const packages = {};
  for (const [path, entry] of Object.entries(repository.packages)) {
    if (path.startsWith("node_modules/") && entry.link !== true) packages[path] = entry;
  }
  for (const [name, directory] of Object.entries(packageDirectories)) {
    const { version, dependencies, optionalDependencies, peerDependencies, engines } = JSON.parse(
      readFileSync(join(directory, "package.json"), "utf8"),
    );
    packages[`node_modules/${name}`] = {
      version,
      resolved: manifest.dependencies[name],
      dependencies,
      optionalDependencies,
      peerDependencies,
      engines,
    };
  }
  packages[""] = { name: manifest.name, dependencies: manifest.dependencies };
  writeFileSync(
    join(consumerDirectory, "package-lock.json"),
    `${JSON.stringify({ name: manifest.name, lockfileVersion: 3, requires: true, packages }, null, 2)}\n`,
  );
}
