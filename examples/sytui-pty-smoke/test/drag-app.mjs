import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { NativeInteractionRouteBridge } from "@sytui/host-node";
import { createElement, useSyncExternalStore } from "react";
import { Button, Panel, Text, useRenderContext } from "@sytui/react";
import { createHostedApp } from "sytui/_internal/host";
import { createActionBinding, OutlineController } from "sytui/ui";

const coordinatePath = process.env.SYTUI_PTY_DRAG_COORDINATES;
const tracePath = process.env.SYTUI_PTY_DRAG_TRACE;
if (coordinatePath === undefined || tracePath === undefined) {
  throw new Error("PTY drag observation paths are required");
}

const nodeIds = new Map([
  ["alpha", 21n],
  ["beta", 22n],
]);

const nativeRouteHistory = [];

function mouseEventSummary(event) {
  return {
    action: event.action,
    button: event.button,
    column: event.column,
    row: event.row,
    pointerId: event.pointerId ?? null,
    routeGeneration: event.routeGeneration ?? null,
  };
}

function boundedRouteErrorDetails(value) {
  if (!Array.isArray(value)) return null;
  const details = value.slice(0, 4);
  return details.length > 0 &&
    details.every(
      (detail) => typeof detail === "string" && /^[A-Za-z0-9 /_.:-]{1,160}$/u.test(detail),
    )
    ? details
    : null;
}

function nativeRouteErrorSummary(error) {
  const code = error?.code;
  const operation = error?.operation;
  const redacted = error?.redacted === true;
  return {
    code: typeof code === "string" && /^[A-Za-z0-9_-]{1,96}$/u.test(code) ? code : null,
    operation:
      typeof operation === "string" && /^[A-Za-z0-9_.-]{1,96}$/u.test(operation) ? operation : null,
    expected: redacted ? boundedRouteErrorDetails(error?.expected) : null,
    received: redacted ? boundedRouteErrorDetails(error?.received) : null,
  };
}

function rememberNativeRoutes(records, admissions, results, error) {
  const entries = [];
  for (const [index, nativeRecord] of records.entries()) {
    if (nativeRecord.event.type !== "mouse") continue;
    const result = results?.[index];
    const admission = admissions[index];
    entries.push({
      sequence: nativeRecord.sequence,
      routeGeneration: nativeRecord.routeGeneration,
      event: mouseEventSummary(nativeRecord.event),
      target:
        nativeRecord.target === null
          ? null
          : {
              session: nativeRecord.target.session,
              node: nativeRecord.target.node,
              generation: nativeRecord.target.generation,
            },
      admission:
        admission === undefined
          ? null
          : {
              sequence: admission.sequence,
              admissionId: admission.admissionId ?? null,
              transaction: admission.transaction,
              sceneRevision: admission.sceneRevision,
              rootEpoch: admission.rootEpoch,
            },
      result:
        result === undefined
          ? error === undefined
            ? null
            : {
                ok: false,
                error: nativeRouteErrorSummary(error),
              }
          : result.ok
            ? {
                ok: true,
                targetId: result.value.targetId?.toString(10) ?? null,
                handled: result.value.handled,
              }
            : { ok: false, error: nativeRouteErrorSummary(result.error) },
    });
  }
  nativeRouteHistory.push(...entries);
  if (nativeRouteHistory.length > 8) nativeRouteHistory.splice(0, nativeRouteHistory.length - 8);
  return entries;
}

function dumpNativeRoutes(kind, details = {}) {
  appendFileSync(
    tracePath,
    `${JSON.stringify({ kind, ...details, routeRecords: details.routeRecords ?? nativeRouteHistory.slice(-8) })}\n`,
  );
}

function sameMouseEvent(left, right) {
  return (
    left.action === right.action &&
    left.button === right.button &&
    left.column === right.column &&
    left.row === right.row &&
    (left.pointerId ?? null) === (right.pointerId ?? null) &&
    (left.routeGeneration === null ||
      left.routeGeneration === undefined ||
      right.routeGeneration === null ||
      right.routeGeneration === undefined ||
      left.routeGeneration === right.routeGeneration)
  );
}

