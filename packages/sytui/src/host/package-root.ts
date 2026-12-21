import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The package location is a fact of the installed files, the same for every app.
let cachedRoot: string | undefined;

function isSytuiManifest(path: string): boolean {
  if (!existsSync(path)) return false;
  const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
  return (
    typeof manifest === "object" &&
    manifest !== null &&
    Reflect.get(manifest, "name") === "@synthryn/sytui"
  );
}

/**
 * The installed `@synthryn/sytui` package root. Modules sit at different depths in tsc output
 * (`dist/host/`) and in the bundle (`dist/`), so the root is found by walking up to the
 * manifest instead of counting `../`.
 */
export function packageRoot(): string {
  if (cachedRoot !== undefined) return cachedRoot;
  let directory = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    if (isSytuiManifest(join(directory, "package.json"))) {
      cachedRoot = directory;
      return directory;
    }
    const parent = dirname(directory);
    if (parent === directory) throw new Error("the sytui package root cannot be located");
    directory = parent;
  }
}
