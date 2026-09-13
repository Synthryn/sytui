#!/usr/bin/env node

import { readFileSync } from "node:fs";
import {
  createElement,
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  IncrementalComponentReconciler,
  lowerSemanticTree,
  semanticArtifactsForScene,
} from "@sytui/jsx";
import { CommandRegistry, EventDispatcher, FocusManager, HitTester } from "@sytui/core";
import { createInputInteractionArtifactSnapshot, InputInteractionHost } from "@sytui/host-node";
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
  const interactions = interactionSnapshots(stimulus, transaction);
  const cancel = await cancelSnapshot(interactions.host, stimulus.cancel);
  const close = closeSnapshot(reconciler);
  outputs.push({
    fixtureId: fixture.fixtureId,
    wire: { mutationHexes },
    scene: sceneSnapshot(result.root, handles),
    mutation: { accepted: true, transaction: transaction.toString() },
    style: styleSnapshot(reconciliations),
    unsupported: {},
    focus: interactions.focus,
    input: interactions.input,
    events: interactions.events,
    cancel,
    close,
    error: errorSnapshot(stimulus),
    semanticSnapshot: semanticSnapshot(result.root, transaction, interactions.focusedNodeId),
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

function closeSnapshot(reconciler) {
  const first = reconciler.dispose();
  const second = reconciler.dispose();
  return { idempotent: first === second, state: reconciler.disposed ? "closed" : "open" };
}

function interactionSnapshots(stimulus, transaction) {
  const root = interactionScene(stimulus, stimulus.text);
  const lowered = lowerSemanticTree(root, {
    sessionGeneration: 1n,
    revision: transaction,
    baseRevision: transaction === 1n ? null : transaction - 1n,
    viewport: { columns: 80, rows: 24 },
  });
  if (!lowered.ok) fail("Node interaction runtime rejected the reconciled root");
  const artifacts = semanticArtifactsForScene(lowered.value, null);
  if (!artifacts.ok) fail("Node interaction runtime rejected the semantic scene");
  const interaction = createInputInteractionArtifactSnapshot({
    accessibility: artifacts.value.accessibility,
    ...artifacts.value.interaction,
    sceneRevision: transaction.toString(),
    sessionGeneration: "1",
  });
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onCommand: () => undefined,
  });
  const prepared = host.prepareArtifacts(interaction);
  if (!prepared.ok || !host.commitArtifacts(prepared.value).ok) {
    fail("Node interaction runtime rejected the interaction artifacts");
  }
  const focused = host.focusNode(2n);
  if (!focused.ok || focused.value !== 2n) {
    fail("Node interaction runtime rejected the real focus route");
  }
  const focus = host.snapshot;
  const input = stimulus.input;
  const dispatched = host.dispatch({
    type: "key",
    key: input.key,
    modifiers: input.modifiers.map((modifier) => (modifier === "ctrl" ? "control" : modifier)),
    routeGeneration: "0",
  });
  if (!dispatched.ok) fail("Node interaction runtime rejected the input event");
  const command = dispatched.value.command;
  if (command === null) fail("Node interaction runtime did not route the input command");
  return {
    host,
    focusedNodeId: focus.focusedNodeId,
    focus: {
      focusedNodeId: focus.focusedNodeId?.toString() ?? null,
      order: interaction.focusOrder.map((nodeId) => nodeId.toString()),
      scope: "root",
    },
    input: {
      commandId: command.commandId,
      key: input.key,
      modifiers: input.modifiers,
      outcome: dispatched.value.handled ? "completed" : "rejected",
      route: dispatched.value.route,
    },
    events: eventSnapshots(dispatched.value),
  };
}

function eventSnapshots(receipt) {
  const targetId = receipt.targetId;
  if (typeof targetId !== "bigint" || targetId < 0n) {
    fail("Node interaction runtime did not identify the dispatched target");
  }
  const events = [];
  const keyboardEvent = receipt.keyboard?.event;
  if (receipt.event.type === "key" && keyboardEvent !== null && keyboardEvent !== undefined) {
    events.push({
      kind: "keyboard",
      key: receipt.event.key,
      modifiers: receipt.event.modifiers,
      sequence: String(events.length + 1),
      targetId: targetId.toString(),
    });
  }
  const command = receipt.command;
  if (command !== null) {
    const commandTargetId = command.targetId ?? targetId;
    if (typeof commandTargetId !== "bigint" || commandTargetId < 0n) {
      fail("Node interaction runtime did not identify the command target");
    }
    events.push({
      actionId: String(command.actionId),
      commandId: command.commandId,
      inputRoute: command.inputRoute,
      kind: "action",
      outcome: receipt.handled ? "completed" : "rejected",
      sequence: String(events.length + 1),
      targetId: commandTargetId.toString(),
    });
  }
  return events;
}

function interactionScene(stimulus, textValue) {
  const child = stimulus.scene.children[0];
  const input = stimulus.input;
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
          style: { interaction: { focusable: true } },
          bindings: [
            {
              actionId: "1",
              commandId: input.commandId,
              keyboardRoutes: [{ keys: [input.key] }],
            },
          ],
          semantics: { role: child.semanticRole, name: textValue, value: textValue },
        },
        undefined,
        child.key,
      ),
    ],
    stimulus.scene.key,
  );
}

async function cancelSnapshot(host, requested) {
  if (process.env.SYTUI_CONFORMANCE_OMIT_CANCEL === "1") requested = false;
  const closing = requested ? host.close() : Promise.resolve();
  const late = host.dispatch({ type: "key", key: "Enter", modifiers: [], routeGeneration: "0" });
  await closing;
  const ignored = !late.ok;
  if (!requested) await host.close();
  return {
    lateEvents: ignored ? "ignored" : "accepted",
    state: ignored ? "cancelled" : "active",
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

function semanticSnapshot(root, revision, focusedNodeId) {
  const sceneResult = lowerSemanticTree(root, {
    sessionGeneration: 1n,
    revision,
    baseRevision: revision === 1n ? null : revision - 1n,
    viewport: { columns: 80, rows: 24 },
  });
  if (!sceneResult.ok) fail("Node semantic runtime rejected the reconciled root");
  const artifacts = semanticArtifactsForScene(sceneResult.value, focusedNodeId);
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
    const encoded = encodeSliceMutationBatch(limitBatch(stimulus.limit.maxRecords));
    decodeSliceMutationBatch(encoded);
  } catch (error) {
    if (!hasCode(error, "commit-invalid")) {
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

function limitBatch(maxRecords) {
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1) {
    fail("Node limit probe received an invalid record count");
  }
  const operations = Array.from({ length: maxRecords - 1 }, (_, index) => ({
    kind: "create-root",
    handle: { session: 1n, node: BigInt(index + 1), generation: 1n },
  }));
  operations.push({ kind: "commit", transaction: 1n });
  return { revision: NATIVE_WIRE_PROTOCOL_REVISION, operations };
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
