import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  encodeSliceMutationBatch,
  HostIdentityReconciler,
  SLICE_PROTOCOL_REVISION,
} from "../../sytui-jsx/dist/index.js";
import { VirtualizationController } from "../../sytui-controllers/dist/index.js";
import { ScrollArea, Text } from "../../sytui-ui/dist/index.js";
import { createNativeTestHelper } from "../dist/native-test-helper.js";
import { nativeArtifactUrl } from "../dist/index.js";

function assert(condition, message) {
  if (!condition) throw new Error(`native helper smoke: ${message}`);
}

function record(value, label) {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), `${label} object`);
  return value;
}

function success(response, label) {
  assert(response.ok === true, `${label} failed: ${JSON.stringify(response.error)}`);
  return record(response.result, `${label} result`);
}

function target(value) {
  const recordValue = record(value, "target");
  assert(typeof recordValue.node === "string", "target node");
  assert(typeof recordValue.generation === "string", "target generation");
  assert(typeof recordValue.nativeNode === "string", "target native node");
  return recordValue;
}

const handle = (node) => ({ session: 1n, node: BigInt(node), generation: 1n });
const text = (value) => ({ kind: "text", value });
const encoded = encodeSliceMutationBatch({
  revision: SLICE_PROTOCOL_REVISION,
  operations: [
    { kind: "create-root", handle: handle(1) },
    { kind: "set-style", handle: handle(1), name: "width", value: text("cells:4") },
    { kind: "set-style", handle: handle(1), name: "height", value: text("cells:2") },
    { kind: "create-view", handle: handle(2), parent: handle(1) },
    { kind: "set-style", handle: handle(2), name: "width", value: text("cells:2") },
    { kind: "set-style", handle: handle(2), name: "height", value: text("cells:1") },
    { kind: "commit", transaction: 1n },
  ],
});
const helper = await createNativeTestHelper();
try {
  const created = success(await helper.request("create"), "create");
  assert(created.sessionId === "1", "session identity");
  success(await helper.request("evidence.receipt"), "readiness probe");

  success(
    await helper.request("commit", {
      bytes: [...encoded],
      context: {
        sessionGeneration: "1",
        sceneRevision: "1",
        rootEpoch: "1",
        columns: 4,
        rows: 2,
        targetBindings: [
          { publicNode: "1", nativeNode: "1", generation: "1" },
          { publicNode: "2", nativeNode: "2", generation: "1" },
        ],
      },
    }),
    "commit",
  );

  const capture = success(await helper.request("capture"), "capture");
  const commits = capture.commits;
  assert(Array.isArray(commits) && commits.length === 1, "captured commit");
  const readiness = await helper.readinessReceipts({ pageSize: 1 });
  assert(readiness.receipts.length === 1, "paged readiness receipt");
  assert(
    readiness.pageCount === 1 && readiness.counters.drainEventCount === 1,
    "readiness accounting",
  );
  assert(
    readiness.counters.workerReadyPublicationCount === 1 &&
      readiness.receipts[0].workerReadyPublicationCount === 1 &&
      Number.isSafeInteger(readiness.receipts[0].workerReadyPublicationMicros) &&
      readiness.receipts[0].workerReadyPublicationMicros >= 0,
    "worker publication timing",
  );
  const workerPhases = record(readiness.receipts[0].workerPhases, "worker phases");
  assert(workerPhases.totalMicros >= 0, "worker phase total");
  assert(typeof workerPhases.dominantSubphase === "string", "worker dominant phase");
  assert(readiness.streamHash.length === 64, "readiness stream hash");
  const applied = record(record(commits[0], "commit").applied, "applied commit");
  const geometry = record(applied.geometry, "geometry");
  assert(typeof geometry.geometryHash === "string", "geometry hash");
  assert(Array.isArray(geometry.hitRegions) && geometry.hitRegions.length >= 2, "hit regions");
  assert(Array.isArray(geometry.placements), "placements");
  const region = record(
    geometry.hitRegions.find((value) => record(value, "hit region").target.node === "2"),
    "child hit region",
  );
  const regionTarget = target(region.target);
  const placement = record(
    geometry.placements.find(
      (value) => record(value, "placement").nativeNode === regionTarget.nativeNode,
    ),
    "child placement",
  );
  const placementTarget = {
    node: placement.node,
    generation: placement.generation,
    nativeNode: placement.nativeNode,
  };
  const rect = record(region.clipRect ?? region.rect, "hit rect");
  const witness = {
    transaction: applied.transaction,
    sessionGeneration: applied.sessionGeneration,
    sceneRevision: applied.sceneRevision,
    rootEpoch: applied.rootEpoch,
    columns: applied.columns,
    rows: applied.rows,
    geometryHash: geometry.geometryHash,
  };

  success(
    await helper.request("mask.set", {
      masks: [
        {
          ...witness,
          region: regionTarget,
          target: regionTarget,
          bounds: rect,
          depth: 1,
          shapeGeneration: "1",
          data: Array(Number(rect.width) * Number(rect.height)).fill(255),
        },
      ],
    }),
    "mask set",
  );

  success(
    await helper.request("capture.pointer", {
      ...witness,
      pointerId: "1",
      placement: placementTarget,
      target: regionTarget,
    }),
    "pointer capture",
  );
  const moved = success(
    await helper.request("evidence.hit", { column: 3, row: 1, pointerId: "1" }),
    "captured pointer move",
  );
  assert(moved.captured === true && moved.target.node === "2", "captured move target");

  const stale = await helper.request("capture.pointer", {
    ...witness,
    sceneRevision: "2",
    pointerId: "2",
    placement: placementTarget,
    target: regionTarget,
  });
  assert(!stale.ok, "stale witness rejection");
  const foreign = await helper.request("capture.pointer", {
    ...witness,
    pointerId: "2",
    placement: placementTarget,
    target: { ...regionTarget, nativeNode: "999" },
  });
  assert(!foreign.ok, "forged target rejection");
  const otherPlacement = record(
    geometry.placements.find(
      (value) => record(value, "placement").nativeNode !== regionTarget.nativeNode,
    ),
    "other placement",
  );
  const crossTarget = await helper.request("capture.pointer", {
    ...witness,
    pointerId: "2",
    placement: {
      node: otherPlacement.node,
      generation: otherPlacement.generation,
      nativeNode: otherPlacement.nativeNode,
    },
    target: regionTarget,
  });
  assert(!crossTarget.ok, "cross-target placement rejection");
  const forgedRelease = await helper.request("release.pointer", {
    ...witness,
    pointerId: "1",
    placement: {
      node: otherPlacement.node,
      generation: otherPlacement.generation,
      nativeNode: otherPlacement.nativeNode,
    },
    target: regionTarget,
  });
  assert(!forgedRelease.ok, "forged release witness rejection");
  const retainedCapture = success(
    await helper.request("evidence.hit", { column: 3, row: 1, pointerId: "1" }),
    "capture after forged release",
  );
  assert(retainedCapture.captured === true, "forged release preserved capture");

  success(
    await helper.request("release.pointer", {
      ...witness,
      pointerId: "1",
      placement: placementTarget,
      target: regionTarget,
    }),
    "pointer release",
  );
  const released = success(
    await helper.request("evidence.hit", { column: 3, row: 1, pointerId: "1" }),
    "released pointer move",
  );
  assert(released.captured === false || released.target.node !== "2", "released move target");

  const malformed = await helper.send({
    requestId: "raw-malformed",
    request_id: "raw-duplicate",
    op: "status",
    protocol: "sytui-native-test",
    protocolRevision: { major: 0, minor: 3 },
    buildDigest: helper.buildDigest,
    sessionId: "1",
    sessionGeneration: "1",
  });
  assert(!malformed.ok, "raw envelope alias rejection");
  const crossSession = await helper.send({
    requestId: "raw-cross-session",
    op: "status",
    protocol: "sytui-native-test",
    protocolRevision: { major: 0, minor: 3 },
    buildDigest: helper.buildDigest,
    sessionId: "2",
    sessionGeneration: "2",
  });
  assert(!crossSession.ok, "cross-session request rejection");
  await assertRejects(
    helper.send({ payload: "x".repeat(1024 * 1024) }),
    "oversized adapter request",
  );
  success(await helper.request("status"), "status after negatives");
} finally {
  await helper.close();
}

