#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { captureRustCloseSnapshot, crossLanguageExitCode } from "./cross-language-exit-status.mjs";
import {
  PYTHON_BINDING_PREFLIGHT,
  pythonBindingPreflightReason,
} from "./cross-language-python-preflight.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS_PATH = join(ROOT, "spec", "sytui", "cross-language-corpus.json");
const TESTING_DIST_PATH = join(ROOT, "packages", "sytui-testing", "dist", "index.js");
const HOST_DIST_PATH = join(ROOT, "packages", "sytui-host-node", "dist", "index.js");
const SPEC_DIST_PATH = join(ROOT, "packages", "sytui-spec", "dist", "index.js");
const FACADE_CONTEXT_DIST_PATH = join(
  ROOT,
  "packages",
  "sytui",
  "dist",
  "native-facade-context.js",
);
const NODE_MAJOR = 22;
const COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_CORPUS_BYTES = 4 * 1024 * 1024;
const MAX_ADAPTER_OUTPUT_BYTES = 8 * 1024 * 1024;
const compareText = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
const strict = process.argv.includes("--strict");
const injectedDivergence = process.argv
  .find((argument) => argument.startsWith("--inject-divergence="))
  ?.slice("--inject-divergence=".length);
const injectedMissingHandle = process.argv
  .find((argument) => argument.startsWith("--inject-missing-handle="))
  ?.slice("--inject-missing-handle=".length);
const injectedMissingCancel = process.argv
  .find((argument) => argument.startsWith("--inject-missing-cancel="))
  ?.slice("--inject-missing-cancel=".length);

const corpus = readJsonBounded(CORPUS_PATH, MAX_CORPUS_BYTES);
const testing = await loadModule(TESTING_DIST_PATH, "@sytui/testing");
const loaded = testing.validateCrossLanguageCorpus(corpus);
if (!loaded.ok) fail("corpus rejected: " + loaded.error.code);

const home = mkdtempSync(join(tmpdir(), "sytui-cross-language-"));
for (const directory of ["tmp", "cache", "config", "data"]) {
  mkdirSync(join(home, directory), { recursive: true });
}
const networkSandbox = detectNetworkSandbox();
try {
  let probes = [
    probeRust(),
    probeNode(home, networkSandbox),
    probePython(home, networkSandbox),
    probeGo(home, networkSandbox),
  ].map((probe) => validateProbeOutput(probe, loaded.value.fixtures));
  const authority = await loadAuthorityPackage();
  const rustArtifacts = captureRustAuthority(loaded.value.fixtures, authority);
  const adapterArtifacts = new Map([["rust", rustArtifacts]]);
  probes = probes.map((probe) => {
    if (probe.status !== "passed" || probe.language === "rust") return probe;
    try {
      adapterArtifacts.set(
        probe.adapterId,
        captureAdapterAuthority(probe, loaded.value.fixtures, authority),
      );
      return probe;
    } catch (error) {
      return failedProbe(
        probe,
        error instanceof Error ? error.message : "Rust authority capture failed",
      );
    }
  });

  const adapters = probes.map((probe) =>
    adapterForProbe(probe, loaded.value.fixtures, adapterArtifacts, authority),
  );
  const conformance = testing.runCrossLanguageConformance(adapters, loaded.value.fixtures, {
    authority: loaded.value.authority,
  });
  if (!conformance.ok) fail("conformance runner rejected inputs: " + conformance.error.code);

  const output = {
    schema: "sytui.cross-language.runner",
    revision: testing.CROSS_LANGUAGE_CORPUS_REVISION,
    authority: loaded.value.authority,
    networkSandbox,
    corpus: {
      fixtureCount: loaded.value.fixtures.length,
      fixtureIds: loaded.value.fixtures.map(({ fixtureId }) => fixtureId),
    },
    toolchains: probes.map(publicProbe),
    conformance: conformance.value,
  };
  process.stdout.write(JSON.stringify(output, null, 2) + "\n");

  process.exitCode = crossLanguageExitCode({
    probes,
    report: conformance.value,
    strict,
    injectedDivergence,
  });
} finally {
  rmSync(home, { force: true, recursive: true });
}

async function loadModule(path, label) {
  if (!existsSync(path)) fail(label + " is not built; run npm run build before conformance");
  return import(pathToFileURL(path).href);
}

async function loadAuthorityPackage() {
  return {
    facade: await loadModule(FACADE_CONTEXT_DIST_PATH, "sytui native facade context"),
    host: await loadModule(HOST_DIST_PATH, "@sytui/host-node"),
    spec: await loadModule(SPEC_DIST_PATH, "@sytui/spec"),
  };
}

function probeRust() {
  return runProbe({
    adapterId: "rust",
    language: "rust",
    command: findCommand(["rustc"]),
    versionArgs: ["--version"],
    versionCheck: (version) => /^rustc 1\.85(?:\.|$)/u.test(version),
    args: null,
    cwd: ROOT,
    requireSandbox: false,
    extraEnv: rustupEnvironment(),
  });
}