function reportUnmatchedMouseReceipts(events, receipts) {
  const mouseEvents = events.filter((event) => event.type === "mouse");
  const mouseReceipts = receipts.filter((receipt) => receipt.event.type === "mouse");
  const unmatched = mouseEvents.filter(
    (event) => !mouseReceipts.some((receipt) => sameMouseEvent(event, receipt.event)),
  );
  if (unmatched.length === 0) return;
  const matched = nativeRouteHistory.filter((routeRequest) =>
    unmatched.some((event) => sameMouseEvent(event, routeRequest.event)),
  );
  dumpNativeRoutes("native-route-unmatched", {
    events: unmatched.slice(-4).map(mouseEventSummary),
    routedReceiptCount: mouseReceipts.length,
    matchedRequestCount: matched.length,
    ...(matched.length === 0 ? {} : { routeRecords: matched }),
  });
}

function traceNativeInputRecords(records, admissions, dispatch) {
  const traceError = (error) => {
    const errorSummary = nativeRouteErrorSummary(error);
    const entries = rememberNativeRoutes(records, admissions, undefined, error);
    if (entries.length > 0) {
      dumpNativeRoutes("native-route-error", {
        error: {
          thrown: true,
          ...errorSummary,
        },
      });
    }
    throw error;
  };
  let operation;
  try {
    operation = dispatch();
  } catch (error) {
    return traceError(error);
  }
  return operation.then((results) => {
    const entries = rememberNativeRoutes(records, admissions, results);
    if (entries.some((entry) => !entry.result?.ok)) dumpNativeRoutes("native-route-result");
    return results;
  }, traceError);
}

const dispatchNativeInputRecordsBatchAsync = Object.getOwnPropertyDescriptor(
  NativeInteractionRouteBridge.prototype,
  "dispatchInputRecordsBatchAsync",
)?.value;
if (typeof dispatchNativeInputRecordsBatchAsync !== "function") {
  throw new Error("native input route batch hook is unavailable");
}
NativeInteractionRouteBridge.prototype.dispatchInputRecordsBatchAsync = function (
  records,
  admissions,
) {
  return traceNativeInputRecords(records, admissions, () =>
    Reflect.apply(dispatchNativeInputRecordsBatchAsync, this, [records, admissions]),
  );
};

