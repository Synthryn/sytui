import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isRecord } from "../runtime/guards.ts";
import { missingNativeMessage } from "./native-artifact-load-validation.ts";
import { NativeLoaderError } from "./native-loader-error.ts";

/**
 * The directory holding the verified native trust inputs for a cell: the installed
 * `@synthryn/sytui-<cell>` package when it carries a staged build, else this package's own root
 * (workspace development). An explicit artifact path always addresses this package.
 */
export function nativeTrustRoot(
  hostRoot: string,
  cell: string,
  explicitArtifactPath: string | URL | null | undefined,
  resolveFrom: string | URL = import.meta.url,
): string {
  if (explicitArtifactPath !== undefined && explicitArtifactPath !== null) return hostRoot;
  const name = `@synthryn/sytui-${cell}`;
  let manifestPath: string;
  try {
    manifestPath = realpathSync(createRequire(resolveFrom).resolve(`${name}/package.json`));
  } catch (error: unknown) {
    // An uninstalled package (or one without a package.json export) means workspace development.
    // Bun throws a ResolveMessage here, which is not an Error instance.
    const code = isRecord(error) ? error.code : undefined;
    if (
      code === "MODULE_NOT_FOUND" ||
      code === "ERR_PACKAGE_PATH_NOT_EXPORTED" ||
      code === "ENOENT"
    ) {
      if (existsSync(join(hostRoot, "dist/native"))) return hostRoot;
      throw new NativeLoaderError(
        "SYTUI_NATIVE_ARTIFACT_MISSING",
        missingNativeMessage(
          cell,
          `no SyTUI native binary for ${cell}: install ${name}, the optional dependency that carries it, and do not omit optional dependencies`,
        ),
      );
    }
    throw error;
  }
  const root = dirname(manifestPath);
  if (!existsSync(join(root, "native-artifacts.json"))) return hostRoot;
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest === null || typeof manifest !== "object" || Reflect.get(manifest, "name") !== name) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      `the installed native package does not identify itself as ${name}`,
      manifestPath,
    );
  }
  return root;
}