function rustupEnvironment() {
  const userHome = process.env.HOME ?? process.env.USERPROFILE;
  const rustupHome =
    process.env.RUSTUP_HOME ?? (userHome === undefined ? undefined : join(userHome, ".rustup"));
  return rustupHome === undefined ? {} : { RUSTUP_HOME: rustupHome };
}

function probeNode(isolatedHome, sandbox) {
  return runProbe({
    adapterId: "node",
    language: "node",
    command: process.execPath,
    versionArgs: ["--version"],
    versionCheck: (version) => versionMajor(version) === NODE_MAJOR,
    args: [join(ROOT, "scripts", "cross-language-node.mjs")],
    cwd: ROOT,
    home: isolatedHome,
    sandbox,
    requireSandbox: true,
    extraEnv: {
      SYTUI_CONFORMANCE_CORPUS: CORPUS_PATH,
      ...(injectedDivergence === "node" ? { SYTUI_CONFORMANCE_INJECT_DIVERGENCE: "semantic" } : {}),
      ...(injectedMissingHandle === "node" ? { SYTUI_CONFORMANCE_DROP_HANDLE: "status" } : {}),
      ...(injectedMissingCancel === "node" ? { SYTUI_CONFORMANCE_OMIT_CANCEL: "1" } : {}),
    },
    parseAdapterOutput: true,
  });
}

function probePython(isolatedHome, sandbox) {
  return runProbe({
    adapterId: "python",
    language: "python",
    command: findCommand(["python3", "python"]),
    versionArgs: ["--version"],
    versionCheck: (version) => {
      const [major, minor] = pythonVersion(version);
      return major === 3 && minor >= 8;
    },
    args: [join(ROOT, "scripts", "cross-language-python.py")],
    cwd: ROOT,
    home: isolatedHome,
    sandbox,
    requireSandbox: true,
    preflightArgs: ["-c", PYTHON_BINDING_PREFLIGHT],
    preflightCheck: pythonBindingPreflightReason,
    preflightFailureReason: "Python binding preflight could not run",
    extraEnv: {
      SYTUI_CONFORMANCE_CORPUS: CORPUS_PATH,
      ...(injectedMissingHandle === "python" ? { SYTUI_CONFORMANCE_DROP_HANDLE: "status" } : {}),
    },
    parseAdapterOutput: true,
  });
}

function probeGo(isolatedHome, sandbox) {
  const command = findCommand(["go"], ["version"]);
  const moduleCache = command === null ? null : commandEnvironment(command, "GOMODCACHE");
  return runProbe({
    adapterId: "go",
    language: "go",
    command,
    versionArgs: ["version"],
    versionCheck: (version) => goVersion(version) >= 1.22,
    args: ["run", "./cmd/cross-language"],
    cwd: join(ROOT, "bindings", "go"),
    home: isolatedHome,
    sandbox,
    requireSandbox: true,
    extraEnv: {
      CGO_ENABLED: "1",
      ...(moduleCache === null ? {} : { GOMODCACHE: moduleCache }),
      SYTUI_CONFORMANCE_CORPUS: CORPUS_PATH,
    },
    parseAdapterOutput: true,
  });
}

function runProbe(options) {
  if (options.command === null) return unavailableProbe(options, "executable is not installed");
  const version = spawn(
    options.command,
    options.versionArgs,
    options.cwd,
    options.home,
    10_000,
    options.extraEnv ?? {},
    false,
    null,
  );
  if (version.status === "unavailable") return unavailableProbe(options, version.reason);
  if (version.status === "failed") return failedProbe(options, version.reason);
  if (!options.versionCheck(firstLine(version.stdout))) {
    return unavailableProbe(
      options,
      "version is outside the supported range (" + firstLine(version.stdout) + ")",
    );
  }
  if (options.requireSandbox && options.sandbox === null) {
    return unavailableProbe(options, "network namespace sandbox is unavailable");
  }
  if (options.preflightArgs !== undefined) {
    const preflight = spawn(
      options.command,
      options.preflightArgs,
      options.cwd,
      options.home,
      10_000,
      options.extraEnv ?? {},
      options.requireSandbox,
      options.sandbox,
    );
    if (preflight.status === "unavailable") return unavailableProbe(options, preflight.reason);
    if (preflight.status === "failed") {
      return unavailableProbe(options, options.preflightFailureReason);
    }
    const reason = options.preflightCheck(preflight.stdout);
    if (reason !== null) return unavailableProbe(options, reason);
  }
  if (options.args === null) {
    return Object.freeze({
      adapterId: options.adapterId,
      language: options.language,
      status: "passed",
      version: firstLine(version.stdout),
      command: options.command,
    });
  }
  const result = spawn(
    options.command,
    options.args,
    options.cwd,
    options.home,
    COMMAND_TIMEOUT_MS,
    options.extraEnv ?? {},
    options.requireSandbox,
    options.sandbox,
  );
  if (result.status === "unavailable") return unavailableProbe(options, result.reason);
  if (result.status === "failed") return failedProbe(options, result.reason);
  let adapterOutput = null;
  if (options.parseAdapterOutput) {
    try {
      adapterOutput = parseAdapterOutput(result.stdout, options.adapterId);
    } catch (error) {
      return failedProbe(
        options,
        error instanceof Error ? error.message : "malformed adapter output",
      );
    }
  }
  return Object.freeze({
    adapterId: options.adapterId,
    language: options.language,
    status: "passed",
    version: firstLine(version.stdout),
    command: options.command,
    adapterOutput,
  });
}

