#!/usr/bin/env node

import { readFileSync } from "node:fs";
import {
  createElement,
  decodeSliceMutationBatch,
  IncrementalComponentReconciler,
  lowerSemanticTree,
  semanticArtifactsForScene,
} from "@sytui/jsx";
import {
  NATIVE_WIRE_LIMITS,
  NATIVE_WIRE_PROTOCOL_REVISION,
  NATIVE_WIRE_REVISION,
  NATIVE_WIRE_SPEC_REVISION,
} from "@sytui/spec";

const corpusPath = process.env.SYTUI_CONFORMANCE_CORPUS;
if (corpusPath === undefined) {
  fail("SYTUI_CONFORMANCE_CORPUS is required");
}
const corpus = readJson(corpusPath);
const stimulusDefaults = corpus.stimulusDefaults;
const outputs = [];

for (const fixture of corpus.fixtures) {
  const stimulus = { ...stimulusDefaults, ...fixture.stimulus };
  const reconciler = new IncrementalComponentReconciler({
    styleRuntime: "rust",
    session: 1n,
  });
  let result = reconciler.reconcile(scene(stimulus, stimulus.text));
  const reconciliations = [result];
  const mutationHexes = [bytesToHex(result.encoded)];
  if (stimulus.nextText !== null) {
    result = reconciler.reconcile(scene(stimulus, stimulus.nextText));
    reconciliations.push(result);
    mutationHexes.push(bytesToHex(result.encoded));
  }
  const transaction = result.batch.operations.at(-1)?.transaction;
  if (typeof transaction !== "bigint") {
    fail("Node reconciler did not emit a commit for " + fixture.fixtureId);
  }
  const handles = Object.fromEntries(
    [...result.handles].map(([identity, handle]) => [identity, handle.node.toString()]),
  );
  if (process.env.SYTUI_CONFORMANCE_DROP_HANDLE === "status") {
    delete handles["root/key:status"];
  }
  if (stimulus.cancel) {
    reconciler.dispose();
  }
  const close = closeSnapshot(reconciler, stimulus.close);
  outputs.push({
    fixtureId: fixture.fixtureId,
    wire: { mutationHexes },
    scene: sceneSnapshot(result.root, handles),
    mutation: { accepted: true, transaction: transaction.toString() },
    style: styleSnapshot(reconciliations),
    unsupported: {
      events: "semantic event dispatch is owned by Rust; Node exposes no event API",
      focus: "focus routing is owned by Rust; Node exposes no focus API",
      input: "input dispatch is owned by Rust; Node exposes no input API",
      cancel: "cancel observation is owned by Rust; Node exposes no cancellation API",
    },
    close,
    error: errorSnapshot(stimulus),
    semanticSnapshot: semanticSnapshot(result.root, transaction),
    version: wireVersion(),
    limits: { ...NATIVE_WIRE_LIMITS },
  });
}

process.stdout.write(
  JSON.stringify({ adapterId: "node", language: "node", fixtures: outputs }) + "\n",
);

function scene(stimulus, textValue) {
  const child = stimulus.scene.children[0];
  const semanticName =
    process.env.SYTUI_CONFORMANCE_INJECT_DIVERGENCE === "semantic"
      ? textValue + " divergent"
      : textValue;
  return createElement(
    "view",
    { id: "1", className: stimulus.scene.className },
    [
      createElement(
        "text",
        {
          id: "2",
          className: child.className,
          text: textValue,
          semantics: { role: child.semanticRole, name: semanticName, value: textValue },
        },
        undefined,
        child.key,
      ),
    ],
    stimulus.scene.key,
  );
}

function sceneSnapshot(root, handles) {
  const child = root.children[0];
  if (root.kind !== "view" || child?.kind !== "text" || typeof child.props.text !== "string") {
    fail("Node reconciler returned an unexpected retained root");
  }
  const rootId = requiredHandle(handles, "root");
  const statusId = requiredHandle(handles, "root/key:status");
  return {
    rootId,
    nodes: [
      { children: [statusId], id: rootId, kind: "view" },
      { children: [], id: statusId, kind: "text", text: child.props.text },
    ],
  };
}

function requiredHandle(handles, identity) {
  const value = handles[identity];
  if (typeof value !== "string") fail("Node reconciler omitted retained handle " + identity);
  return value;
}

function closeSnapshot(reconciler, observe) {
  const first = reconciler.dispose();
  if (!observe) return unsupportedArtifact("close was not requested by this fixture");
  const second = reconciler.dispose();
  return { idempotent: first === second, state: reconciler.disposed ? "closed" : "open" };
}

function unsupportedArtifact(reason) {
  return { unsupported: true, reason };
}

function styleSnapshot(reconciliations) {
  return {
    classes: reconciliations.flatMap((result) =>
      result.batch.operations.flatMap((operation) =>
        operation.kind === "set-style-classes"
          ? operation.source.split(/\s+/u).filter(Boolean)
          : [],
      ),
    ),
  };
}

function semanticSnapshot(root, revision) {
  const sceneResult = lowerSemanticTree(root, {
    sessionGeneration: 1n,
    revision,
    baseRevision: revision === 1n ? null : revision - 1n,
    viewport: { columns: 80, rows: 24 },
  });
  if (!sceneResult.ok) fail("Node semantic runtime rejected the reconciled root");
  const artifacts = semanticArtifactsForScene(sceneResult.value, null);
  if (!artifacts.ok) fail("Node accessibility runtime rejected the semantic scene");
  return artifacts.value.accessibility;
}

function wireVersion() {
  return {
    nativeWire: NATIVE_WIRE_REVISION,
    specRevision: NATIVE_WIRE_SPEC_REVISION,
    protocol: { ...NATIVE_WIRE_PROTOCOL_REVISION },
  };
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function errorSnapshot(stimulus) {
  let limitRejected = false;
  try {
    new IncrementalComponentReconciler().reconcile(scene(stimulus, "x".repeat(65537)));
  } catch (error) {
    if (!hasCode(error, "batch-limit")) {
      fail("Node limit probe raised an unexpected error");
    }
    limitRejected = true;
  }
  let versionRejected = false;
  try {
    const revision = stimulus.invalidVersion;
    decodeSliceMutationBatch(
      Uint8Array.from([
        83,
        89,
        84,
        77,
        revision.major & 255,
        (revision.major >>> 8) & 255,
        revision.minor & 255,
        (revision.minor >>> 8) & 255,
        1,
        0,
        7,
      ]),
    );
  } catch (error) {
    if (!hasCode(error, "invalid-revision")) {
      fail("Node revision probe raised an unexpected error");
    }
    versionRejected = true;
  }
  return {
    invalidVersion: { rejected: versionRejected },
    limit: { rejected: limitRejected },
  };
}

function hasCode(error, code) {
  return error !== null && typeof error === "object" && error.code === code;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail("cannot read corpus: " + errorName(error));
  }
}

function errorName(error) {
  return error instanceof Error ? error.name : "unknown";
}

function fail(message) {
  process.stderr.write("Node conformance adapter refused: " + message + "\n");
  process.exit(2);
}
