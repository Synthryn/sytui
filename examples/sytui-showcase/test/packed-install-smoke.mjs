import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { packagedClosureArchives } from "../../../scripts/packaged-closure.mjs";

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
  "packages/sytui-extension-sdk",
  "packages/sytui-extension-host",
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
      import { createShowcaseModel } from "@example/sytui-showcase";
      import { testRender } from "@sytui/testing";
      import { Button, ResponsiveShell, createRoot } from "@sytui/react";
      import { run } from "sytui";

      for (const value of [
        createShowcaseModel,
        testRender,
        createRoot,
        Button,
        ResponsiveShell,
        run,
      ]) {
        if (typeof value !== "function") throw new Error("packed public export is not callable");
      }
      const model = createShowcaseModel();
      const root = createRoot({ actions: model.actions });
      root.render(model.element);
      const renderer = testRender(root, {
        actionRegistry: root.actionRegistry,
        viewport: { columns: 20, rows: 16 },
      });
      if (!renderer.screen.text.includes("SyTUI showcase")) {
        throw new Error("packed consumer did not render the showcase shell");
      }
      const button = renderer.screen.getByRole("button", { name: "open nav" });
      const nodeId = button.nodeId;
      if (nodeId === null) throw new Error("packed consumer button has no semantic ID");
      const region = renderer.output.interaction.hitRegions.find(
        (candidate) => candidate.ownerId.toString() === nodeId || candidate.targetId.toString() === nodeId,
      );
      if (region === undefined) throw new Error("packed consumer button is not hit-testable");
      const pointer = await renderer.user.click(region.rect.column, region.rect.row);
      if (!pointer.ok || !model.store.getState().drawerOpen) {
        throw new Error("packed consumer pointer route did not open the drawer");
      }
      const keyboard = await renderer.user.keyboard("Escape");
      if (!keyboard.ok || model.store.getState().drawerOpen) {
        throw new Error("packed consumer keyboard route did not close the drawer");
      }
      if (!renderer.dispose().ok) throw new Error("packed consumer renderer did not dispose");
      root.unmount();
      model.dispose();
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