async function verifyNativeRouteTrace() {
  const event = {
    type: "mouse",
    action: "press",
    button: "primary",
    column: 3,
    row: 13,
    pointerId: 7,
    routeGeneration: "9",
  };
  const nativeRecord = {
    sequence: "41",
    routeGeneration: "9",
    event,
    target: { session: "2", node: "21", generation: "4" },
  };
  const admission = {
    sequence: "41",
    admissionId: "5",
    transaction: "6",
    sceneRevision: "7",
    rootEpoch: "8",
  };
  const thrownError = {
    code: "TEST_ROUTE_REJECTED",
    operation: "interaction.native.route",
    expected: ["private thrown route detail"],
    received: ["private received route detail"],
    redacted: false,
  };
  const expectedRouteError = {
    code: "TEST_ROUTE_REJECTED",
    operation: "interaction.native.route",
    expected: null,
    received: null,
  };
  const injectedError = Object.assign(
    new Error("private route error must not be logged"),
    thrownError,
  );
  await assert.rejects(
    traceNativeInputRecords([nativeRecord], [admission], () => Promise.reject(injectedError)),
    (error) => error === injectedError,
  );
  reportUnmatchedMouseReceipts([event], []);

  const diagnostics = readFileSync(tracePath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const routeError = diagnostics.find((entry) => entry.kind === "native-route-error");
  const routed = routeError.routeRecords[0];
  assert.equal(routed.sequence, "41");
  assert.deepEqual(routed.event, mouseEventSummary(event));
  assert.deepEqual(routed.target, nativeRecord.target);
  assert.deepEqual(routed.admission, admission);
  assert.deepEqual(routed.result, { ok: false, error: expectedRouteError });
  assert.deepEqual(routeError.error, { thrown: true, ...expectedRouteError });
  const unmatched = diagnostics.find((entry) => entry.kind === "native-route-unmatched");
  assert.equal(unmatched.matchedRequestCount, 1);
  assert.equal(unmatched.routeRecords[0].sequence, "41");
  assert.doesNotMatch(readFileSync(tracePath, "utf8"), /private route error must not be logged/u);
  assert.doesNotMatch(readFileSync(tracePath, "utf8"), /private (?:thrown|received) route detail/u);

  const resultError = {
    code: "TEST_ROUTE_REJECTED",
    operation: "interaction.native.route",
    expected: [
      "a committed native route",
      "a current admission watermark",
      "a current route generation",
      "a matching native target",
      "discarded route detail",
    ],
    received: ["a stale native target"],
    redacted: true,
  };
  await traceNativeInputRecords([nativeRecord], [admission], () =>
    Promise.resolve([{ ok: false, error: resultError }]),
  );
  const routeResult = readFileSync(tracePath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .findLast((entry) => entry.kind === "native-route-result");
  assert.deepEqual(routeResult.routeRecords.at(-1).result, {
    ok: false,
    error: {
      code: "TEST_ROUTE_REJECTED",
      operation: "interaction.native.route",
      expected: resultError.expected.slice(0, 4),
      received: ["a stale native target"],
    },
  });
  assert.doesNotMatch(readFileSync(tracePath, "utf8"), /discarded route detail/u);

  const malformedError = {
    code: "TEST_ROUTE_REJECTED",
    operation: "interaction.native.route",
    expected: "private expected detail must not be logged",
    received: ["x".repeat(161)],
    redacted: true,
  };
  await traceNativeInputRecords([nativeRecord], [admission], () =>
    Promise.resolve([{ ok: false, error: malformedError }]),
  );
  const malformedResult = readFileSync(tracePath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .findLast((entry) => entry.kind === "native-route-result");
  assert.deepEqual(malformedResult.routeRecords.at(-1).result, {
    ok: false,
    error: {
      code: "TEST_ROUTE_REJECTED",
      operation: "interaction.native.route",
      expected: null,
      received: null,
    },
  });
  assert.doesNotMatch(
    readFileSync(tracePath, "utf8"),
    /private expected detail must not be logged/u,
  );
}

if (process.env.SYTUI_PTY_DRAG_ROUTE_TRACE_TEST === "1") {
  await verifyNativeRouteTrace();
  process.exit(0);
}

if (process.env.SYTUI_PTY_DRAG_PUBLICATION_TEST === "1") {
  verifyCoordinatePublication();
  process.exit(0);
}

function terminalState() {
  return execFileSync("stty", ["-g"], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  }).trim();
}

const initialTerminalState = terminalState();

const itemIds = new Map([
  ["21", "alpha"],
  ["22", "beta"],
]);
const outline = new OutlineController({
  items: [
    { id: "alpha", label: "alpha" },
    { id: "beta", label: "beta" },
  ],
});
let currentViewport = { columns: 80, rows: 24 };
const sourceListeners = new Set();
let sourceState = { items: outline.snapshot.items, status: "Ready" };
const source = {
  getSnapshot: () => sourceState,
  subscribe: (listener) => {
    sourceListeners.add(listener);
    return () => void sourceListeners.delete(listener);
  },
  updateState(updater) {
    sourceState = updater(sourceState);
    for (const listener of sourceListeners) listener();
  },
};

function TaskList() {
  const state = useSyncExternalStore(source.subscribe, source.getSnapshot);
  const { viewport } = useRenderContext();
  currentViewport = viewport;
  const narrow = viewport.columns < 40;
  const status = narrow
    ? state.status === "Ready" ||
      state.status === "Drop rejected" ||
      state.status === "Drag cancelled"
      ? state.status
      : state.status.startsWith("Dropped ")
        ? "Drop accepted"
        : state.status.endsWith(" up")
          ? "Moved up"
          : state.status.endsWith(" down")
            ? "Moved down"
            : state.status
    : state.status;
  return createElement(
    Panel,
    { id: 20n, label: "task list", className: "col gap-1" },
    createElement(Text, { text: narrow ? "Tab, Up/Down" : "Tab to focus; use Up/Down or drag" }),
    createElement(Text, {
      text: `Order ${state.items.map((item) => item.id).join("/")}`,
      semantics: { role: "region", name: "item order" },
    }),
    createElement(Text, {
      text: `viewport ${viewport.columns}x${viewport.rows}`,
      semantics: { role: "region", name: "viewport" },
    }),
    createElement(Text, {
      text: status,
      semantics: { role: "status", name: "drag status", live: "off" },
    }),
    ...state.items.map((item) => {
      const nodeId = nodeIds.get(item.id);
      if (nodeId === undefined) return null;
      return createElement(
        Button,
        {
          key: item.id,
          id: nodeId,
          label: `move ${item.label}`,
          bindings: [
            createActionBinding({
              actionId: nodeId + 100n,
              commandId: "task.move",
              title: `move ${item.label}`,
              keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }],
              pointerRoutes: [{ gesture: "drag", button: "primary" }],
            }),
          ],
        },
        createElement(Text, { text: item.label }),
      );
    }),
  );
}