await verifyMeasuredScrollProjection();
verifyAddonExports();

async function verifyMeasuredScrollProjection() {
  const scrollHelper = await createNativeTestHelper();
  const reconciler = new HostIdentityReconciler({ session: 1n });
  const controller = new VirtualizationController({ itemCount: 0, viewportSize: 1 });
  try {
    success(await scrollHelper.request("create"), "measured scroll session create");
    success(await scrollHelper.request("evidence.receipt"), "measured scroll readiness");

    const first = await commitScrollFrame(scrollHelper, reconciler, 40, 1, undefined, 5);
    const firstProjection = renderScroll(controller, first.applied, first.target, 40);
    assert(
      first.placement.scrollExtent.height > first.placement.contentRect.height,
      "Rust measured variable-height prose beyond the viewport",
    );
    assert(
      controller.snapshot.itemCount === first.placement.scrollExtent.height &&
        controller.snapshot.viewportSize === first.placement.contentRect.height &&
        controller.snapshot.offset === first.placement.scrollOffset.rows,
      "actual Rust geometry synchronizes controller",
    );
    const visibleChildAnchor = first.placement.visibleChildAnchor;
    const controllerAnchor = controller.snapshot.visibleChildAnchor;
    assert(
      visibleChildAnchor !== undefined &&
        visibleChildAnchor !== null &&
        controllerAnchor !== undefined &&
        controllerAnchor !== null &&
        controllerAnchor.child.node === visibleChildAnchor.child.node &&
        controllerAnchor.child.generation === visibleChildAnchor.child.generation &&
        controllerAnchor.child.nativeNode === visibleChildAnchor.child.nativeNode &&
        controllerAnchor.intraChildRow === visibleChildAnchor.intraChildRow &&
        controllerAnchor.viewportRow === visibleChildAnchor.viewportRow,
      "native visible child anchor reaches virtualization state without identity loss",
    );
    assert(
      firstProjection.props.offsetRow === first.placement.scrollOffset.rows,
      "actual applied offset reaches ScrollArea projection",
    );
    const userScroll = controller.scrollBy(1);
    assert(userScroll.ok, "controller accepts user scroll intent");
    const userOffset = controller.snapshot.offset;
    renderScroll(controller, first.applied, first.target, 40);
    assert(
      controller.snapshot.offset === userOffset,
      "same commit re-render preserves user offset",
    );
    const anchoredOffset = controller.snapshot.offset;

    const second = await commitScrollFrame(scrollHelper, reconciler, 80, 2, controller);
    assert(
      second.element.props.offsetRow === controller.snapshot.offset,
      "next render retains the committed anchor before native apply",
    );
    const secondProjection = renderScroll(controller, second.applied, second.target, 80);
    assert(
      controller.snapshot.itemCount === second.placement.scrollExtent.height &&
        controller.snapshot.offset === second.placement.scrollOffset.rows &&
        second.placement.scrollOffset.rows === anchoredOffset &&
        secondProjection.props.offsetRow === second.placement.scrollOffset.rows,
      "appended Rust commit retains and projects the committed anchor",
    );

    const latestSnapshot = controller.snapshot;
    const staleProjection = renderScroll(controller, first.applied, first.target, 40);
    assert(controller.snapshot === latestSnapshot, "stale applied commit cannot roll back state");
    assert(
      staleProjection.props.offsetRow === latestSnapshot.offset,
      "stale applied commit cannot roll back ScrollArea offset",
    );

    const otherPlacement = second.applied.geometry.placements.find(
      (placement) => placement.nativeNode !== second.target.nativeNode,
    );
    assert(otherPlacement !== undefined, "native commit includes a distinct target");
    const freshController = new VirtualizationController({ itemCount: 0, viewportSize: 1 });
    const freshSnapshot = freshController.snapshot;
    const freshForeignProjection = renderScroll(
      freshController,
      second.applied,
      otherPlacement,
      80,
    );
    assert(
      freshController.snapshot === freshSnapshot,
      "fresh controller rejects a sibling placement before its first measured sync",
    );
    assert(
      freshForeignProjection.props.semantics.value === "scroll geometry rejected" &&
        freshForeignProjection.props.style.interaction.disabled === true,
      "fresh sibling rejection is surfaced and disables the public ScrollArea",
    );

    const foreignProjection = renderScroll(controller, second.applied, otherPlacement, 80);
    assert(controller.snapshot === latestSnapshot, "foreign target cannot mutate controller");
    assert(
      foreignProjection.props.offsetRow === latestSnapshot.offset,
      "foreign target cannot change ScrollArea offset",
    );
    assert(
      foreignProjection.props.semantics.value === "scroll geometry rejected" &&
        foreignProjection.props.style.interaction.disabled === true,
      "bound sibling rejection is surfaced and disables the public ScrollArea",
    );

    const noncanonicalController = new VirtualizationController({ itemCount: 0, viewportSize: 1 });
    const noncanonicalProjection = renderScroll(
      noncanonicalController,
      second.applied,
      second.target,
      80,
      undefined,
      "01",
    );
    assert(
      noncanonicalProjection.props.semantics.value === "scroll geometry rejected" &&
        noncanonicalController.snapshot.itemCount === 0,
      "noncanonical decimal id fails closed without syncing geometry",
    );
  } finally {
    reconciler.dispose();
    await scrollHelper.close();
  }
}

