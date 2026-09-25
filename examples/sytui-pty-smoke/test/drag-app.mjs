import { appendFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createApp, createAppSource } from "sytui";
import { Button, createActionBinding, OutlineController, Panel, Text } from "sytui/ui";

const coordinatePath = process.env.SYTUI_PTY_DRAG_COORDINATES;
const tracePath = process.env.SYTUI_PTY_DRAG_TRACE;
if (coordinatePath === undefined || tracePath === undefined) {
  throw new Error("PTY drag observation paths are required");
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