let app;
let drag = null;
let lastCoordinates;
let mouseReceiptCount = 0;

function record(context, phase, itemId, dispatchOk, targetId) {
  appendFileSync(
    tracePath,
    `${JSON.stringify({
      phase,
      itemId,
      inputRoute: context.inputRoute,
      key: context.key ?? null,
      targetId: targetId ?? null,
      dispatchOk,
      items: source.getSnapshot().items.map((item) => item.id),
      status: source.getSnapshot().status,
    })}\n`,
  );
}

function publish(result, status) {
  if (!result.ok) {
    source.updateState((state) => ({ ...state, status: "Drop rejected" }));
    return;
  }
  source.updateState((state) => ({
    ...state,
    items: result.value.snapshot.items,
    status,
  }));
}

function contains(rect, column, row) {
  return (
    column >= rect.column &&
    column < rect.column + rect.width &&
    row >= rect.row &&
    row < rect.row + rect.height
  );
}

function itemAt(column, row) {
  const regions = app?.interaction.artifacts?.hitRegions;
  if (regions === undefined) return undefined;
  let top;
  for (const region of regions) {
    if (
      !region.visible ||
      region.pointerEvents === "none" ||
      !contains(region.rect, column, row) ||
      (region.clipRect !== null &&
        region.clipRect !== undefined &&
        !contains(region.clipRect, column, row))
    ) {
      continue;
    }
    if (top === undefined || region.paintOrder >= top.paintOrder) top = region;
  }
  if (top === undefined || top.disabled === true) return undefined;
  return itemIds.get(String(top.targetId)) ?? itemIds.get(String(top.ownerId));
}

function moveByKeyboard(context, itemId) {
  const items = outline.snapshot.items;
  const index = items.findIndex((item) => item.id === itemId);
  const direction =
    context.key === "ArrowUp" || context.key === "up"
      ? -1
      : context.key === "ArrowDown" || context.key === "down"
        ? 1
        : 0;
  const target = direction === 0 ? undefined : items[index + direction];
  if (index < 0 || target === undefined) {
    record(context, "keyboard", itemId, false);
    return;
  }
  const result = outline.dispatch({
    kind: "command",
    commandId: "outline.reorder",
    sourceId: itemId,
    targetId: target.id,
    dropPosition: direction < 0 ? "before" : "after",
  });
  publish(result, `Moved ${itemId} ${direction < 0 ? "up" : "down"}`);
  record(context, "keyboard", itemId, result.ok, target.id);
}

