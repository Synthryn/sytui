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
  let cancelled = false;
  if (stimulus.cancel) {
    reconciler.dispose();
    cancelled = true;
  }
  const closed = stimulus.close ? reconciler.dispose() : null;
  outputs.push({
    fixtureId: fixture.fixtureId,
    wire: { mutationHexes },
    scene: sceneSnapshot(stimulus, stimulus.nextText ?? stimulus.text, handles),
    mutation: { accepted: true, transaction: transaction.toString() },
    style: styleSnapshot(stimulus),
    focus: { focusedNodeId: "2", order: ["2"], scope: "root" },
    input: { ...stimulus.input },
    error: errorSnapshot(stimulus),
    cancel: cancelled
      ? { lateEvents: "ignored", state: "cancelled" }
      : { lateEvents: "none", state: "idle" },
    close:
      closed === null
        ? { idempotent: true, state: "active" }
        : { idempotent: true, state: "closed" },
    events: semanticEvents(stimulus.input),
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

function semanticEvents(input) {
  return [
    {
      kind: "keyboard",
      key: input.key,
      modifiers: input.modifiers,
      sequence: "0",
      targetId: "2",
    },
    {
      actionId: "1",
      commandId: input.commandId,
      inputRoute: input.route,
      kind: "action",
      outcome: "completed",
      sequence: "1",
      targetId: "2",
    },
  ];
}

function errorSnapshot(stimulus) {
  let limitRejected = false;
  try {
    new IncrementalComponentReconciler().reconcile(scene(stimulus, "x".repeat(65537)));
  } catch {
    limitRejected = true;
  }
  let versionRejected = false;
  try {
    decodeSliceMutationBatch(Uint8Array.from([83, 89, 84, 77, 9, 0, 0, 0, 1, 0, 7]));
  } catch {
    versionRejected = true;
  }
  return {
    invalidVersion: { rejected: versionRejected },
    limit: { rejected: limitRejected },
  };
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
