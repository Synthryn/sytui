import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLED_REMEDY } from "../runtime/bundled-remedy.ts";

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
 * manifest instead of counting `../`. An application bundled into one directory has it in that
 * directory's `node_modules` (`writeRuntimeAssets`).
 */
export function packageRoot(): string {
  if (cachedRoot !== undefined) return cachedRoot;
  let directory = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    for (const root of [directory, join(directory, "node_modules/@synthryn/sytui")]) {
      if (isSytuiManifest(join(root, "package.json"))) {
        cachedRoot = root;
        return root;
      }
    }
    const parent = dirname(directory);
    if (parent === directory) {
      throw new Error(`the sytui package root cannot be located: ${BUNDLED_REMEDY}`);
    }
    directory = parent;
  }
}