function renderScroll(controller, commit, scrollTarget, lineCount, offsetRow, id = 1) {
  return ScrollArea({
    id,
    ...(commit === undefined
      ? { controller }
      : { measuredScroll: { controller, commit, target: scrollTarget } }),
    ...(offsetRow === undefined ? {} : { offsetRow }),
    children: Text({ text: scrollText(lineCount) }),
    style: scrollAreaStyle(),
  });
}

function scrollAreaStyle() {
  return { layout: { width: { kind: "cells", value: 4 }, height: { kind: "cells", value: 2 } } };
}

function scrollText(lineCount) {
  return Array.from({ length: lineCount }, (_, index) => `line${String(index % 10)}`).join("\n");
}

async function commitScrollFrame(
  scrollHelper,
  reconciler,
  lineCount,
  sceneRevision,
  controller,
  offsetRow,
) {
  const element = renderScroll(controller, undefined, undefined, lineCount, offsetRow);
  const result = reconciler.reconcile(element);
  const rootHandle = result.handles.get("root");
  if (rootHandle === undefined)
    throw new Error("native helper smoke: ScrollArea root handle missing");
  const targetBindings = [...result.handles.values()].map((sliceHandle) => {
    const node = sliceHandle.node.toString(10);
    return {
      publicNode: node,
      nativeNode: node,
      generation: sliceHandle.generation.toString(10),
    };
  });
  success(
    await scrollHelper.request("commit", {
      bytes: [...result.encoded],
      context: {
        sessionGeneration: "1",
        sceneRevision: String(sceneRevision),
        rootEpoch: "1",
        columns: 4,
        rows: 2,
        targetBindings,
      },
    }),
    `measured scroll commit ${String(sceneRevision)}`,
  );
  const capture = success(await scrollHelper.request("capture"), "measured scroll capture");
  const commits = capture.commits;
  if (!Array.isArray(commits) || commits.length === 0) {
    throw new Error("native helper smoke: applied ScrollArea commit missing");
  }
  const last = record(commits[commits.length - 1], "measured scroll commit");
  const applied = record(last.applied, "measured applied commit");
  if (applied.geometry?.witness?.sceneRevision !== String(sceneRevision)) {
    throw new Error("native helper smoke: applied commit witness mismatch");
  }
  const scrollTarget = targetForRoot(applied, rootHandle);
  const placement = placementForTarget(applied, scrollTarget);
  return { element, applied, target: scrollTarget, placement };
}