function validateProbeOutput(probe, fixtures) {
  if (
    probe.status !== "passed" ||
    probe.adapterOutput === undefined ||
    probe.adapterOutput === null
  ) {
    return probe;
  }
  try {
    validateAdapterPayload(probe.adapterOutput, fixtures, probe.adapterId, probe.language);
    return probe;
  } catch (error) {
    return failedProbe(probe, error instanceof Error ? error.message : "malformed adapter output");
  }
}

function adapterForProbe(probe, fixtures, artifacts, packages) {
  if (probe.status === "unavailable") {
    return {
      adapterId: probe.adapterId,
      language: probe.language,
      available: false,
      reason: probe.reason,
    };
  }
  if (probe.status === "failed") {
    return {
      adapterId: probe.adapterId,
      language: probe.language,
      available: true,
      unsupportedFields: unsupportedFieldsFor(probe.language),
      run: () => {
        throw new Error("toolchain probe failed for " + probe.adapterId);
      },
    };
  }
  if (probe.language === "rust") {
    const authority = artifacts.get("rust");
    return {
      adapterId: probe.adapterId,
      language: probe.language,
      available: true,
      unsupportedFields: unsupportedFieldsFor(probe.language),
      run: (fixture) => {
        const value = authority?.get(fixture.fixtureId);
        if (value === undefined) throw new Error("Rust authority omitted " + fixture.fixtureId);
        return {
          scene: value.scene,
          mutation: value.mutation,
          style: value.style,
          focus: value.focus,
          input: value.input,
          error: value.error,
          cancel: value.cancel,
          close: value.close,
          semanticSnapshot: value.semanticSnapshot,
          events: value.events,
          cellFrame: value.cellFrame,
          version: wireVersion(packages.spec),
          limits: { ...packages.spec.NATIVE_WIRE_LIMITS },
        };
      },
    };
  }
  const authority = artifacts.get(probe.adapterId);
  const records = new Map(
    probe.adapterOutput.fixtures.map((fixture) => [fixture.fixtureId, fixture]),
  );
  return {
    adapterId: probe.adapterId,
    language: probe.language,
    available: true,
    unsupportedFields: unsupportedFieldsFor(probe.language),
    run: (fixture) => {
      const child = records.get(fixture.fixtureId);
      const native = authority?.get(fixture.fixtureId);
      if (child === undefined || native === undefined) {
        throw new Error("adapter omitted " + fixture.fixtureId);
      }
      return completeOutput(child, native);
    },
  };
}

function completeOutput(child, native) {
  const unsupported = child.unsupported;
  return {
    scene: child.scene,
    mutation: native.mutation,
    style: child.style,
    focus: child.focus ?? unsupportedArtifact(unsupported.focus),
    input: child.input ?? unsupportedArtifact(unsupported.input),
    error: child.error,
    cancel: child.cancel ?? unsupportedArtifact(unsupported.cancel),
    close: child.close,
    semanticSnapshot: child.semanticSnapshot,
    events: child.events ?? unsupportedArtifact(unsupported.events),
    cellFrame: native.cellFrame,
    version: child.version,
    limits: child.limits,
  };
}

function unsupportedArtifact(reason) {
  return { unsupported: true, reason };
}

function unsupportedFieldsFor(language) {
  if (language === "rust") return [];
  if (language === "node") return ["events"];
  if (language === "python") return ["focus", "input", "semanticSnapshot"];
  if (language === "go") return ["focus", "input", "semanticSnapshot"];
  return [
    "scene",
    "style",
    "focus",
    "input",
    "error",
    "cancel",
    "close",
    "semanticSnapshot",
    "events",
  ];
}

function wireVersion(spec) {
  return {
    nativeWire: spec.NATIVE_WIRE_REVISION,
    specRevision: spec.NATIVE_WIRE_SPEC_REVISION,
    protocol: { ...spec.NATIVE_WIRE_PROTOCOL_REVISION },
  };
}

function captureRustAuthority(fixtures, packages) {
  const outputs = new Map();
  for (const fixture of fixtures) {
    const captured = captureRustSequence(
      canonicalMutationSequences(fixture.stimulus, packages.spec),
      packages,
      fixture.stimulus,
    );
    outputs.set(fixture.fixtureId, captured);
  }
  return outputs;
}

