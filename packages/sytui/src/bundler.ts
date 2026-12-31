/**
 * `@synthryn/sytui/bundler`: what a bundled app needs beside its bundle.
 *
 * @packageDocumentation
 * @beta
 */
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { packageRoot } from "./host/package-root.ts";
import { isRecord } from "./runtime/guards.ts";

/** Files a package manager leaves in a `node_modules` it installed. */
const INSTALL_MARKERS = [".pnpm", ".modules.yaml", ".package-lock.json", ".yarn-state.yml"];

/** Where `name` resolves from `directory`, as Node looks it up, with or without an `exports` map. */
function installed(name: string, directory: string): string | undefined {
  for (let from = directory; ; from = dirname(from)) {
    const candidate = join(from, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(from) === from) return undefined;
  }
}

/**
 * Makes a bundled application run from its output directory alone: copies SyTUI, this platform's
 * native package and their dependencies into `outputDirectory/node_modules`. Bundle the
 * application with `react` external, so it and SyTUI share the one copy written here. The result
 * runs on the platform it was written on.
 */
export function writeRuntimeAssets(outputDirectory: string): void {
  const modules = join(outputDirectory, "node_modules");
  if (INSTALL_MARKERS.some((marker) => existsSync(join(modules, marker)))) {
    throw new Error(
      `${outputDirectory} is an installed project; write runtime assets to the bundle's own output directory`,
    );
  }
  const placed = new Map<string, string>();
  const copy = (name: string, source: string, parent: string): void => {
    const present = placed.get(name);
    if (present === source) return;
    // A second version of a name goes under the package that asked for it.
    const target = present === undefined ? join(modules, name) : join(parent, "node_modules", name);
    if (present === undefined) placed.set(name, source);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target, {
      recursive: true,
      dereference: true,
      filter: (path) => relative(source, path) !== "node_modules",
    });
    const manifest: unknown = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
    const field = (key: string): Readonly<Record<string, unknown>> => {
      const value = isRecord(manifest) ? manifest[key] : undefined;
      return isRecord(value) ? value : {};
    };
    const optional = field("optionalDependencies");
    const peers = field("peerDependenciesMeta");
    const names = new Set(
      [field("dependencies"), optional, field("peerDependencies")].flatMap((group) =>
        Object.keys(group),
      ),
    );
    for (const dependency of names) {
      const found = installed(dependency, source);
      const peer = peers[dependency];
      if (found !== undefined) {
        copy(dependency, found, target);
      } else if (
        optional[dependency] === undefined &&
        !(isRecord(peer) && peer.optional === true)
      ) {
        throw new Error(`${name} needs ${dependency}, which is not installed`);
      }
    }
  };
  copy("@synthryn/sytui", realpathSync(packageRoot()), modules);
}
