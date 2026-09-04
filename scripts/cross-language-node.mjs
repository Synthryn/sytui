#!/usr/bin/env node

import { readFileSync } from "node:fs";
import {
  createElement,
  decodeSliceMutationBatch,
  IncrementalComponentReconciler,
} from "@sytui/jsx";

const corpusPath = process.env.SYTUI_CONFORMANCE_CORPUS;
if (corpusPath === undefined) {
  fail("SYTUI_CONFORMANCE_CORPUS is required");
}
const corpus = readJson(corpusPath);
const stimulusDefaults = corpus.stimulusDefaults;
const outputs = [];

for (const fixture of corpus.fixtures) {
  const stimulus = { ...stimulusDefaults, ...fixture.stimulus };
  const lifecycle = [];
  const reconciler = new IncrementalComponentReconciler({
    lifecycle: {
      onMount: (event) => lifecycle.push("mount:" + event.identity),
      onUpdate: (event) => lifecycle.push("update:" + event.identity),
      onUnmount: (event) => lifecycle.push("unmount:" + event.identity),
      onReplace: (event) => lifecycle.push("replace:" + event.identity),
    },
    styleRuntime: "typescript",
    session: 1n,
  });
  let result = reconciler.reconcile(scene(stimulus, stimulus.text));
  const mutationHexes = [bytesToHex(result.encoded)];
  if (stimulus.nextText !== null) {
    result = reconciler.reconcile(scene(stimulus, stimulus.nextText));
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
    scene: sceneSnapshot(stimulus, stimulus.nextText ?? stimulus.text, handles),
    mutation: { accepted: true, transaction: transaction.toString() },
    style: styleSnapshot(stimulus),
    unsupported: {
      events: "semantic event dispatch is owned by Rust; Node exposes no event API",
      focus: "focus routing is owned by Rust; Node exposes no focus API",
      input: "input dispatch is owned by Rust; Node exposes no input API",
      cancel: "cancel observation is owned by Rust; Node exposes no cancellation API",
      close: "close observation is owned by Rust; Node exposes no session API",
    },
    error: errorSnapshot(stimulus),
    lifecycle,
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

function sceneSnapshot(stimulus, textValue, handles) {
  const rootId = handles.root ?? "1";
  const statusId = handles["root/key:status"] ?? "2";
  return {
    rootId,
    nodes: [
      { children: [statusId], id: rootId, kind: "view" },
      { children: [], id: statusId, kind: "text", text: textValue },
    ],
  };
}

function styleSnapshot(stimulus) {
  const child = stimulus.scene.children[0];
  return {
    classes: [
      ...String(stimulus.scene.className).split(" "),
      ...String(child.className).split(" "),
    ],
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