function captureAdapterAuthority(probe, fixtures, packages) {
  const outputs = new Map();
  const records = new Map(
    probe.adapterOutput.fixtures.map((fixture) => [fixture.fixtureId, fixture]),
  );
  for (const fixture of fixtures) {
    const record = records.get(fixture.fixtureId);
    if (record === undefined) throw new Error(probe.adapterId + " omitted " + fixture.fixtureId);
    const captured = captureRustSequence(record.wire.mutationHexes.map(decodeHex), packages);
    if (
      !isRecord(record.mutation) ||
      record.mutation.accepted !== captured.mutation.accepted ||
      record.mutation.transaction !== captured.mutation.transaction
    ) {
      throw new Error(probe.adapterId + " mutation receipt diverges from Rust acknowledgement");
    }
    outputs.set(fixture.fixtureId, captured);
  }
  return outputs;
}

function captureRustSequence(batches, packages, stimulus = null) {
  if (!Array.isArray(batches) || batches.length === 0 || batches.length > 4) {
    throw new Error("adapter mutation sequence is outside the bounded fixture limit");
  }
  const session = packages.host.createNativeSession({
    headless: true,
    runtimeVersion: "22.0.0",
  });
  let acknowledgement = null;
  try {
    for (const [index, batch] of batches.entries()) {
      const context = stimulus === null ? undefined : focusContext(index + 1, packages.facade);
      acknowledgement =
        context !== undefined && session.commitWithContext !== undefined
          ? session.commitWithContext(batch, context)
          : session.commit(batch);
      if (acknowledgement.accepted !== true) {
        throw new Error("Rust rejected an adapter mutation batch");
      }
      if (session.waitForCommit?.(acknowledgement.transaction) === false) {
        throw new Error("Rust did not publish the adapter commit");
      }
      session.drainEvents(16);
    }
    const applied = session.lastAppliedCommit?.();
    const nativeFrame = applied?.nativeFrame;
    if (nativeFrame === undefined || nativeFrame === null) {
      throw new Error("Rust did not publish a native CellFrame witness");
    }
    const output = {
      mutation: {
        accepted: acknowledgement.accepted,
        transaction: acknowledgement.transaction,
      },
      cellFrame: cellFrameFromNative(nativeFrame),
    };
    if (stimulus === null) return output;
    if (session.feedInput === undefined)
      throw new Error("Rust authority exposes no input feed API");
    // Admit the terminal focus report before the key so the shared event
    // sequence domain reserves the focus transition for the key/command pair.
    session.feedInput(Uint8Array.of(27, 91, 73));
    waitForReadyInput(session);
    session.drainInputEventsWithProvenance?.(16);
    session.feedInput(Uint8Array.of(13));
    waitForReadyInput(session);
    session.drainInputEventsWithProvenance?.(16);
    const authority = session.snapshot?.();
    if (authority === undefined || authority === null) {
      throw new Error("Rust authority omitted its native observables snapshot");
    }
    const error = rustErrorSnapshot(session, stimulus, packages.spec);
    const cancelled = rustCancelSnapshot(session, stimulus.cancel);
    const close = captureRustCloseSnapshot(session);
    return {
      ...output,
      scene: authority.scene,
      style: authority.style,
      focus: authority.focus,
      input: inputSnapshotFromReceipt(authority.input),
      error,
      cancel: cancelled,
      close,
      semanticSnapshot: authority.semanticSnapshot,
      events: authority.events.map(eventSnapshotFromReceipt),
      version: wireVersion(packages.spec),
      limits: { ...packages.spec.NATIVE_WIRE_LIMITS },
    };
  } finally {
    if (!session.isDisposed()) session.dispose();
  }
}

function focusContext(sceneRevision, facade) {
  const targetBindings = [{ publicNode: "2", nativeNode: "2", generation: "1" }];
  return facade.nativeCommitContext(
    {
      accessibility: { focusedNodeId: "2" },
      sceneRevision: String(sceneRevision),
      sessionGeneration: "1",
    },
    null,
    BigInt(sceneRevision),
    { columns: 80, rows: 24 },
    targetBindings,
    {},
    undefined,
    undefined,
    undefined,
  );
}

function waitForReadyInput(session) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    if ((session.pendingReadyInputEvents?.() ?? 0) > 0) return;
    Atomics.wait(wait, 0, 0, 1);
  }
  throw new Error("Rust input event did not become ready");
}

function inputSnapshotFromReceipt(receipt) {
  if (receipt === null)
    return { commandId: "", key: "", modifiers: [], outcome: "rejected", route: "keyboard" };
  return {
    commandId: receipt.commandId,
    key: receipt.key,
    modifiers: receipt.modifiers,
    outcome: receipt.outcome,
    route: receipt.route,
  };
}

