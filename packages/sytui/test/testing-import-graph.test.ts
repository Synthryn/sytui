import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

/** Source modules `src/<entry>` can reach through static imports, as paths relative to `src/`. */
async function reachableFrom(entry: string): Promise<readonly string[]> {
  const result = await build({
    entryPoints: [`${SRC}${entry}`],
    bundle: true,
    write: false,
    metafile: true,
    platform: "node",
    format: "esm",
    packages: "external",
    outdir: "unused",
    logLevel: "silent",
  });
  return Object.keys(result.metafile.inputs)
    .map((path) => path.slice(path.indexOf("src/") + 4))
    .filter((path) => !path.startsWith("<") && !path.includes("node_modules"));
}

describe("@synthryn/sytui/testing import graph", () => {
  it("keeps the process-owning host out of the test utilities", async () => {
    const modules = await reachableFrom("testing.ts");

    // `render` drives the production app pipeline through scripted streams and a headless native
    // session, so the stream adapters (`host/stdio*`, `host/host-node*`) and the native loader
    // stay. What it must not load: the entry points that own the process (signals, uncaught
    // failures, `run`), the CLI and the SSH route.
    expect(modules).toContain("testing.ts");
    expect(modules.filter((path) => path === "host/index.ts")).toEqual([]);
    expect(
      modules.filter((path) =>
        /^(?:app-process-hooks|app-process-boundary|host-run|react-app|cli|dev|starter(?:-sources)?)\.ts$|^host\/ssh/u.test(
          path,
        ),
      ),
    ).toEqual([]);
  });

  it("is never loaded through the host barrel from the public entry", async () => {
    const modules = await reachableFrom("index.ts");

    expect(modules.filter((path) => path === "host/index.ts")).toEqual([]);
  });
});
