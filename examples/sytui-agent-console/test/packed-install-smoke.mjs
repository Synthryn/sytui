import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  packagedClosureArchives,
  resolveNpmInvocation,
} from "../../../scripts/packaged-closure.mjs";

const execFileAsync = promisify(execFile);
const exampleDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = path.resolve(exampleDirectory, "../..");
const npmCommand = process.platform === "win32" ? "npm.cmd" : "npm";
const packageDirectories = [
  "packages/sytui-spec",
  "packages/sytui-core",
  "packages/sytui-controllers",
  "packages/sytui-extension-sdk",
  "packages/sytui-extension-host",
  "packages/sytui-host-node",
  "packages/sytui-jsx",
  "packages/sytui-testing",
  "packages/sytui-ui",
  "packages/sytui",
  "examples/sytui-agent-console",
];
const TYPESCRIPT_CLI = path.resolve(repositoryDirectory, "node_modules/typescript/bin/tsc");
const runtime = readRuntime();

async function pack(directory, destination, environment, npmCli) {
  const result = await execFileAsync(
    npmCli.command,
    [...npmCli.args, "pack", "--ignore-scripts", "--pack-destination", destination, "--json"],
    {
      cwd: path.join(repositoryDirectory, directory),
      env: environment,
      maxBuffer: 1_000_000,
    },
  );
  const records = JSON.parse(result.stdout);
  const record = Array.isArray(records) ? records[0] : Object.values(records)[0];
  const filename = record?.filename;
  if (typeof filename !== "string") throw new Error(`npm pack did not archive ${directory}`);
  return path.join(destination, filename);
}