function eventSnapshotFromReceipt(event) {
  if (event.kind === "keyboard") {
    return {
      kind: "keyboard",
      key: event.key,
      modifiers: event.modifiers,
      sequence: event.sequence,
      targetId: event.targetId,
    };
  }
  return {
    actionId: event.actionId,
    commandId: event.commandId,
    inputRoute: event.inputRoute,
    kind: "action",
    outcome: event.outcome,
    sequence: event.sequence,
    targetId: event.targetId,
  };
}

function rustErrorSnapshot(session, stimulus, spec) {
  let invalidVersion = false;
  const revision = stimulus.invalidVersion;
  try {
    session.commit(
      Uint8Array.from([
        ...spec.NATIVE_WIRE_MUTATION_MAGIC,
        ...u16(revision.major),
        ...u16(revision.minor),
        ...u16(1),
        7,
        ...u64(1),
      ]),
    );
  } catch {
    invalidVersion = true;
  }
  let limit = false;
  const maxRecords = stimulus.limit.maxRecords;
  const bytes = mutationHeader(maxRecords, spec);
  for (let index = 1; index < maxRecords; index += 1) {
    bytes.push(spec.NATIVE_WIRE_MUTATION_TAGS.createRoot, ...handle(index));
  }
  bytes.push(spec.NATIVE_WIRE_MUTATION_TAGS.commit, ...u64(1));
  try {
    session.commit(Uint8Array.from(bytes));
  } catch {
    limit = true;
  }
  return { invalidVersion: { rejected: invalidVersion }, limit: { rejected: limit } };
}

function rustCancelSnapshot(session, requested) {
  if (requested && !session.isDisposed()) session.dispose();
  let lateAccepted = false;
  try {
    session.feedInput(Uint8Array.of(13));
    lateAccepted = true;
  } catch {
    lateAccepted = false;
  }
  return {
    lateEvents: lateAccepted ? "accepted" : "ignored",
    state: lateAccepted ? "active" : "cancelled",
  };
}

function cellFrameFromNative(native) {
  return {
    columns: native.columns,
    rows: native.rows,
    cursor: native.cursor,
    spans: native.spans.map((span) => ({
      id: span.id,
      row: span.row,
      column: span.column,
      width: span.width,
      text: span.text,
      sourceStart: span.sourceStart,
      sourceEnd: span.sourceEnd,
      sourceNode: span.sourceNode,
    })),
  };
}

function canonicalMutationSequences(stimulus, spec) {
  const batches = [canonicalCreateBatch(stimulus.text, spec)];
  if (stimulus.nextText !== null) batches.push(canonicalUpdateBatch(stimulus.nextText, spec));
  return batches;
}

function canonicalCreateBatch(text, spec) {
  const encoded = new TextEncoder().encode(text);
  const bytes = mutationHeader(15, spec);
  bytes.push(spec.NATIVE_WIRE_MUTATION_TAGS.createRoot, ...handle(1));
  bytes.push(
    spec.NATIVE_WIRE_MUTATION_TAGS.createText,
    ...handle(2),
    ...handle(1),
    ...u32(encoded.byteLength),
    ...encoded,
  );
  bytes.push(
    spec.NATIVE_WIRE_MUTATION_TAGS.setStyleClasses,
    ...handle(1),
    ...textValue("col gap-1"),
  );
  bytes.push(
    spec.NATIVE_WIRE_MUTATION_TAGS.setStyleClasses,
    ...handle(2),
    ...textValue("fg-text bg-canvas"),
  );
  bytes.push(
    spec.NATIVE_WIRE_MUTATION_TAGS.setStyle,
    ...handle(2),
    ...textValue("focusable"),
    0,
    1,
  );
  bytes.push(...textProperty(spec, 2, "semanticRole", "button"));
  bytes.push(...textProperty(spec, 2, "semanticName", text));
  bytes.push(...textProperty(spec, 2, "semanticValue", text));
  bytes.push(...textProperty(spec, 2, "commandId", "shell.activate"));
  bytes.push(...textProperty(spec, 2, "actionId", "1"));
  bytes.push(...textProperty(spec, 2, "inputKey", "Enter"));
  bytes.push(...textProperty(spec, 2, "inputRoute", "keyboard"));
  bytes.push(spec.NATIVE_WIRE_MUTATION_TAGS.callbackToken, ...handle(2), ...u64(1));
  bytes.push(spec.NATIVE_WIRE_MUTATION_TAGS.append, ...handle(1), ...handle(2));
  bytes.push(spec.NATIVE_WIRE_MUTATION_TAGS.commit, ...u64(1));
  return Uint8Array.from(bytes);
}