function targetForRoot(applied, rootHandle) {
  const placement = applied.geometry.placements.find(
    (candidate) => candidate.nativeNode === rootHandle.node.toString(10),
  );
  if (placement === undefined) throw new Error("native helper smoke: ScrollArea placement missing");
  return Object.freeze({
    node: placement.node,
    generation: placement.generation,
    nativeNode: placement.nativeNode,
  });
}

function placementForTarget(applied, scrollTarget) {
  const placement = applied.geometry.placements.find(
    (candidate) =>
      candidate.node === scrollTarget.node &&
      candidate.generation === scrollTarget.generation &&
      candidate.nativeNode === scrollTarget.nativeNode,
  );
  if (placement === undefined) throw new Error("native helper smoke: measured placement missing");
  return placement;
}

async function assertRejects(operation, label) {
  try {
    await operation;
  } catch {
    return;
  }
  throw new Error(`native helper smoke: ${label} did not reject`);
}

function verifyAddonExports() {
  const artifact = fileURLToPath(nativeArtifactUrl());
  const binding = createRequire(import.meta.url)(artifact);
  const forbidden = [
    "createTestCapability",
    "create_test_capability",
    "createNativeTestSession",
    "create_native_test_session",
  ];
  for (const name of forbidden) assert(!(name in binding), `production addon exposes ${name}`);
  const prototype = binding.NativeSession?.prototype;
  assert(prototype !== undefined, "production NativeSession export");
  for (const name of [
    "setHitTestMasks",
    "set_hit_test_masks",
    "capturePointer",
    "capture_pointer",
    "releasePointerCapture",
    "release_pointer_capture",
  ]) {
    assert(!(name in prototype), `production addon session exposes ${name}`);
  }
  const directory = mkdtempSync(join(tmpdir(), "sytui-native-addon-copy-"));
  const copied = join(directory, process.platform === "win32" ? "copied.node" : "copied.node");
  copyFileSync(artifact, copied);
  try {
    const copiedBinding = createRequire(import.meta.url)(copied);
    for (const name of forbidden) assert(!(name in copiedBinding), `copied addon exposes ${name}`);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
  assert(readFileSync(artifact).byteLength > 0, "production addon bytes");
}
