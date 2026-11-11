import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { packagedClosureArchives } from "../../../../scripts/release/packaged-closure.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPOSITORY_ROOT = resolve(PACKAGE_ROOT, "../..");
const PACKAGES = [
  ["@sytui/spec", resolve(REPOSITORY_ROOT, "packages/sytui-spec")],
  ["@sytui/core", resolve(REPOSITORY_ROOT, "packages/sytui-core")],
  ["@sytui/jsx", resolve(REPOSITORY_ROOT, "packages/sytui-jsx")],
  ["@sytui/host-node", PACKAGE_ROOT],
];
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";
const PACKED_HOST_SEGMENT = JSON.stringify(`${sep}node_modules${sep}@sytui${sep}host-node${sep}`);

const VERIFY_SOURCE = String.raw`
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const host = await import("../../src/host/index.ts");
const core = await import("../../src/core/index.ts");
const resolvedEntry = fileURLToPath(await import.meta.resolve("../../src/host/index.ts"));
const packageRoot = realpathSync(dirname(dirname(resolvedEntry)));
const artifactPath = fileURLToPath(host.nativeArtifactUrl());
const expectedCell = process.env.SYTUI_NATIVE_EXPECTED_CELL;

assert.ok(
  realpathSync(resolvedEntry).includes(${PACKED_HOST_SEGMENT}),
  "host import escaped the packed consumer",
);
assert.equal(host.NATIVE_BUILD_CONFIGURATION.artifact, "dist/native/sytui-napi.node");
assert.equal(host.NATIVE_BUILD_CONFIGURATION.crate, "sytui-napi");
assert.equal(host.NATIVE_BUILD_CONFIGURATION.packageName, "@sytui/host-node");
assert.equal(typeof host.createSshSessionServer, "function");
assert.equal(typeof host.SshSessionServer, "function");
assert.equal(host.SSH_SESSION_SERVER_PROTOCOL, "sytui.ssh.session-server");
{
  const config = JSON.parse(readFileSync(join(packageRoot, "native-artifacts.json"), "utf8"));
  const cell = config.cells.find((candidate) => expectedCell === undefined
    ? join(packageRoot, candidate.artifact) === artifactPath
    : candidate.id === expectedCell);
  if (cell === undefined) throw new Error("packed consumer has no selected or expected native cell");
  assert.equal(process.platform, cell.os, "packed consumer platform differs from its native cell");
  assert.equal(process.arch, cell.arch, "packed consumer architecture differs from its native cell");
  const runtimeReport = process.report?.getReport?.();
  if (cell.libc === "musl") {
    assert.equal(
      runtimeReport?.header?.glibcVersionRuntime,
      undefined,
      "packed consumer selected a musl cell from a glibc runtime",
    );
  } else if (cell.libc === "gnu") {
    assert.equal(
      typeof runtimeReport?.header?.glibcVersionRuntime,
      "string",
      "packed consumer selected a GNU cell without a glibc runtime",
    );
  }
  assert.equal(artifactPath, join(packageRoot, cell.artifact));
  const attestation = JSON.parse(readFileSync(join(packageRoot, cell.attestation), "utf8"));
  assert.deepEqual(attestation.cell, cell);
  assert.deepEqual(attestation.target, {
    triple: cell.target,
    platform: cell.os,
    arch: cell.arch,
    libc: cell.libc,
  });
  assert.equal(attestation.artifact, cell.artifact);
  const artifactBytes = readFileSync(artifactPath);
  assert.equal(attestation.size, artifactBytes.byteLength);
  assert.equal(attestation.sha256, createHash("sha256").update(artifactBytes).digest("hex"));
  const provenance = JSON.parse(
    readFileSync(join(packageRoot, "dist/native/provenance.json"), "utf8"),
  );
  const provenanceCell = provenance.aggregate === true
    ? provenance.cells.find((candidate) => candidate.cell === cell.id)
    : provenance;
  if (provenanceCell === undefined) throw new Error("packed consumer has no expected provenance cell");
  assert.equal(provenanceCell.cell, cell.id);
  assert.equal(provenanceCell.target, cell.target);
  assert.equal(provenanceCell.attestation, cell.attestation);
  assert.equal(provenanceCell.artifact.path, cell.artifact);
  assert.equal(provenanceCell.artifact.sha256, attestation.sha256);
  assert.equal(provenanceCell.artifact.bytes, attestation.size);
}
assert.equal(existsSync(artifactPath), true, "packed consumer omitted the Node-API artifact");

const originalDlopen = process.dlopen;
let nativeLoads = 0;
let nativeSnapshotPath = "";
process.dlopen = function (...args) {
  nativeLoads += 1;
  nativeSnapshotPath = String(args[1]);
  return Reflect.apply(originalDlopen, process, args);
};
let binding;
try {
  binding = host.loadNativeBinding();
  host.loadNativeBinding();
} finally {
  process.dlopen = originalDlopen;
}
assert.equal(nativeLoads, 1, "cached native binding initialized more than once");
if (process.platform === "win32") {
  writeFileSync(process.env.SYTUI_WINDOWS_SNAPSHOT_REPORT, nativeSnapshotPath);
}
assert.equal(typeof binding.NativeSession, "function");
assert.equal(typeof binding.create, "function");
assert.equal(typeof host.createNativeOrchestrator, "function");

const sessions = [host.createNativeSession({ headless: true }), binding.create({ headless: true })];
for (const session of sessions) {
  assert.equal(session.isDisposed(), false);
  const observation = session.terminalObservation();
  assert.deepEqual(Object.keys(observation).sort(), [
    "route",
    "columns",
    "rows",
    "colorDepth",
    "inputIsTerminal",
    "outputIsTerminal",
    "headless",
    "hostRoute",
    "hostRouteGeneration",
    "hostRouteEpoch",
    "nativeSessionGeneration",
    "nativeRouteGeneration",
    "resizeGeneration",
  ].sort());
  assert.equal(observation.headless, true);
  assert.equal(observation.colorDepth, null);
  assert.equal(observation.inputIsTerminal, false);
  assert.equal(observation.outputIsTerminal, false);
  assert.equal(observation.hostRoute, null);
  assert.equal(observation.hostRouteGeneration, null);
  assert.equal(observation.hostRouteEpoch, null);
  assert.match(observation.nativeSessionGeneration, /^(0|[1-9]\d{0,19})$/u);
  assert.ok(BigInt(observation.nativeSessionGeneration) <= 18_446_744_073_709_551_615n);
  assert.equal(typeof observation.nativeRouteGeneration, "string");
  assert.ok(observation.nativeRouteGeneration.length > 0);
  assert.equal(observation.resizeGeneration, "0");
  session.dispose();
  assert.equal(session.isDisposed(), true);
  session.dispose();
  assert.equal(session.isDisposed(), true);
  assert.throws(
    () => session.commit(Buffer.from(firstBatch())),
    (error) =>
      error?.message.includes("SYTUI_NAPI_INVALID_STATE") &&
      error?.message.includes("native session is already disposed"),
  );
}

function u16(value) {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function u32(value) {
  return [
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ];
}

function u64(value) {
  const bytes = [];
  let remaining = BigInt(value);
  for (let index = 0; index < 8; index += 1) {
    bytes.push(Number(remaining & 0xffn));
    remaining >>= 8n;
  }
  return bytes;
}

function handle(node) {
  return [...u64(1), ...u64(node), ...u64(1)];
}

function firstBatch() {
  const text = new TextEncoder().encode("packed orchestrator");
  return Uint8Array.from([
    83,
    89,
    84,
    77,
    ...u16(0),
    ...u16(1),
    ...u16(3),
    1,
    ...handle(1),
    3,
    ...handle(2),
    ...handle(1),
    ...u32(text.byteLength),
    ...text,
    7,
    ...u64(1),
  ]);
}

function secondBatch() {
  const text = new TextEncoder().encode("source update");
  return Uint8Array.from([
    83,
    89,
    84,
    77,
    ...u16(0),
    ...u16(1),
    ...u16(2),
    4,
    ...handle(2),
    ...u32(text.byteLength),
    ...text,
    7,
    ...u64(2),
  ]);
}

class DeterministicSource {
  #listener = null;
  #revision = 0n;
  #disposed = false;

  subscribe(listener) {
    if (this.#disposed) throw new Error("sytui-runtime: source is disposed");
    this.#listener = listener;
    return () => {
      this.#listener = null;
    };
  }

  emit() {
    if (this.#disposed) return;
    this.#revision += 1n;
    this.#listener?.({
      revision: this.#revision,
      changes: [{ kind: "source", source: "packed-smoke" }],
    });
  }

  whenIdle() {
    return Promise.resolve();
  }

  dispose() {
    this.#disposed = true;
    this.#listener = null;
  }
}

const source = new DeterministicSource();
const session = host.createNativeSession({ headless: true });
let reconcileCount = 0;
const reasons = [];
let reconcilerDisposed = false;
const reconciler = {
  reconcile(reason) {
    reasons.push(reason.kind);
    reconcileCount += 1;
    if (reconcileCount === 1) return firstBatch();
    if (reconcileCount === 2) return secondBatch();
    return null;
  },
  dispose() {
    reconcilerDisposed = true;
  },
};
const orchestrator = host.createNativeOrchestrator({
  session,
  source,
  reconciler,
  onInputRecords: () => undefined,
  columns: 80,
  rows: 24,
});

async function drainNativeQueues() {
  for (let turn = 0; turn < 4; turn += 1) {
    const report = await orchestrator.wake();
    if (!report.more) return;
  }
  throw new Error("sytui-runtime: native orchestrator left work after four bounded drains");
}

await orchestrator.flush();
await drainNativeQueues();
assert.deepEqual(reasons, ["initial"]);
assert.equal(session.pendingEvents(), 0);
assert.equal(session.lastFrameRevision(), "1");

source.emit();
await orchestrator.flush();
await drainNativeQueues();
assert.deepEqual(reasons, ["initial", "source"]);
assert.equal(session.pendingEvents(), 0);
assert.equal(
  session.lastFrameRevision(),
  "2",
  orchestrator.lastError instanceof Error ? orchestrator.lastError.message : String(orchestrator.lastError),
);

orchestrator.resize(100, 30);
await orchestrator.flush();
await drainNativeQueues();
assert.deepEqual(reasons, ["initial", "source", "initial"]);
assert.equal(session.pendingInputEvents(), 0);
assert.equal(session.diagnostics().disposed, false);

const resizeSeen = [];
const interaction = new host.InputInteractionHost({
  commands: new core.CommandRegistry(),
  dispatcher: new core.EventDispatcher(),
  focus: new core.FocusManager(),
  hitTester: new core.HitTester(),
  onResize: (event) => resizeSeen.push([event.columns, event.rows]),
});
const accessibility = core.createAccessibilitySnapshot({
  focusedNodeId: null,
  fullResync: true,
  nodes: [],
  revision: 1n,
  sessionGeneration: 1n,
});
assert.equal(accessibility.ok, true);
assert.deepEqual(
  interaction.replaceArtifacts({
    accessibility: accessibility.value,
    bindings: [],
    focusOrder: [],
    focusScopes: [],
    hitRegions: [],
    parents: [],
    sceneRevision: "1",
    sessionGeneration: "1",
    targets: [],
  }),
  { ok: true, value: true },
);
const route = new host.NativeInteractionRouteBridge({
  interaction,
  sessionGeneration: "1",
});
const nativeFrameRevision = session.lastFrameRevision();
assert.equal(nativeFrameRevision, "2");
assert.deepEqual(
  route.publish({
    sessionGeneration: "1",
    sceneRevision: "1",
    targets: [],
    commit: {
      acknowledged: true,
      transaction: nativeFrameRevision,
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "0",
      viewport: { columns: 100, rows: 30 },
    },
  }),
  { ok: true, value: true },
);
async function waitForInputReady(inputSession) {
  if (inputSession.pendingReadyInputEvents() > 0) return;
  await new Promise((resolve) => {
    inputSession.setWakeHandler(() => {
      if (inputSession.pendingReadyInputEvents() > 0) resolve();
    });
  });
  inputSession.setWakeHandler(null);
}

const inputSession = host.createNativeSession({ headless: true });
assert.equal(inputSession.feedInput(Uint8Array.from([27, 91, 65])), 1);
await waitForInputReady(inputSession);
const encodedInput = inputSession.drainInputEvents(4);
const inputBatch = host.decodeSemanticEventBatch(encodedInput);
assert.equal(inputBatch.events.length, 1);
assert.equal(inputBatch.events[0]?.kind, "key");
await route.onInput(inputBatch);

assert.equal(inputSession.resize(101, 31).columns, 101);
await waitForInputReady(inputSession);
const encodedResize = inputSession.drainInputEvents(4);
const resizeBatch = host.decodeSemanticEventBatch(encodedResize);
assert.equal(resizeBatch.events.length, 1);
await route.onInput(resizeBatch);
assert.deepEqual(resizeSeen, [[101, 31]]);
inputSession.dispose();

const committedRevision = session.lastFrameRevision();
orchestrator.dispose();
assert.equal(orchestrator.closed, true);
await orchestrator.disposeAsync();
assert.equal(session.isDisposed(), true);
assert.equal(reconcilerDisposed, true);
source.emit();
await new Promise((resolve) => setImmediate(resolve));
assert.equal(reconcileCount, 3);
assert.equal(committedRevision, "2");

const missingArtifact = join(packageRoot, "dist/native/missing.node");
assert.throws(
  () => host.loadNativeBinding({ artifactPath: missingArtifact }),
  (error) =>
    error?.code === "SYTUI_NATIVE_ARTIFACT_INVALID" &&
    error?.artifactPath === missingArtifact &&
    error?.message.includes("manifest-declared artifact"),
);
assert.throws(
  () => host.loadNativeBinding({ artifactPath: new URL("data:text/plain,invalid") }),
  (error) => error?.code === "SYTUI_NATIVE_ARTIFACT_INVALID",
);

process.stdout.write(
  "sytui-runtime: " +
    (process.versions.bun === undefined ? "node" : "bun") +
    " " +
    process.version +
    " packed Node-API session passed" +
    String.fromCharCode(10),
);
process.exit(0);
`;