function canonicalUpdateBatch(text, spec) {
  const encoded = new TextEncoder().encode(text);
  const bytes = mutationHeader(4, spec);
  bytes.push(
    spec.NATIVE_WIRE_MUTATION_TAGS.setText,
    ...handle(2),
    ...u32(encoded.byteLength),
    ...encoded,
  );
  bytes.push(...textProperty(spec, 2, "semanticName", text));
  bytes.push(...textProperty(spec, 2, "semanticValue", text));
  bytes.push(spec.NATIVE_WIRE_MUTATION_TAGS.commit, ...u64(2));
  return Uint8Array.from(bytes);
}

function textValue(value) {
  const encoded = new TextEncoder().encode(value);
  return [...u32(encoded.byteLength), ...encoded];
}

function textProperty(spec, node, name, value) {
  return [
    spec.NATIVE_WIRE_MUTATION_TAGS.setProperty,
    ...handle(node),
    ...textValue(name),
    2,
    ...textValue(value),
  ];
}

function mutationHeader(count, spec) {
  return [
    ...spec.NATIVE_WIRE_MUTATION_MAGIC,
    ...u16(spec.NATIVE_WIRE_PROTOCOL_REVISION.major),
    ...u16(spec.NATIVE_WIRE_PROTOCOL_REVISION.minor),
    ...u16(count),
  ];
}

function handle(node) {
  return [...u64(1), ...u64(node), ...u64(1)];
}

function u32(value) {
  return [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255];
}

function u16(value) {
  return [value & 255, (value >>> 8) & 255];
}

function u64(value) {
  const bytes = [];
  let remaining = BigInt(value);
  for (let index = 0; index < 8; index += 1) {
    bytes.push(Number(remaining & 255n));
    remaining >>= 8n;
  }
  return bytes;
}

function validateAdapterPayload(value, fixtures, adapterId, language) {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["adapterId", "fixtures", "language"]) ||
    value.adapterId !== adapterId ||
    value.language !== language ||
    !Array.isArray(value.fixtures) ||
    value.fixtures.length !== fixtures.length
  ) {
    throw new Error("adapter output identity or fixture count is malformed");
  }
  const expectedIds = new Set(fixtures.map(({ fixtureId }) => fixtureId));
  const seen = new Set();
  for (const fixture of value.fixtures) {
    if (
      !isRecord(fixture) ||
      Object.keys(fixture).some(
        (key) =>
          ![
            "cancel",
            "close",
            "error",
            "events",
            "fixtureId",
            "focus",
            "input",
            "limits",
            "mutation",
            "scene",
            "semanticSnapshot",
            "style",
            "unsupported",
            "version",
            "wire",
          ].includes(key),
      ) ||
      typeof fixture.fixtureId !== "string" ||
      seen.has(fixture.fixtureId) ||
      !expectedIds.has(fixture.fixtureId) ||
      !isRecord(fixture.wire) ||
      !hasExactKeys(fixture.wire, ["mutationHexes"]) ||
      !Array.isArray(fixture.wire.mutationHexes) ||
      fixture.wire.mutationHexes.length === 0 ||
      fixture.wire.mutationHexes.length > 4
    ) {
      throw new Error("adapter fixture wire payload is malformed");
    }
    for (const hex of fixture.wire.mutationHexes) {
      if (
        typeof hex !== "string" ||
        hex.length === 0 ||
        hex.length % 2 !== 0 ||
        hex.length > 2 * 1_048_576 ||
        !/^[0-9a-f]+$/u.test(hex)
      ) {
        throw new Error("adapter mutation bytes exceed the canonical wire bound");
      }
    }
    if (!isRecord(fixture.unsupported)) {
      throw new Error("adapter fixture unsupported observables are malformed");
    }
    const unsupportedFields = Object.keys(fixture.unsupported);
    if (
      unsupportedFields.some((field) => !["cancel", "events", "focus", "input"].includes(field))
    ) {
      throw new Error("adapter fixture unsupported observables are not explicit");
    }
    for (const field of ["cancel", "events", "focus", "input"]) {
      const observed = field in fixture;
      const declaredUnsupported = field in fixture.unsupported;
      if (observed === declaredUnsupported) {
        throw new Error("adapter fixture must observe or explicitly reject " + field);
      }
      if (
        declaredUnsupported &&
        (typeof fixture.unsupported[field] !== "string" ||
          fixture.unsupported[field].length === 0 ||
          Buffer.byteLength(fixture.unsupported[field], "utf8") > 256)
      ) {
        throw new Error("adapter fixture unsupported observable is malformed");
      }
    }
    for (const field of [
      "scene",
      "mutation",
      "style",
      "close",
      "error",
      "semanticSnapshot",
      "version",
      "limits",
    ]) {
      if (!(field in fixture)) throw new Error("adapter fixture omitted " + field);
    }
    assertBoundedJson(fixture, 16, 4096, 65_536);
    seen.add(fixture.fixtureId);
  }
}

function parseAdapterOutput(stdout, adapterId) {
  if (Buffer.byteLength(stdout, "utf8") > MAX_ADAPTER_OUTPUT_BYTES) {
    throw new Error(adapterId + " adapter output exceeds its byte bound");
  }
  const value = JSON.parse(stdout);
  assertBoundedJson(value, 24, 65_536, 1_048_576);
  return value;
}