function handleMove(context) {
  const pointer = context.pointer;
  const pointerId = pointer?.pointerId ?? 0;
  if (pointer?.phase === "cancel") {
    const activeDrag = drag;
    if (activeDrag === null || activeDrag.pointerId !== pointerId) return;
    drag = null;
    const result = outline.dispatch({
      kind: "pointer",
      gesture: "drag",
      phase: "cancel",
      pointerId,
    });
    publish(result, "Drag cancelled");
    record(context, pointer.phase, activeDrag.itemId, result.ok);
    return;
  }
  const itemId = itemIds.get(String(context.nodeId));
  if (itemId === undefined) return;
  if (context.inputRoute === "keyboard") {
    if (context.key !== undefined) moveByKeyboard(context, itemId);
    return;
  }
  if (pointer === undefined) return;
  if (pointer.phase === "press") {
    const result = outline.dispatch({
      kind: "pointer",
      gesture: "drag",
      phase: "press",
      pointerId,
      itemId,
    });
    if (result.ok) drag = { itemId, pointerId };
    publish(result, `Dragging ${itemId}`);
    record(context, pointer.phase, itemId, result.ok);
    return;
  }
  if (drag?.itemId !== itemId || drag.pointerId !== pointerId) return;
  if (pointer.phase !== "move" && pointer.phase !== "release") return;
  const targetId = itemAt(pointer.x, pointer.y);
  const result = outline.dispatch({
    kind: "pointer",
    gesture: "drag",
    phase: pointer.phase,
    pointerId,
    ...(targetId === undefined || targetId === itemId ? {} : { dropTargetId: targetId }),
    ...(pointer.phase === "release" ? { dropPosition: "before" } : {}),
  });
  if (pointer.phase === "move") {
    record(context, pointer.phase, itemId, result.ok, targetId);
    return;
  }
  drag = null;
  publish(
    result,
    targetId !== undefined && targetId !== itemId
      ? `Dropped ${itemId} before ${targetId}`
      : "Drop rejected",
  );
  record(context, pointer.phase, itemId, result.ok, targetId);
}

function pointFor(id, artifacts) {
  const nodeId = nodeIds.get(id);
  const region = artifacts.hitRegions
    .filter(
      (candidate) =>
        candidate.visible &&
        candidate.pointerEvents !== "none" &&
        candidate.disabled !== true &&
        (String(candidate.targetId) === String(nodeId) ||
          String(candidate.ownerId) === String(nodeId)),
    )
    .toSorted((left, right) => right.paintOrder - left.paintOrder)[0];
  if (region === undefined) return undefined;
  const left = Math.max(region.rect.column, region.clipRect?.column ?? region.rect.column);
  const top = Math.max(region.rect.row, region.clipRect?.row ?? region.rect.row);
  const right = Math.min(
    region.rect.column + region.rect.width,
    region.clipRect === null || region.clipRect === undefined
      ? region.rect.column + region.rect.width
      : region.clipRect.column + region.clipRect.width,
  );
  const bottom = Math.min(
    region.rect.row + region.rect.height,
    region.clipRect === null || region.clipRect === undefined
      ? region.rect.row + region.rect.height
      : region.clipRect.row + region.clipRect.height,
  );
  if (left >= right || top >= bottom) return undefined;
  return {
    column: left + Math.floor((right - left - 1) / 2) + 1,
    row: top + Math.floor((bottom - top - 1) / 2) + 1,
    region: {
      sceneRevision: artifacts.sceneRevision,
      targetId: String(region.targetId),
      ownerId: String(region.ownerId),
      rect: region.rect,
      clipRect: region.clipRect ?? null,
    },
  };
}

