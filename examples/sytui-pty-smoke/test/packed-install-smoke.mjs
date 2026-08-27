import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const exampleDirectory = dirname(dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = resolve(exampleDirectory, "../..");
const packageDirectories = Object.freeze([
  "packages/sytui-spec",
  "packages/sytui-core",
  "packages/sytui-controllers",
  "packages/sytui-extension-sdk",
  "packages/sytui-extension-host",
  "packages/sytui-host-node",
  "packages/sytui-jsx",
  "packages/sytui-ui",
  "packages/sytui",
  "examples/sytui-pty-smoke",
]);

async function pack(directory, destination) {
  const result = await execFileAsync(
    "npm",
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json"],
    {
      cwd: join(repositoryDirectory, directory),
      env: {
        ...process.env,
        npm_config_cache: join(destination, "npm-cache", directory.replaceAll("/", "-")),
      },
      maxBuffer: 1_000_000,
    },
  );
  const records = JSON.parse(result.stdout);
  const filename = records[0]?.filename;
  if (typeof filename !== "string") throw new Error(`npm pack did not archive ${directory}`);
  return join(destination, filename);
}

async function main() {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "sytui-pty-pack-"));
  try {
    const archives = new Map();
    for (const directory of packageDirectories) {
      const packageFile = JSON.parse(
        await readFile(join(repositoryDirectory, directory, "package.json"), "utf8"),
      );
      archives.set(packageFile.name, await pack(directory, temporaryDirectory));
    }

    const dependencies = Object.fromEntries(
      [...archives].map(([name, archive]) => [name, `file:${archive}`]),
    );
    await writeFile(
      join(temporaryDirectory, "package.json"),
      `${JSON.stringify({ private: true, type: "module", dependencies }, null, 2)}\n`,
    );
    await execFileAsync(
      "npm",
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
        env: { ...process.env, npm_config_cache: join(temporaryDirectory, "npm-cache") },
        maxBuffer: 1_000_000,
      },
    );

    const program = await readFile(
      join(temporaryDirectory, "node_modules/@example/sytui-pty-smoke/dist/program.js"),
      "utf8",
    );
    assert.match(program, /from "sytui"/u);
    assert.match(program, /from "sytui[/]ui"/u);
    assert.doesNotMatch(program, /from "@sytui[/]/u);

    const probe = `
      import { createApp, createAppSource } from "sytui";
      import { Text } from "sytui/ui";

      const source = createAppSource({
        initialState: "ready",
        render: (state) => Text({ text: "sytui pty smoke " + state }),
      });
      const element = source.render(source.getSnapshot());
      if (element.kind !== "text" || element.props.text !== "sytui pty smoke ready") {
        throw new Error("packed public source did not render through sytui/ui");
      }
      if (typeof createApp !== "function") throw new Error("packed createApp is not callable");
    `;
    const probePath = join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, probe);
    await execFileAsync(process.execPath, [probePath], {
      cwd: temporaryDirectory,
      maxBuffer: 1_000_000,
    });
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  process.stdout.write("sytui: PTY packed public consumer passed\n");
}

await main();
