import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { NativeInteractionRouteBridge } from "@sytui/host-node";
import { createApp, createAppSource } from "sytui";
import { Button, createActionBinding, OutlineController, Panel, Text } from "sytui/ui";

const coordinatePath = process.env.SYTUI_PTY_DRAG_COORDINATES;
const tracePath = process.env.SYTUI_PTY_DRAG_TRACE;
if (coordinatePath === undefined || tracePath === undefined) {
  throw new Error("PTY drag observation paths are required");
}

const nativeRouteHistory = [];
const nativeRouteHistoryLimit = 8;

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

function nativeTargetSummary(target) {
  if (target === null || target === undefined) return null;
  return { session: target.session, node: target.node, generation: target.generation };
}

function nativeAdmissionSummary(admission) {
  if (admission === null || admission === undefined) return null;
  return {
    sequence: admission.sequence,
    admissionId: admission.admissionId ?? null,
    transaction: admission.transaction,
    sceneRevision: admission.sceneRevision,
    rootEpoch: admission.rootEpoch,
  };
}

function nativeResultSummary(result) {
  if (result === undefined) return { ok: false, error: { code: "missing-result" } };
  if (!result.ok) {
    return {
      ok: false,
      error: {
        code: result.error.code,
        operation: result.error.operation,
      },
    };
  }
  return {
    ok: true,
    route: result.value.route,
    targetId: result.value.targetId?.toString(10) ?? null,
    handled: result.value.handled,
  };
}

function safeErrorSummary(error) {
  const name =
    error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/u.test(error.name)
      ? error.name
      : "unknown";
  const code =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Za-z0-9_-]{1,96}$/u.test(error.code)
      ? error.code
      : null;
  return { name, code };
}

function nativeRouteBatchSummary(records, admissions, results, error) {
  const routed = [];
  for (const [index, nativeRecord] of records.entries()) {
    if (nativeRecord.event.type !== "mouse") continue;
    routed.push({
      sequence: nativeRecord.sequence,
      routeGeneration: nativeRecord.routeGeneration,
      event: mouseEventSummary(nativeRecord.event),
      target: nativeTargetSummary(nativeRecord.target),
      admission: nativeAdmissionSummary(admissions[index]),
      result:
        results === undefined && error !== undefined ? null : nativeResultSummary(results?.[index]),
    });
  }
  return {
    observedMonotonicNs: process.hrtime.bigint().toString(),
    records: routed.slice(-4),
    ...(error === undefined ? {} : { error: safeErrorSummary(error) }),
  };
}

function appendRouteDiagnostic(event) {
  appendFileSync(tracePath, `${JSON.stringify(event)}\n`);
}

function sameMouseEvent(left, right) {
  const leftGeneration = left.routeGeneration ?? null;
  const rightGeneration = right.routeGeneration ?? null;
  return (
    left.action === right.action &&
    left.button === right.button &&
    left.column === right.column &&
    left.row === right.row &&
    (left.pointerId ?? null) === (right.pointerId ?? null) &&
    (leftGeneration === null || rightGeneration === null || leftGeneration === rightGeneration)
  );
}

function reportUnmatchedMouseReceipts(events, receipts) {
  const mouseEvents = events.filter((event) => event.type === "mouse");
  const mouseReceipts = receipts.filter((receipt) => receipt.event.type === "mouse");
  const unmatched = mouseEvents.filter(
    (event) => !mouseReceipts.some((receipt) => sameMouseEvent(event, receipt.event)),
  );
  if (unmatched.length === 0) return;

  const candidates = nativeRouteHistory
    .flatMap((batch) => batch.records)
    .filter((routedRecord) => unmatched.some((event) => sameMouseEvent(routedRecord.event, event)))
    .slice(-4);
  appendRouteDiagnostic({
    kind: "native-route-unmatched",
    observedMonotonicNs: process.hrtime.bigint().toString(),
    events: unmatched.slice(-4).map(mouseEventSummary),
    routedReceiptCount: mouseReceipts.length,
    matchedRequestCount: candidates.length,
    routeRecords:
      candidates.length > 0
        ? candidates
        : nativeRouteHistory.flatMap((batch) => batch.records).slice(-4),
  });
}

