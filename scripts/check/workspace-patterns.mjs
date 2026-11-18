import { readFileSync } from "node:fs";
import { join } from "node:path";

/** The `packages:` globs of pnpm-workspace.yaml (a flat string list; anything richer is rejected). */
export function readWorkspacePatterns(root) {
  const lines = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8").split(/\r?\n/u);
  const start = lines.findIndex((line) => line === "packages:");
  if (start < 0) throw new Error("pnpm-workspace.yaml must declare packages");
  const patterns = [];
  for (const line of lines.slice(start + 1)) {
    const match = /^ {2}- (\S+)$/u.exec(line);
    if (match === null) break;
    patterns.push(match[1]);
  }
  if (patterns.length === 0) throw new Error("pnpm-workspace.yaml packages must not be empty");
  return patterns;
}
