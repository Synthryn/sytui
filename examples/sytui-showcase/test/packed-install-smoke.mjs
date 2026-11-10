import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { packagedClosureArchives } from "../../../scripts/release/packaged-closure.mjs";

const execFileAsync = promisify(execFile);
const exampleDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = path.resolve(exampleDirectory, "../..");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const packageDirectories = [
  "packages/sytui-spec",
  "packages/sytui-core",
  "packages/sytui-controllers",
  "packages/sytui-host-node",
  "packages/sytui-jsx",
  "packages/sytui-testing",
  "packages/sytui-ui",
  "packages/sytui-react",
  "packages/sytui",
  "examples/sytui-showcase",
];
const runtime = readRuntime();

async function pack(directory, destination) {
  const result = await execFileAsync(
    npmCommand,
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json"],
    {
      cwd: path.join(repositoryDirectory, directory),
      env: {
        ...process.env,
        npm_config_cache: path.join(destination, "npm-cache", directory.replaceAll("/", "-")),
      },
      maxBuffer: 1_000_000,
    },
  );
  const records = JSON.parse(result.stdout);
  const filename = records[0]?.filename;
  if (typeof filename !== "string") throw new Error(`npm pack did not archive ${directory}`);
  return path.join(destination, filename);
}

async function main() {
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "sytui-showcase-pack-"));
  try {
    const archives = new Map();
    const closureArchives =
      process.env.SYTUI_PACKAGED_CLOSURE_DIR === undefined
        ? undefined
        : packagedClosureArchives(process.env.SYTUI_PACKAGED_CLOSURE_DIR);
    for (const directory of packageDirectories) {
      const packageFile = JSON.parse(
        await readFile(path.join(repositoryDirectory, directory, "package.json"), "utf8"),
      );
      archives.set(
        packageFile.name,
        closureArchives?.get(packageFile.name) ?? (await pack(directory, temporaryDirectory)),
      );
    }

    const dependencies = Object.fromEntries(
      [...archives].map(([name, archive]) => [name, `file:${archive}`]),
    );
    await writeFile(
      path.join(temporaryDirectory, "package.json"),
      `${JSON.stringify({ private: true, type: "module", dependencies }, null, 2)}\n`,
    );
    await execFileAsync(
      npmCommand,
      [
        "install",
        "--ignore-scripts",
        "--offline",
        "--no-audit",
        "--no-fund",
        "--package-lock=false",
      ],
      {
        cwd: temporaryDirectory,
        env: { ...process.env, npm_config_cache: path.join(temporaryDirectory, "npm-cache") },
        maxBuffer: 1_000_000,
      },
    );

    const probe = `
      import { createElement } from "react";
      import { Showcase, filterDocs } from "@example/sytui-showcase";
      import { render } from "sytui/testing";
      import { componentThemeCss } from "sytui";
      import { COMPONENT_DOCS } from "sytui/_internal/docs";

      if (typeof Showcase !== "function" || typeof render !== "function") {
        throw new Error("packed public export is not callable");
      }
      if (filterDocs(COMPONENT_DOCS, "sl")[0]?.slug !== "slider") {
        throw new Error("packed consumer filter did not find Slider");
      }
      const view = await render(createElement(Showcase, { initialSlug: "button" }), {
        columns: 80,
        rows: 32,
        tailwind: { theme: componentThemeCss() },
      });
      if (!view.frame().includes("SyTUI showcase")) {
        throw new Error("packed consumer did not render the showcase shell");
      }
      await view.user.keyboard("sw");
      await view.user.keyboard("{Enter}");
      if (view.queryByRole("document", { name: "Switch" }) === null) {
        throw new Error("packed consumer keyboard route did not open the Switch page");
      }
      await view.unmount();
    `;
    const probePath = path.join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, probe);
    await execFileAsync(runtime.command, [probePath], {
      cwd: temporaryDirectory,
      maxBuffer: 1_000_000,
    });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  process.stdout.write("sytui: showcase packed consumer passed\n");
}

function readRuntime() {
  const requestedRuntime = process.argv[2] ?? "node";
  if (requestedRuntime === "node") {
    return { command: process.execPath, name: "Node" };
  }
  if (requestedRuntime === "bun") {
    const command = typeof process.versions.bun === "string" ? process.execPath : "bun";
    return { command, name: "Bun" };
  }
  throw new Error(`unsupported packed runtime: ${requestedRuntime}`);
}

await main();