function publicationWitness(frameId, artifacts) {
  if (frameId === null || artifacts === null || artifacts === undefined) return null;
  assert.equal(artifacts.accessibility.revision, artifacts.sceneRevision);
  return {
    frameId,
    sceneRevision: artifacts.sceneRevision,
    accessibilityRevision: artifacts.accessibility.revision,
  };
}

function coordinatesForPublication(frameId, artifacts) {
  const publication = publicationWitness(frameId, artifacts);
  if (publication === null) return undefined;

  const lines = artifacts.accessibility.textualProjection
    .toSorted((left, right) => left.order - right.order)
    .map(({ text }) => text);
  const order = lines
    .find((line) => line.startsWith("Order "))
    ?.match(/^Order (alpha|beta)\/(alpha|beta)$/u);
  const viewport = lines
    .find((line) => line.startsWith("viewport "))
    ?.match(/^viewport ([1-9][0-9]*)x([1-9][0-9]*)$/u);
  const status = lines.find((line) =>
    /^(?:Ready|Drop rejected|Drop accepted|Drag cancelled|Moved(?: (?:alpha|beta))? (?:up|down)|Dragging (?:alpha|beta)|Dropped (?:alpha|beta) before (?:alpha|beta))$/u.test(
      line,
    ),
  );
  if (
    order === undefined ||
    order[1] === order[2] ||
    viewport === undefined ||
    status === undefined
  ) {
    return undefined;
  }

  const alpha = pointFor("alpha", artifacts);
  const beta = pointFor("beta", artifacts);
  if (alpha === undefined || beta === undefined) return undefined;
  return {
    publication,
    state: {
      sceneRevision: artifacts.accessibility.revision,
      viewport: { columns: Number(viewport[1]), rows: Number(viewport[2]) },
      items: [order[1], order[2]],
      status,
    },
    alpha,
    beta,
  };
}

function writeCoordinates() {
  const artifacts = app?.interaction.artifacts;
  if (artifacts === undefined || artifacts === null) return;
  const coordinates = coordinatesForPublication(app?.snapshot.frameId ?? null, artifacts);
  if (coordinates === undefined) return;
  const serialized = JSON.stringify(coordinates);
  if (serialized === lastCoordinates) return;
  writeFileSync(coordinatePath, serialized);
  lastCoordinates = serialized;
}

function verifyCoordinatePublication() {
  const liveStateAfterRestore = {
    items: ["alpha", "beta"],
    status: "Moved beta down",
  };
  const artifacts = (sceneRevision, items, status, alphaRow, betaRow) => ({
    sceneRevision,
    accessibility: {
      revision: sceneRevision,
      textualProjection: [
        { order: 0, text: `Order ${items.join("/")}` },
        { order: 1, text: "viewport 20x24" },
        { order: 2, text: status },
      ],
    },
    hitRegions: ["alpha", "beta"].map((id) => ({
      visible: true,
      targetId: `${id}-target`,
      ownerId: String(nodeIds.get(id)),
      paintOrder: 1,
      rect: {
        column: 1,
        row: id === "alpha" ? alphaRow : betaRow,
        width: id === "alpha" ? 5 : 4,
        height: 1,
      },
    })),
  });
  const previous = coordinatesForPublication(
    "frame-11",
    artifacts("11", ["beta", "alpha"], "Moved up", 13, 9),
  );
  assert.notEqual(previous, undefined);
  assert.deepEqual(previous.publication, {
    frameId: "frame-11",
    sceneRevision: "11",
    accessibilityRevision: "11",
  });
  assert.deepEqual(previous.state, {
    sceneRevision: "11",
    viewport: { columns: 20, rows: 24 },
    items: ["beta", "alpha"],
    status: "Moved up",
  });
  assert.deepEqual(previous.beta, {
    column: 3,
    row: 10,
    region: {
      sceneRevision: "11",
      targetId: "beta-target",
      ownerId: "22",
      rect: { column: 1, row: 9, width: 4, height: 1 },
      clipRect: null,
    },
  });
  assert.notDeepEqual(previous.state.items, liveStateAfterRestore.items);
  assert.notEqual(previous.state.status, liveStateAfterRestore.status);

  const restored = coordinatesForPublication(
    "frame-12",
    artifacts("12", ["alpha", "beta"], "Moved down", 9, 13),
  );
  assert.notEqual(restored, undefined);
  assert.deepEqual(restored.state.items, liveStateAfterRestore.items);
  assert.equal(restored.state.status, "Moved down");
  assert.equal(restored.beta.row, 14);
  assert.equal(restored.beta.region.sceneRevision, "12");
}