function assertBoundedJson(value, depth, nodes, textBytes) {
  const budget = { nodes, textBytes };
  visitBoundedJson(value, depth, budget);
}

function visitBoundedJson(value, depth, budget) {
  if (depth < 0 || budget.nodes <= 0) throw new Error("adapter JSON exceeds traversal bounds");
  budget.nodes -= 1;
  if (typeof value === "string") {
    const bytes = Buffer.byteLength(value, "utf8");
    if (bytes > budget.textBytes) {
      throw new Error("adapter text exceeds its byte bound");
    }
    budget.textBytes -= bytes;
    return;
  }
  if (value === null || typeof value === "boolean" || typeof value === "number") return;
  if (Array.isArray(value)) {
    if (value.length > 4096) throw new Error("adapter array exceeds its item bound");
    for (const entry of value) visitBoundedJson(entry, depth - 1, budget);
    return;
  }
  if (!isRecord(value)) throw new Error("adapter output contains a non-JSON value");
  const keys = Object.keys(value);
  if (keys.length > 256) throw new Error("adapter object exceeds its key bound");
  for (const [key, entry] of Object.entries(value)) {
    const bytes = Buffer.byteLength(key, "utf8");
    if (bytes > 256 || bytes > budget.textBytes)
      throw new Error("adapter key exceeds its byte bound");
    budget.textBytes -= bytes;
    visitBoundedJson(entry, depth - 1, budget);
  }
}

function detectNetworkSandbox() {
  const bubblewrap = findExecutable(["bwrap", "bubblewrap"]);
  if (bubblewrap !== null) {
    const result = spawnSync(
      bubblewrap,
      [
        "--ro-bind",
        "/",
        "/",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--unshare-net",
        "--die-with-parent",
        "--",
        "true",
      ],
      { encoding: "utf8", timeout: 10_000, windowsHide: true },
    );
    if (result.error === undefined && result.status === 0) {
      return Object.freeze({ kind: "bubblewrap", command: bubblewrap, enforced: true });
    }
  }
  const unshare = findExecutable(["unshare"]);
  if (unshare !== null) {
    const result = spawnSync(unshare, ["--net", "--", "true"], {
      encoding: "utf8",
      timeout: 10_000,
      windowsHide: true,
    });
    if (result.error === undefined && result.status === 0) {
      return Object.freeze({ kind: "unshare", command: unshare, enforced: true });
    }
  }
  const sandboxExec = findExecutable(
    ["sandbox-exec"],
    ["-p", "(version 1) (deny network*) (allow default)", "--", "true"],
  );
  if (sandboxExec !== null) {
    const result = spawnSync(
      sandboxExec,
      ["-p", "(version 1) (deny network*) (allow default)", "--", "true"],
      { encoding: "utf8", timeout: 10_000, windowsHide: true },
    );
    if (result.error === undefined && result.status === 0) {
      return Object.freeze({ kind: "sandbox-exec", command: sandboxExec, enforced: true });
    }
  }
  return null;
}

function spawn(command, args, cwd, isolatedHome, timeout, extraEnv, requireSandbox, sandbox) {
  const effectiveHome = isolatedHome ?? tmpdir();
  const launch = sandboxLaunch(command, args, cwd, effectiveHome, requireSandbox, sandbox);
  if (launch === null) {
    return { status: "unavailable", reason: "network namespace sandbox is unavailable" };
  }
  let result;
  try {
    result = spawnSync(launch.command, launch.args, {
      cwd,
      env: hermeticEnvironment(effectiveHome, extraEnv),
      encoding: "utf8",
      maxBuffer: MAX_ADAPTER_OUTPUT_BYTES,
      timeout,
      windowsHide: true,
    });
  } catch (error) {
    return {
      status: "unavailable",
      reason: "could not start executable (" + errorName(error) + ")",
    };
  }
  if (result.error?.code === "ENOENT")
    return { status: "unavailable", reason: "executable is not installed" };
  if (result.error !== undefined)
    return { status: "failed", reason: "process error (" + errorName(result.error) + ")" };
  if (result.status !== 0) return { status: "failed", reason: "exit " + String(result.status) };
  return { status: "passed", stdout: result.stdout ?? "" };
}

function sandboxLaunch(command, args, cwd, isolatedHome, requireSandbox, sandbox) {
  if (!requireSandbox) return { command, args };
  if (sandbox === null) return null;
  if (sandbox.kind === "unshare") {
    return { command: sandbox.command, args: ["--net", "--", command, ...args] };
  }
  if (sandbox.kind === "sandbox-exec") {
    return {
      command: sandbox.command,
      args: ["-p", "(version 1) (deny network*) (allow default)", "--", command, ...args],
    };
  }
  return {
    command: sandbox.command,
    args: [
      "--ro-bind",
      "/",
      "/",
      "--dev",
      "/dev",
      "--proc",
      "/proc",
      "--bind",
      isolatedHome,
      isolatedHome,
      "--unshare-net",
      "--die-with-parent",
      "--chdir",
      cwd,
      "--",
      command,
      ...args,
    ],
  };
}