function packageTarball(directory, destination) {
  const output = execFileSync(
    NPM_COMMAND,
    ["pack", "--ignore-scripts", "--pack-destination", destination, "--json", "--loglevel=error"],
    { cwd: directory, encoding: "utf8", shell: process.platform === "win32" },
  );
  const records = JSON.parse(output);
  const filename = records[0]?.filename;
  if (typeof filename !== "string") {
    throw new Error(`sytui-runtime: npm pack returned no tarball for ${directory}`);
  }
  const tarball = join(destination, filename);
  if (!existsSync(tarball)) throw new Error(`sytui-runtime: missing packed ${directory}`);
  return tarball;
}

function runNpm(args, cwd) {
  execFileSync(NPM_COMMAND, args, {
    cwd,
    stdio: "inherit",
    shell: process.platform === "win32",
    env: {
      ...process.env,
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_loglevel: "error",
      npm_config_offline: "true",
      npm_config_progress: "false",
      npm_config_update_notifier: "false",
    },
  });
}

function retainedWindowsSnapshot(root) {
  const snapshots = readdirSync(root);
  assert.equal(snapshots.length, 1, "Windows native snapshot ownership was not singular");
  return join(root, snapshots[0], "verified.node");
}

const temporaryDirectory = mkdtempSync(join(tmpdir(), "sytui-host-runtime-"));
let windowsSnapshotRoot = "";
try {
  const packsDirectory = join(temporaryDirectory, "packs");
  const consumerDirectory = join(temporaryDirectory, "consumer");
  const nativeSnapshotReport = join(temporaryDirectory, "native-snapshot-path");
  mkdirSync(packsDirectory);
  mkdirSync(consumerDirectory);
  const tarballs = new Map();
  const closureTarballs =
    process.env.SYTUI_PACKAGED_CLOSURE_DIR === undefined
      ? undefined
      : packagedClosureArchives(
          process.env.SYTUI_PACKAGED_CLOSURE_DIR,
          PACKAGES.map(([name]) => name),
        );
  for (const [name, directory] of PACKAGES) {
    tarballs.set(name, closureTarballs?.get(name) ?? packageTarball(directory, packsDirectory));
  }

  writeFileSync(
    join(consumerDirectory, "package.json"),
    `${JSON.stringify(
      {
        name: "sytui-host-runtime-consumer",
        private: true,
        type: "module",
        dependencies: Object.fromEntries(
          PACKAGES.map(([name]) => [name, `file:${tarballs.get(name)}`]),
        ),
      },
      null,
      2,
    )}\n`,
  );
  runNpm(
    [
      "install",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--no-package-lock",
      "--offline",
      "--loglevel=error",
    ],
    consumerDirectory,
  );
  const consumerNodeModules = realpathSync(join(consumerDirectory, "node_modules"));
  const installedHost = realpathSync(join(consumerNodeModules, "@sytui/host-node"));
  assert.equal(relative(consumerNodeModules, installedHost).startsWith(`@sytui${sep}`), true);
  writeFileSync(join(consumerDirectory, "verify.mjs"), VERIFY_SOURCE);

  const runtimeEnvironment =
    process.platform === "win32"
      ? {
          ...process.env,
          SYTUI_WINDOWS_SNAPSHOT_REPORT: nativeSnapshotReport,
        }
      : process.env;

  const result = spawnSync(process.execPath, ["verify.mjs"], {
    cwd: consumerDirectory,
    stdio: "inherit",
    env: runtimeEnvironment,
    windowsHide: true,
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  if (process.platform === "win32" && result.status === 0) {
    const staleSnapshot = readFileSync(nativeSnapshotReport, "utf8");
    windowsSnapshotRoot = dirname(dirname(staleSnapshot));
    assert.equal(retainedWindowsSnapshot(windowsSnapshotRoot), staleSnapshot);
    writeFileSync(
      join(consumerDirectory, "reload.mjs"),
      'const host = await import("../../src/host/index.ts"); host.loadNativeBinding();\n',
    );
    const reload = spawnSync(process.execPath, ["reload.mjs"], {
      cwd: consumerDirectory,
      stdio: "inherit",
      env: runtimeEnvironment,
      windowsHide: true,
    });
    if (reload.error !== undefined) throw reload.error;
    assert.equal(reload.status, 0, "Windows native snapshot reclaim process failed");
    assert.equal(existsSync(staleSnapshot), false, "stale Windows native snapshot was retained");
    retainedWindowsSnapshot(windowsSnapshotRoot);
  }
} finally {
  if (windowsSnapshotRoot.length > 0) {
    rmSync(windowsSnapshotRoot, { recursive: true, force: true });
  }
  rmSync(temporaryDirectory, { recursive: true, force: true });
}