async function traceNativeInputRecords(records, admissions, dispatch) {
  try {
    const results = await dispatch();
    const summary = nativeRouteBatchSummary(records, admissions, results);
    if (summary.records.length > 0) {
      nativeRouteHistory.push(summary);
      nativeRouteHistory.splice(0, nativeRouteHistory.length - nativeRouteHistoryLimit);
      if (summary.records.some((routedRecord) => !routedRecord.result.ok)) {
        appendRouteDiagnostic({ kind: "native-route-result", batch: summary });
      }
    }
    return results;
  } catch (error) {
    const summary = nativeRouteBatchSummary(records, admissions, undefined, error);
    if (summary.records.length > 0) {
      nativeRouteHistory.push(summary);
      nativeRouteHistory.splice(0, nativeRouteHistory.length - nativeRouteHistoryLimit);
      appendRouteDiagnostic({ kind: "native-route-error", batch: summary });
    }
    throw error;
  }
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
  const rejection = {
    ok: false,
    error: { code: "interaction-target-invalid", operation: "interaction.native.route" },
  };
  const results = await traceNativeInputRecords([nativeRecord], [admission], async () => [
    rejection,
  ]);
  assert.equal(results[0], rejection);
  reportUnmatchedMouseReceipts([event], []);

  const injectedError = new Error("private route error must not be logged");
  let caught;
  try {
    await traceNativeInputRecords([nativeRecord], [admission], async () => {
      throw injectedError;
    });
  } catch (error) {
    caught = error;
  }
  assert.equal(caught, injectedError);

  const diagnostics = readFileSync(tracePath, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const rejected = diagnostics.find((entry) => entry.kind === "native-route-result");
  assert.deepEqual(rejected.batch.records[0], {
    sequence: "41",
    routeGeneration: "9",
    event: {
      action: "press",
      button: "primary",
      column: 3,
      row: 13,
      pointerId: 7,
      routeGeneration: "9",
    },
    target: { session: "2", node: "21", generation: "4" },
    admission: {
      sequence: "41",
      admissionId: "5",
      transaction: "6",
      sceneRevision: "7",
      rootEpoch: "8",
    },
    result: {
      ok: false,
      error: { code: "interaction-target-invalid", operation: "interaction.native.route" },
    },
  });
  const unmatched = diagnostics.find((entry) => entry.kind === "native-route-unmatched");
  assert.equal(unmatched.matchedRequestCount, 1);
  assert.equal(unmatched.events[0].column, 3);
  assert.deepEqual(unmatched.routeRecords[0], rejected.batch.records[0]);
  const routeError = diagnostics.find((entry) => entry.kind === "native-route-error");
  assert.deepEqual(routeError.batch.error, { name: "Error", code: null });
  assert.equal(routeError.batch.records[0].result, null);
  assert.doesNotMatch(readFileSync(tracePath, "utf8"), /private route error must not be logged/u);
}

if (process.env.SYTUI_PTY_DRAG_ROUTE_TRACE_TEST === "1") {
  await verifyNativeRouteTrace();
  process.exit(0);
}

function terminalState() {
  return execFileSync("stty", ["-g"], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  }).trim();
}

const initialTerminalState = terminalState();

const nodeIds = new Map([
  ["alpha", 21n],
  ["beta", 22n],
]);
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
const source = createAppSource({
  initialState: { items: outline.snapshot.items, status: "Ready" },
  render(state, context) {
    const viewport = context?.viewport ?? { columns: 80, rows: 24 };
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
    return Panel({
      id: 20n,
      label: "task list",
      className: "col gap-1",
      children: [
        Text({ text: narrow ? "Tab, Up/Down" : "Tab to focus; use Up/Down or drag" }),
        Text({ text: `Order ${state.items.map((item) => item.id).join("/")}` }),
        Text({ text: `viewport ${viewport.columns}x${viewport.rows}` }),
        Text({ text: status }),
        ...state.items.map((item) => {
          const nodeId = nodeIds.get(item.id);
          if (nodeId === undefined) return null;
          return Button({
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
            children: Text({ text: item.label }),
          });
        }),
      ],
    });
  },
});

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
  };
}

function writeCoordinates() {
  const artifacts = app?.interaction.artifacts;
  if (artifacts === undefined) return;
  const coordinates = {
    viewport: currentViewport,
    items: source.getSnapshot().items.map((item) => item.id),
    status: source.getSnapshot().status,
    alpha: pointFor("alpha", artifacts),
    beta: pointFor("beta", artifacts),
  };
  if (coordinates.alpha === undefined || coordinates.beta === undefined) return;
  const serialized = JSON.stringify(coordinates);
  if (serialized === lastCoordinates) return;
  writeFileSync(coordinatePath, serialized);
  lastCoordinates = serialized;
}

app = createApp({
  source,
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