function hermeticEnvironment(isolatedHome, extraEnv) {
  const allowlist = ["PATH", "LANG", "LC_ALL", "TZ", "SystemRoot", "WINDIR", "PATHEXT", "ComSpec"];
  const environment = {};
  for (const key of allowlist) {
    const value = process.env[key];
    if (value !== undefined) environment[key] = value;
  }
  return {
    ...environment,
    ...extraEnv,
    CI: "1",
    HOME: isolatedHome,
    TMPDIR: join(isolatedHome, "tmp"),
    TMP: join(isolatedHome, "tmp"),
    TEMP: join(isolatedHome, "tmp"),
    XDG_CONFIG_HOME: join(isolatedHome, "config"),
    XDG_CACHE_HOME: join(isolatedHome, "cache"),
    XDG_DATA_HOME: join(isolatedHome, "data"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    CARGO_NET_OFFLINE: "true",
    GONOSUMDB: "*",
    GOPROXY: "off",
    GOENV: "off",
    GOTOOLCHAIN: "local",
    PIP_NO_INDEX: "1",
    PYTHONNOUSERSITE: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    npm_config_offline: "true",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    npm_config_cache: join(isolatedHome, "cache", "npm"),
    NO_PROXY: "*",
    no_proxy: "*",
    HTTP_PROXY: "",
    HTTPS_PROXY: "",
    ALL_PROXY: "",
    http_proxy: "",
    https_proxy: "",
    all_proxy: "",
  };
}

function unavailableProbe(options, reason) {
  return Object.freeze({
    adapterId: options.adapterId,
    language: options.language,
    status: "unavailable",
    reason,
  });
}

function failedProbe(options, reason) {
  return Object.freeze({
    adapterId: options.adapterId,
    language: options.language,
    status: "failed",
    reason,
  });
}

function publicProbe(probe) {
  const { adapterOutput: _adapterOutput, ...publicValue } = probe;
  return publicValue;
}

function findCommand(candidates, versionArgs = ["--version"]) {
  for (const candidate of candidates) {
    const path = findExecutable([candidate], versionArgs);
    if (path !== null) return path;
  }
  return null;
}

function findExecutable(candidates, versionArgs = ["--version"]) {
  for (const candidate of candidates) {
    const result = spawnSync(candidate, versionArgs, {
      encoding: "utf8",
      timeout: 10_000,
      windowsHide: true,
    });
    if (result.error === undefined && result.status === 0) return candidate;
  }
  return null;
}

function commandEnvironment(command, name) {
  const result = spawnSync(command, ["env", name], {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  if (result.error !== undefined || result.status !== 0) return null;
  const value = firstLine(result.stdout ?? "");
  return value.length === 0 ? null : value;
}

function readJsonBounded(path, maximum) {
  let metadata;
  try {
    metadata = lstatSync(path);
  } catch (error) {
    fail("cannot inspect " + path + ": " + errorName(error));
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) fail(path + " must be a regular file");
  if (statSync(path).size > maximum) fail(path + " exceeds the corpus byte bound");
  try {
    const text = readFileSync(path, "utf8");
    const value = JSON.parse(text);
    assertBoundedJson(value, 24, 65_536, maximum);
    return value;
  } catch (error) {
    fail("cannot read " + path + ": " + errorName(error));
  }
}

function decodeHex(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function firstLine(value) {
  return value.trim().split(/\r?\n/u)[0] ?? "";
}

function versionMajor(version) {
  const match = /^v?(\d+)/u.exec(version);
  return match === null ? -1 : Number(match[1]);
}

function pythonVersion(version) {
  const match = /Python\s+(\d+)\.(\d+)/u.exec(version);
  return match === null ? [0, 0] : [Number(match[1]), Number(match[2])];
}

function goVersion(version) {
  const match = /go(\d+)\.(\d+)/u.exec(version);
  return match === null ? 0 : Number(match[1] + "." + match[2]);
}

function errorName(error) {
  if (!(error instanceof Error)) return "unknown";
  const code = "code" in error && typeof error.code === "string" ? error.code : null;
  const detail = error.message.length > 0 ? ":" + error.message.slice(0, 120) : "";
  return (code === null ? error.name : error.name + ":" + code) + detail;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value, expected) {
  const actual = Object.keys(value).toSorted(compareText);
  const wanted = [...expected].toSorted(compareText);
  return actual.length === wanted.length && actual.every((key, index) => key === wanted[index]);
}

function fail(message) {
  process.stderr.write("cross-language conformance refused: " + message + "\n");
  process.exitCode = 2;
  throw new Error(message);
}