app = createHostedApp({
  element: createElement(TaskList),
  actions: { "task.move": handleMove },
  advanced: {
    environment: {
      inputIsTTY: process.stdin.isTTY,
      outputIsTTY: process.stdout.isTTY,
      platform: process.platform,
      rawModeAvailable: typeof process.stdin.setRawMode === "function",
      term: process.env.TERM,
      capabilities: { route: "direct", synchronizedOutput: true },
      noColor: true,
    },
    onRead(receipt) {
      const mouseEvents = receipt.events.filter((event) => event.type === "mouse").slice(-4);
      reportUnmatchedMouseReceipts(receipt.events, receipt.routedReceipts ?? []);
      if (mouseEvents.length > 0 && mouseReceiptCount < 32) {
        mouseReceiptCount += 1;
        appendFileSync(
          tracePath,
          `${JSON.stringify(
            {
              kind: "mouse-receipt",
              observedMonotonicNs: process.hrtime.bigint().toString(),
              events: mouseEvents,
              routedReceipts:
                receipt.routedReceipts?.filter(({ event }) => event.type === "mouse").slice(-4) ??
                null,
            },
            (_key, value) => (typeof value === "bigint" ? value.toString() : value),
          )}\n`,
        );
      }
      writeCoordinates();
      for (const event of receipt.events) {
        if (event.type === "key") {
          appendFileSync(tracePath, `${JSON.stringify({ kind: "key", key: event.key })}\n`);
        }
        const resizeDirection =
          event.type === "text" && event.text === "r"
            ? -1
            : event.type === "text" && event.text === "R"
              ? 1
              : 0;
        if (resizeDirection !== 0) {
          const resize = {
            type: "resize",
            columns: currentViewport.columns + resizeDirection,
            rows: currentViewport.rows,
            routeGeneration: event.routeGeneration,
          };
          appendFileSync(tracePath, `${JSON.stringify({ kind: "resize-request", ...resize })}\n`);
          setTimeout(() => {
            const operation = app?.interaction.dispatchAsync(resize);
            if (operation !== undefined) {
              void operation.then((result) => {
                appendFileSync(
                  tracePath,
                  `${JSON.stringify({
                    kind: "public-resize",
                    ok: result.ok,
                    route: result.ok ? result.value.route : null,
                    viewport: app?.interaction.snapshot.viewport,
                  })}\n`,
                );
                return result;
              });
            }
          }, 0);
        }
      }
      if (
        receipt.events.some(
          (event) =>
            (event.type === "text" && event.text === "q") ||
            (event.type === "key" && event.key === "q"),
        )
      ) {
        setTimeout(() => {
          const close = app?.close();
          if (close !== undefined) void close;
        }, 0);
      }
    },
  },
});

try {
  const result = await app.run();
  appendFileSync(
    tracePath,
    `${JSON.stringify({ kind: "run", outcome: result.outcome, error: result.error ?? null })}\n`,
  );
  if (result.outcome !== "closed") throw new Error(`PTY drag app ended with ${result.outcome}`);
} finally {
  await app.dispose();
  outline.dispose();
  appendFileSync(
    tracePath,
    `${JSON.stringify({
      kind: "restoration",
      equal: terminalState() === initialTerminalState,
    })}\n`,
  );
}
