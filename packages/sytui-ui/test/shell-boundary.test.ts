import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseSync } from "oxc-parser";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../src");
const ENTRYPOINT = resolve(SOURCE_ROOT, "catalogue/shell-policy.ts");

function localModulePath(importer: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const unresolved = resolve(dirname(importer), specifier);
  return unresolved.endsWith(".ts") ? unresolved : `${unresolved}.ts`;
}

function transitivePackageImports(entrypoint: string): ReadonlySet<string> {
  const packageImports = new Set<string>();
  const pending = [entrypoint];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const path = pending.pop();
    if (path === undefined || visited.has(path)) continue;
    visited.add(path);
    const parsed = parseSync(path, readFileSync(path, "utf8"), {
      lang: "ts",
      sourceType: "module",
    });
    const specifiers = [
      ...parsed.module.staticImports.map((declaration) => declaration.moduleRequest.value),
      ...parsed.module.staticExports.flatMap((declaration) =>
        declaration.entries.flatMap((entry) =>
          entry.moduleRequest === null ? [] : [entry.moduleRequest.value],
        ),
      ),
    ];
    for (const specifier of specifiers) {
      const local = localModulePath(path, specifier);
      if (local === null) packageImports.add(specifier);
      else if (local.startsWith(SOURCE_ROOT)) pending.push(local);
    }
  }
  return packageImports;
}

describe("@sytui/ui responsive shell boundary", () => {
  it("keeps the responsive policy module graph inside the UI runtime", () => {
    const imports = transitivePackageImports(ENTRYPOINT);
    expect(imports).toContain("@sytui/jsx");
    expect(imports).not.toContain("@sytui/primitives");
  });
});
