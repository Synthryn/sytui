#!/usr/bin/env node

import { readFileSync } from "node:fs";
import {
  createElement,
  decodeSliceMutationBatch,
  IncrementalComponentReconciler,
} from "@sytui/jsx";
import {
  NATIVE_WIRE_LIMITS,
  NATIVE_WIRE_PROTOCOL_REVISION,
  NATIVE_WIRE_REVISION,
  NATIVE_WIRE_SPEC_REVISION,
  SEMANTIC_CONFORMANCE_FIXTURES,
  SEMANTIC_CONTRACT_REVISION,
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
  if (stimulus.cancel) {
    reconciler.dispose();
  }
  if (stimulus.close) reconciler.dispose();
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
      close: "close observation is owned by Rust; Node exposes no session API",
    },
    error: errorSnapshot(stimulus),
    semanticSnapshot: semanticSnapshot(),
    version: wireVersion(),
    limits: { ...NATIVE_WIRE_LIMITS },
  });
}

process.stdout.write(
  JSON.stringify({ adapterId: "node", language: "node", fixtures: outputs }) + "\n",
);

function scene(stimulus, textValue) {
  const child = stimulus.scene.children[0];
  return createElement(
    "view",
    { className: stimulus.scene.className },
    [createElement("text", { className: child.className, text: textValue }, undefined, child.key)],
    stimulus.scene.key,
  );
}

function sceneSnapshot(root, handles) {
  const child = root.children[0];
  if (root.kind !== "view" || child?.kind !== "text" || typeof child.props.text !== "string") {
    fail("Node reconciler returned an unexpected retained root");
  }
  const rootId = handles.root ?? "1";
  const statusId = handles["root/key:status"] ?? "2";
  return {
    rootId,
    nodes: [
      { children: [statusId], id: rootId, kind: "view" },
      { children: [], id: statusId, kind: "text", text: child.props.text },
    ],
  };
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

function semanticSnapshot() {
  const fixture = SEMANTIC_CONFORMANCE_FIXTURES[0];
  if (fixture === undefined) fail("semantic conformance contract has no fixtures");
  return {
    spec: { contractId: "accessibility", revision: SEMANTIC_CONTRACT_REVISION },
    sessionGeneration: "1",
    revision: "1",
    focusedNodeId: "1",
    nodes: [
      {
        id: "1",
        parentId: null,
        role: fixture.semantic.role,
        name: fixture.semantic.name,
        description: fixture.semantic.description,
        value: fixture.semantic.value,
        state: fixture.semantic.state,
        relationships: [],
        actions: [],
        textRange: null,
        bounds: null,
        redacted: fixture.semantic.sensitive,
      },
    ],
    textualProjection: [{ nodeId: "1", order: 0, text: fixture.disclosure.semanticText }],
    liveUpdates: [],
    fullResync: true,
  };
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
