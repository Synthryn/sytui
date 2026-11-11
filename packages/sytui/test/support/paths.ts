import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** `packages/sytui`, the one published package. */
export const packageRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));

/** The repository root. */
export const repoRoot = resolve(packageRoot, "..", "..");