function npmInvocation() {
  if (process.platform === "win32") return resolveNpmInvocation({ execPath: process.execPath });
  const cli = path.resolve(
    path.dirname(process.execPath),
    "../lib/node_modules/npm/bin/npm-cli.js",
  );
  if (runtime.name === "Node" && !existsSync(cli)) {
    throw new Error(`packed external consumer npm CLI is missing: ${cli}`);
  }
  return existsSync(cli)
    ? { command: process.execPath, args: [cli] }
    : { command: npmCommand, args: [] };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function createIsolatedEnvironment(temporaryDirectory) {
  const homeDirectory = path.join(temporaryDirectory, "home");
  const cacheDirectory = path.join(temporaryDirectory, "empty-cache");
  await mkdir(homeDirectory, { recursive: true });
  await mkdir(cacheDirectory, { recursive: true });
  const userConfig = path.join(temporaryDirectory, "npmrc");
  const globalConfig = path.join(temporaryDirectory, "global-npmrc");
  await writeFile(userConfig, "\n");
  await writeFile(globalConfig, "\n");
  return {
    ...process.env,
    HOME: homeDirectory,
    USERPROFILE: homeDirectory,
    COREPACK_HOME: path.join(homeDirectory, "corepack"),
    XDG_CACHE_HOME: path.join(homeDirectory, "cache"),
    XDG_CONFIG_HOME: path.join(homeDirectory, "config"),
    npm_config_audit: "false",
    npm_config_cache: cacheDirectory,
    npm_config_fund: "false",
    npm_config_globalconfig: globalConfig,
    npm_config_ignore_scripts: "true",
    npm_config_loglevel: "error",
    npm_config_offline: "true",
    npm_config_progress: "false",
    npm_config_registry: "http://127.0.0.1:9/",
    npm_config_update_notifier: "false",
    npm_config_userconfig: userConfig,
  };
}

async function readSourceRevision(environment) {
  const status = await execFileAsync("git", ["status", "--porcelain"], {
    cwd: repositoryDirectory,
    env: environment,
    maxBuffer: 10_000,
  });
  if (status.stdout.trim().length > 0) {
    throw new Error("packed external consumer producer must come from a clean revision");
  }
  const result = await execFileAsync("git", ["rev-parse", "HEAD"], {
    cwd: repositoryDirectory,
    env: environment,
    maxBuffer: 10_000,
  });
  const revision = result.stdout.trim();
  if (!/^[0-9a-f]{40}$/u.test(revision)) {
    throw new Error(`packed external consumer producer revision is invalid: ${revision}`);
  }
  return revision;
}

async function readArchiveManifest(archive, name, environment) {
  const tarCommand = process.platform === "win32" ? "tar.exe" : "tar";
  const result = await execFileAsync(tarCommand, ["-xOf", archive, "package/package.json"], {
    cwd: repositoryDirectory,
    env: environment,
    maxBuffer: 1_000_000,
  });
  let manifest;
  try {
    manifest = JSON.parse(result.stdout);
  } catch (cause) {
    throw new Error(`packed external consumer archive metadata is invalid for ${name}`, { cause });
  }
  if (manifest?.name !== name || typeof manifest.version !== "string") {
    throw new Error(`packed external consumer archive metadata is stale for ${name}`);
  }
  return manifest;
}

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

async function assertInstalledPackages(temporaryDirectory, archives, manifests) {
  const nodeModules = await realpath(path.join(temporaryDirectory, "node_modules"));
  for (const [name] of archives) {
    const installed = path.join(nodeModules, ...name.split("/"));
    const installedRoot = await realpath(installed);
    if (!isWithin(nodeModules, installedRoot)) {
      throw new Error(`packed external consumer resolved ${name} outside node_modules`);
    }
    const actual = JSON.parse(await readFile(path.join(installedRoot, "package.json"), "utf8"));
    const expected = manifests.get(name);
    if (expected === undefined)
      throw new Error(`packed external consumer has no archive metadata for ${name}`);
    for (const field of [
      "name",
      "version",
      "dependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      if (JSON.stringify(actual[field] ?? {}) !== JSON.stringify(expected[field] ?? {})) {
        throw new Error(`packed external consumer changed ${name} ${field}`);
      }
    }
  }
}

async function assertFixtureContract() {
  const packageFile = JSON.parse(
    await readFile(path.join(exampleDirectory, "package.json"), "utf8"),
  );
  if (packageFile.dependencies?.sytui !== "0.0.0") {
    throw new Error("agent-console runtime must depend on the public sytui package");
  }
  if (Object.hasOwn(packageFile.dependencies ?? {}, "@sytui/ui")) {
    throw new Error("agent-console must not depend directly on the internal @sytui/ui package");
  }
  if (packageFile.devDependencies?.["@sytui/testing"] !== "0.0.0") {
    throw new Error("agent-console testing helpers must remain development-only");
  }

  const manifest = JSON.parse(
    await readFile(path.join(exampleDirectory, "sytui.manifest.json"), "utf8"),
  );
  if (
    JSON.stringify(manifest.publicImports) !==
    JSON.stringify(["@sytui/testing", "sytui", "sytui/ui"])
  ) {
    throw new Error("agent-console manifest must name only public SyTUI roots");
  }
  if (Object.hasOwn(manifest, "artifactDigest")) {
    throw new Error("agent-console manifest must not claim an unverified artifact digest");
  }
  const contract = JSON.parse(
    await readFile(path.join(repositoryDirectory, "spec/sytui/manifest.json"), "utf8"),
  );
  if (
    manifest.contractId !== contract.contractId ||
    manifest.contractRevision !== contract.revision
  ) {
    throw new Error("agent-console manifest must identify the current producer contract");
  }
  if (manifest.artifactVersion !== packageFile.version) {
    throw new Error("agent-console manifest version must match its package version");
  }
}

async function assertTypoPropRejected(temporaryDirectory, environment) {
  const probePath = path.join(temporaryDirectory, "typed-probe.ts");
  const configPath = path.join(temporaryDirectory, "typed-probe.tsconfig.json");
  await writeFile(
    probePath,
    'import { Text } from "sytui/ui";\n\nText({ text: "valid", typoProp: true });\n',
  );
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        compilerOptions: {
          exactOptionalPropertyTypes: true,
          forceConsistentCasingInFileNames: true,
          module: "NodeNext",
          moduleResolution: "NodeNext",
          noEmit: true,
          strict: true,
          target: "ES2024",
          types: [],
        },
        include: ["typed-probe.ts"],
      },
      null,
      2,
    )}\n`,
  );
  try {
    await execFileAsync(
      runtime.command,
      [TYPESCRIPT_CLI, "--project", configPath, "--pretty", "false"],
      {
        cwd: temporaryDirectory,
        env: environment,
        maxBuffer: 1_000_000,
      },
    );
  } catch (error) {
    const details =
      error instanceof Error
        ? `${error.message}\n${error.stdout ?? ""}\n${error.stderr ?? ""}`
        : String(error);
    if (/typed-probe\.ts/u.test(details) && /\bTS\d{4}\b/u.test(details)) return;
    throw new Error(`packed consumer typo-prop check failed unexpectedly: ${details}`, {
      cause: error,
    });
  }
  throw new Error("packed consumer accepted an unknown Text prop");
}

async function main() {
  const startedAt = performance.now();
  await assertFixtureContract();
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "sytui-agent-console-pack-"));
  let producerRevision = "unknown";
  let facadeArchiveHash = "unknown";
  try {
    if (runtime.name === "Node" && !process.versions.node.startsWith("22.")) {
      throw new Error(
        `packed external consumer requires Node.js 22.x; received ${process.versions.node}`,
      );
    }
    const environment = await createIsolatedEnvironment(temporaryDirectory);
    const sourceRevision = await readSourceRevision(environment);
    const npm = npmInvocation();
    producerRevision = sourceRevision;
    const closureArchives =
      process.env.SYTUI_PACKAGED_CLOSURE_DIR === undefined
        ? undefined
        : packagedClosureArchives(process.env.SYTUI_PACKAGED_CLOSURE_DIR, undefined, {
            expectedSourceRevision: sourceRevision,
          });
    const archiveEntries = [];
    const archiveManifests = new Map();
    for (const directory of packageDirectories) {
      const packageFile = JSON.parse(
        await readFile(path.join(repositoryDirectory, directory, "package.json"), "utf8"),
      );
      const archive =
        closureArchives?.get(packageFile.name) ??
        (await pack(
          directory,
          temporaryDirectory,
          {
            ...environment,
            npm_config_cache: path.join(
              temporaryDirectory,
              "pack-cache",
              directory.replaceAll("/", "-"),
            ),
          },
          npm,
        ));
      archiveEntries.push([packageFile.name, archive]);
      archiveManifests.set(
        packageFile.name,
        await readArchiveManifest(archive, packageFile.name, environment),
      );
    }
    const archives = new Map(archiveEntries);
    if (archives.size !== packageDirectories.length) {
      throw new Error("packed external consumer archived duplicate package names");
    }

    const producerArchives = [];
    for (const [name, archive] of archiveEntries) {
      producerArchives.push({ name, sha256: sha256(await readFile(archive)) });
    }
    const producer = { sourceRevision, archives: producerArchives };
    await writeFile(
      path.join(temporaryDirectory, "producer.json"),
      `${JSON.stringify(producer)}\n`,
    );
    const recordedProducer = JSON.parse(
      await readFile(path.join(temporaryDirectory, "producer.json"), "utf8"),
    );
    if (
      recordedProducer.sourceRevision !== sourceRevision ||
      !Array.isArray(recordedProducer.archives) ||
      recordedProducer.archives.length !== archives.size ||
      recordedProducer.archives.some(
        (record) =>
          typeof record?.name !== "string" ||
          typeof record.sha256 !== "string" ||
          !/^[0-9a-f]{64}$/u.test(record.sha256),
      )
    ) {
      throw new Error("packed external consumer producer evidence is invalid");
    }
    const producerHashes = new Map(
      recordedProducer.archives.map((record) => [record.name, record.sha256]),
    );
    for (const [name, archive] of archiveEntries) {
      if (producerHashes.get(name) !== sha256(await readFile(archive))) {
        throw new Error(`packed external consumer producer hash changed for ${name}`);
      }
    }
    facadeArchiveHash = producerHashes.get("sytui") ?? "unknown";

    const dependencies = Object.fromEntries(
      [...archives].map(([name, archive]) => [name, `file:${archive}`]),
    );
    await writeFile(
      path.join(temporaryDirectory, "package.json"),
      `${JSON.stringify({ private: true, type: "module", dependencies }, null, 2)}\n`,
    );
    await rm(environment.npm_config_cache, { recursive: true, force: true });
    await mkdir(environment.npm_config_cache, { recursive: true });
    await execFileAsync(
      npm.command,
      [
        ...npm.args,
        "install",
        "--ignore-scripts",
        "--offline",
        "--no-audit",
        "--no-fund",
        "--package-lock=false",
      ],
      {
        cwd: temporaryDirectory,
        env: environment,
        maxBuffer: 1_000_000,
      },
    );
    await assertInstalledPackages(temporaryDirectory, archives, archiveManifests);

    const probe = `
      import {
        createAgentConsoleModel,
        createAgentProductModel,
      } from "@example/sytui-agent-console";
      import { testRender } from "@sytui/testing";
      import {
        AgentStream,
        AgentStreamController,
        ApprovalQueue,
        ApprovalQueueController,
        Text,
      } from "sytui/ui";
      import { createAppSource, createSytuiApp } from "sytui";

      for (const value of [
        createAgentConsoleModel,
        createAgentProductModel,
        testRender,
        AgentStream,
        AgentStreamController,
        ApprovalQueue,
        ApprovalQueueController,
        Text,
        createAppSource,
        createSytuiApp,
      ]) {
        if (typeof value !== "function") throw new Error("packed public export is not callable");
      }
      const nodeModulesUrl = new URL("node_modules/", import.meta.url).href;
      for (const packageName of [
        "@example/sytui-agent-console",
        "@sytui/testing",
        "sytui",
        "sytui/ui",
      ]) {
        const resolved = await import.meta.resolve(packageName);
        if (!resolved.startsWith(nodeModulesUrl)) {
          throw new Error("packed consumer resolved outside its local node_modules");
        }
      }
      const model = createAgentConsoleModel();
      const renderer = testRender(shiftSceneIds(model.source, 9_000n), {
        actions: model.actions,
        viewport: { columns: 80, rows: 24 },
      });
      if (renderer.scene.nodes.length === 0 || !renderer.screen.text.includes("agent console")) {
        throw new Error("packed consumer did not render a semantic surface");
      }
      const keyboard = await renderer.user.keyboard("Enter");
      if (!keyboard.ok || !model.source.getSnapshot().paletteOpen) {
        throw new Error("packed consumer keyboard dispatch did not open the palette");
      }
      const close = await renderer.user.keyboard("Escape");
      if (!close.ok || model.source.getSnapshot().paletteOpen) {
        throw new Error("packed consumer keyboard dispatch did not close the palette");
      }
      const dialogButton = renderer.screen.getByRole("button", {
        name: "open confirmation dialog",
      });
      const dialogNodeId = dialogButton.nodeId;
      if (dialogNodeId === null) throw new Error("packed consumer dialog button was not identified");
      const dialogRegion = renderer.output.interaction.hitRegions.find(
        (region) =>
          region.ownerId.toString() === dialogNodeId || region.targetId.toString() === dialogNodeId,
      );
      if (dialogRegion === undefined) throw new Error("packed consumer dialog button was not rendered");
      const pointer = await renderer.user.click(
        dialogRegion.rect.column,
        dialogRegion.rect.row,
      );
      if (!pointer.ok || !model.controllers.dialog.snapshot.open) {
        throw new Error("packed consumer pointer dispatch did not open the dialog");
      }
      const invalidKeyboard = await renderer.user.keyboard("");
      if (invalidKeyboard.ok || invalidKeyboard.error.code !== "component-test-invalid-input") {
        throw new Error("packed consumer did not expose a typed keyboard input error");
      }
      model.appendStreamChunk("packed\\n");
      model.flushStream();
      const transcript = model.controllers.transcript.snapshot;
      if (transcript.entries.at(-1)?.content !== "packed") {
        throw new Error("packed consumer did not append stream content");
      }
      if (model.source.getSnapshot().streamEntries !== transcript.entries.length) {
        throw new Error("packed consumer did not append stream content");
      }
      const product = createAgentProductModel();
      const productRenderer = testRender(product.source, {
        actions: product.actions,
        viewport: { columns: 80, rows: 24 },
      });
      if (!productRenderer.screen.text.includes("Inspecting the repository")) {
        throw new Error("packed consumer did not render the agent stream");
      }
      const approval = productRenderer.screen.getByRole("button", { name: "approve" });
      const approved = await productRenderer.user.clickTarget(approval);
      if (
        !approved.ok ||
        product.approvals.snapshot.pending.length !== 0 ||
        product.approvals.snapshot.history.at(-1)?.decision !== "approved"
      ) {
        throw new Error("packed consumer approval action did not dispatch");
      }
      if (!productRenderer.dispose().ok) throw new Error("packed agent product did not dispose");
      product.dispose();
      if (!renderer.dispose().ok) throw new Error("packed consumer renderer did not dispose");
      model.dispose();
      const disposedAppend = model.controllers.transcript.append({
        id: "after-dispose",
        content: "discarded",
        kind: "plain",
        role: "assistant",
      });
      if (disposedAppend.ok || disposedAppend.error.code !== "controller-disposed") {
        throw new Error("packed consumer did not expose a typed disposed-controller error");
      }

      function shiftSceneIds(source, offset) {
        return {
          getSnapshot: () => source.getSnapshot(),
          subscribe: (listener) => source.subscribe(listener),
          render: (state, context) => shiftElementIds(source.render(state, context), offset),
          dispose: () => undefined,
        };
      }

      function shiftElementIds(element, offset) {
        const id = element.props.id;
        const semantics = element.props.semantics;
        const shiftedSemantics =
          semantics !== null && typeof semantics === "object" &&
          Array.isArray(semantics.relationships)
            ? {
                ...semantics,
                relationships: semantics.relationships.map((relationship) =>
                  typeof relationship === "bigint" ? relationship + offset : relationship,
                ),
              }
            : semantics;
        const props = {
          ...element.props,
          ...(typeof id === "bigint" ? { id: id + offset } : {}),
          ...(shiftedSemantics === undefined ? {} : { semantics: shiftedSemantics }),
        };
        return {
          ...element,
          props,
          children: element.children.map((child) => shiftElementIds(child, offset)),
        };
      }
    `;
    const probePath = path.join(temporaryDirectory, "probe.mjs");
    await writeFile(probePath, probe);
    await execFileAsync(runtime.command, [probePath], {
      cwd: temporaryDirectory,
      env: environment,
      maxBuffer: 1_000_000,
    });
    await assertTypoPropRejected(temporaryDirectory, environment);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  const elapsedMs = Math.round(performance.now() - startedAt);
  process.stdout.write(
    `sytui: packed external consumer gate passed (${String(elapsedMs)}ms; producer ${producerRevision}; sytui ${facadeArchiveHash})\n`,
  );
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
