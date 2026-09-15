import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  packagedClosureArchives,
  resolveNpmInvocation,
} from "../../../scripts/packaged-closure.mjs";
import {
  assertExactInternalPins,
  assertLocalLockfile,
  assertManifestMatches,
  assertNoLoaderEnvironment,
  assertPathWithin,
  assertTrustedFile,
  inspectInstalledTree,
} from "./packed-consumer-contract.mjs";

const execFileAsync = promisify(execFile);
const exampleDirectory = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repositoryDirectory = path.resolve(exampleDirectory, "../..");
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
const GIT_COMMAND = trustedCommand("git");
const TAR_COMMAND = trustedCommand("tar");
const TRUSTED_PATH = Object.freeze(
  [...new Set([path.dirname(GIT_COMMAND), path.dirname(TAR_COMMAND)])].join(path.delimiter),
);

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
  const archive = assertPathWithin(destination, path.resolve(destination, filename), "npm archive");
  return assertTrustedFile(archive, "npm archive");
}

function npmInvocation() {
  const requestedNode = runtime.name === "Node" ? process.execPath : process.env.npm_node_execpath;
  if (typeof requestedNode !== "string") {
    throw new Error("packed external consumer requires an absolute Node executable for npm");
  }
  const node = assertTrustedFile(requestedNode, "node");
  if (process.platform === "win32") {
    const invocation = resolveNpmInvocation({ execPath: node });
    return {
      command: assertTrustedFile(invocation.command, "npm node"),
      args: invocation.args.map((candidate) => assertTrustedFile(candidate, "npm CLI")),
    };
  }
  const cli = assertTrustedFile(
    path.resolve(path.dirname(node), "../lib/node_modules/npm/bin/npm-cli.js"),
    "npm CLI",
  );
  return { command: node, args: [cli] };
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function createIsolatedEnvironment(temporaryDirectory) {
  assertNoLoaderEnvironment(process.env);
  const homeDirectory = path.join(temporaryDirectory, "home");
  const cacheDirectory = path.join(temporaryDirectory, "empty-cache");
  await mkdir(homeDirectory, { recursive: true });
  await mkdir(cacheDirectory, { recursive: true });
  const userConfig = path.join(temporaryDirectory, "npmrc");
  const globalConfig = path.join(temporaryDirectory, "global-npmrc");
  const gitConfig = path.join(temporaryDirectory, "gitconfig");
  await writeFile(userConfig, "\n");
  await writeFile(globalConfig, "\n");
  await writeFile(gitConfig, "\n");
  const environment = {};
  for (const key of ["LANG", "LC_ALL", "TZ", "TERM", "SYSTEMROOT"]) {
    if (typeof process.env[key] === "string") environment[key] = process.env[key];
  }
  return {
    ...environment,
    HOME: homeDirectory,
    USERPROFILE: homeDirectory,
    PATH: TRUSTED_PATH,
    TMPDIR: temporaryDirectory,
    TEMP: temporaryDirectory,
    TMP: temporaryDirectory,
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
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    NO_COLOR: "",
  };
}

async function readSourceRevision(environment) {
  const status = await execFileAsync(GIT_COMMAND, ["status", "--porcelain"], {
    cwd: repositoryDirectory,
    env: environment,
    maxBuffer: 10_000,
  });
  if (status.stdout.trim().length > 0) {
    throw new Error("packed external consumer producer must come from a clean revision");
  }
  const result = await execFileAsync(GIT_COMMAND, ["rev-parse", "HEAD"], {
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
  const trustedArchive = assertTrustedFile(archive, `${name} archive`);
  const result = await execFileAsync(
    TAR_COMMAND,
    ["-xOf", trustedArchive, "package/package.json"],
    {
      cwd: repositoryDirectory,
      env: environment,
      maxBuffer: 1_000_000,
    },
  );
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

async function assertInstalledPackages(temporaryDirectory, archives, manifests, lockfile) {
  const nodeModules = await realpath(path.join(temporaryDirectory, "node_modules"));
  const consumerRoot = await realpath(temporaryDirectory);
  const archivePaths = new Set();
  const archiveIntegrities = new Map();
  for (const archive of archives.values()) {
    const bytes = await readFile(archive);
    const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    archivePaths.add(path.resolve(archive));
    const canonical = await realpath(archive);
    archivePaths.add(canonical);
    archiveIntegrities.set(path.resolve(archive), integrity);
    archiveIntegrities.set(canonical, integrity);
  }
  assertLocalLockfile({
    consumerRoot: temporaryDirectory,
    nodeModulesRoot: nodeModules,
    lockfile,
    archivePaths,
    archiveIntegrities,
  });
  const inspected = await inspectInstalledTree(nodeModules);
  for (const packagePath of Object.keys(lockfile.packages)) {
    if (packagePath === "") continue;
    const lockedRoot = await realpath(
      path.join(nodeModules, packagePath.slice("node_modules/".length)),
    );
    if (!inspected.packages.has(lockedRoot)) {
      throw new Error(`packed external consumer lock package is not installed: ${packagePath}`);
    }
  }
  for (const [name] of archives) {
    const installed = path.join(nodeModules, ...name.split("/"));
    const installedRoot = await realpath(installed);
    assertPathWithin(nodeModules, installedRoot, `${name} install`);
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
    const lockPath = `node_modules/${path.relative(nodeModules, installedRoot).split(path.sep).join("/")}`;
    const lockEntry = lockfile.packages[lockPath];
    if (lockEntry?.version !== actual.version) {
      throw new Error(`packed external consumer lock disagrees for ${name}`);
    }
  }
  for (const [packageRoot, manifest] of inspected.packages) {
    const lockPath = `node_modules/${path.relative(nodeModules, packageRoot).split(path.sep).join("/")}`;
    const lockEntry = lockfile.packages[lockPath];
    if (lockEntry === undefined)
      throw new Error(`packed external consumer package is not locked: ${lockPath}`);
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const dependency of Object.keys(manifest[field] ?? {})) {
        const resolved = await resolveInstalledDependency(packageRoot, dependency, consumerRoot);
        const optionalPeer =
          field === "peerDependencies" &&
          manifest.peerDependenciesMeta?.[dependency]?.optional === true;
        if (resolved === undefined && (field === "optionalDependencies" || optionalPeer)) continue;
        if (resolved === undefined) {
          throw new Error(`packed external consumer dependency is unresolved: ${dependency}`);
        }
        assertPathWithin(nodeModules, resolved, `${dependency} resolution`);
        if (!inspected.packages.has(resolved)) {
          throw new Error(`packed external consumer dependency has no manifest: ${dependency}`);
        }
      }
    }
  }
}

async function resolveInstalledDependency(fromPackage, name, consumerRoot) {
  let current = fromPackage;
  while (true) {
    const candidate = path.join(current, "node_modules", ...name.split("/"));
    try {
      return await realpath(candidate);
    } catch {
      const parent = path.dirname(current);
      if (current === consumerRoot || parent === current) return undefined;
      current = parent;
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

async function assertTypoPropRejected(
  temporaryDirectory,
  environment,
  nodeExecutable,
  typescriptCli,
) {
  const configPath = path.join(temporaryDirectory, "typed-probe.tsconfig.json");
  const compilerOptions = {
    exactOptionalPropertyTypes: true,
    forceConsistentCasingInFileNames: true,
    module: "NodeNext",
    moduleResolution: "NodeNext",
    noEmit: true,
    strict: true,
    target: "ES2024",
    types: [],
  };
  await writeFile(
    configPath,
    `${JSON.stringify({ compilerOptions, include: ["typed-probe.ts"] }, null, 2)}\n`,
  );
  const runProbe = async (source) => {
    const probePath = path.join(temporaryDirectory, "typed-probe.ts");
    await writeFile(probePath, source);
    try {
      await execFileAsync(
        nodeExecutable,
        [typescriptCli, "--project", configPath, "--pretty", "false"],
        {
          cwd: temporaryDirectory,
          env: environment,
          maxBuffer: 1_000_000,
        },
      );
      return "";
    } catch (error) {
      return error instanceof Error
        ? `${error.message}\n${error.stdout ?? ""}\n${error.stderr ?? ""}`
        : String(error);
    }
  };
  const validDiagnostics = await runProbe(
    'import { Text, type TextProps } from "sytui/ui";\n\nconst props: TextProps = { text: "valid" };\nText(props);\n',
  );
  if (validDiagnostics.length > 0) {
    throw new Error(`packed consumer valid type control failed: ${validDiagnostics}`);
  }
  const negativeDiagnostics = await runProbe(
    'import { Text, type TextProps } from "sytui/ui";\n\nconst props: TextProps = { text: "valid", typoProp: true };\nText(props);\n',
  );
  const codes = [...negativeDiagnostics.matchAll(/\bTS\d{4}\b/gu)].map(([code]) => code);
  if (
    codes.length !== 1 ||
    codes[0] !== "TS2353" ||
    !/typoProp/u.test(negativeDiagnostics) ||
    !/(?:does not exist in type|only specify known properties)/u.test(negativeDiagnostics)
  ) {
    throw new Error(`packed consumer typo-prop diagnostic was not exact: ${negativeDiagnostics}`);
  }
}

function readTrustedClosure(directory, sourceRevision, environment) {
  const previousEnvironment = { ...process.env };
  for (const key of Object.keys(process.env)) Reflect.deleteProperty(process.env, key);
  Object.assign(process.env, environment);
  try {
    return packagedClosureArchives(directory, undefined, {
      expectedSourceRevision: sourceRevision,
    });
  } finally {
    for (const key of Object.keys(process.env)) Reflect.deleteProperty(process.env, key);
    Object.assign(process.env, previousEnvironment);
  }
}

async function main() {
  const startedAt = performance.now();
  await assertFixtureContract();
  const temporaryDirectory = await mkdtemp(path.join(tmpdir(), "sytui-agent-console-pack-"));
  let producerRevision = "unknown";
  let facadeArchiveHash = "unknown";
  let installLockHash = "unknown";
  try {
    if (runtime.name === "Node" && !process.versions.node.startsWith("22.")) {
      throw new Error(
        `packed external consumer requires Node.js 22.x; received ${process.versions.node}`,
      );
    }
    const environment = await createIsolatedEnvironment(temporaryDirectory);
    const nodeExecutable = assertTrustedFile(runtime.command, runtime.name.toLowerCase());
    const typescriptCli = assertTrustedFile(TYPESCRIPT_CLI, "TypeScript compiler");
    const sourceRevision = await readSourceRevision(environment);
    const npm = npmInvocation();
    producerRevision = sourceRevision;
    const closureArchives =
      process.env.SYTUI_PACKAGED_CLOSURE_DIR === undefined
        ? undefined
        : readTrustedClosure(process.env.SYTUI_PACKAGED_CLOSURE_DIR, sourceRevision, environment);
    const archiveEntries = [];
    const archiveManifests = new Map();
    const sourceManifests = new Map();
    for (const directory of packageDirectories) {
      const packageFile = JSON.parse(
        await readFile(path.join(repositoryDirectory, directory, "package.json"), "utf8"),
      );
      sourceManifests.set(packageFile.name, packageFile);
      let archive = closureArchives?.get(packageFile.name);
      if (archive === undefined) {
        const archiveSlug = directory.replaceAll("/", "-");
        const packDestination = path.join(temporaryDirectory, "packs", archiveSlug);
        const rebuildDestination = path.join(temporaryDirectory, "rebuild", archiveSlug);
        await mkdir(packDestination, { recursive: true });
        await mkdir(rebuildDestination, { recursive: true });
        const packEnvironment = {
          ...environment,
          npm_config_cache: path.join(temporaryDirectory, "pack-cache", archiveSlug),
        };
        archive = await pack(directory, packDestination, packEnvironment, npm);
        const rebuilt = await pack(
          directory,
          rebuildDestination,
          {
            ...packEnvironment,
            npm_config_cache: path.join(temporaryDirectory, "rebuild-cache", archiveSlug),
          },
          npm,
        );
        if (sha256(await readFile(archive)) !== sha256(await readFile(rebuilt))) {
          throw new Error(
            `packed external consumer archive rebuild differs for ${packageFile.name}`,
          );
        }
      }
      archiveEntries.push([packageFile.name, archive]);
      const archiveManifest = await readArchiveManifest(archive, packageFile.name, environment);
      assertManifestMatches(packageFile.name, packageFile, archiveManifest);
      archiveManifests.set(packageFile.name, archiveManifest);
    }
    assertExactInternalPins(sourceManifests);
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
        "--package-lock=true",
      ],
      {
        cwd: temporaryDirectory,
        env: environment,
        maxBuffer: 1_000_000,
      },
    );
    const lockPath = path.join(temporaryDirectory, "package-lock.json");
    const lockfile = JSON.parse(await readFile(lockPath, "utf8"));
    installLockHash = sha256(await readFile(lockPath));
    await writeFile(path.join(temporaryDirectory, "package-lock.sha256"), `${installLockHash}\n`);
    await assertInstalledPackages(temporaryDirectory, archives, archiveManifests, lockfile);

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
    await execFileAsync(nodeExecutable, [probePath], {
      cwd: temporaryDirectory,
      env: environment,
      maxBuffer: 1_000_000,
    });
    await assertTypoPropRejected(temporaryDirectory, environment, nodeExecutable, typescriptCli);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
  const elapsedMs = Math.round(performance.now() - startedAt);
  process.stdout.write(
    `sytui: packed external consumer gate passed (${String(elapsedMs)}ms; producer ${producerRevision}; sytui ${facadeArchiveHash}; lock ${installLockHash})\n`,
  );
}

function readRuntime() {
  const requestedRuntime = process.argv.at(-1) === "bun" ? "bun" : "node";
  if (requestedRuntime === "node") {
    return { command: assertTrustedFile(process.execPath, "node"), name: "Node" };
  }
  if (requestedRuntime === "bun") {
    if (typeof process.versions.bun !== "string") {
      throw new Error("packed external consumer requires Bun when invoked with bun");
    }
    return { command: assertTrustedFile(process.execPath, "bun"), name: "Bun" };
  }
  throw new Error(`unsupported packed runtime: ${String(requestedRuntime)}`);
}

function trustedCommand(name) {
  const candidates =
    process.platform === "win32"
      ? name === "git"
        ? ["C:\\Program Files\\Git\\cmd\\git.exe", "C:\\Program Files\\Git\\bin\\git.exe"]
        : ["C:\\Windows\\System32\\tar.exe"]
      : name === "git"
        ? ["/usr/bin/git", "/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"]
        : ["/usr/bin/tar", "/bin/tar", "/usr/local/bin/tar", "/opt/homebrew/bin/tar"];
  for (const candidate of candidates) {
    try {
      return assertTrustedFile(candidate, name);
    } catch {
      // Try the next fixed system location; never consult PATH.
    }
  }
  throw new Error(`packed external consumer ${name} executable is unavailable`);
}

await main();
