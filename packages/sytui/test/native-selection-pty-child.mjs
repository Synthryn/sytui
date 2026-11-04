import { mock } from "node:test";
import { NativeFacadeBridge } from "../dist/native-facade.js";
import { TextSelectionController } from "../../sytui-controllers/dist/index.js";
import { createHostedApp } from "../dist/host-internal.js";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Text } from "../../sytui-ui/dist/index.js";

const SOURCE = "native PTY selection proof";
const COLUMNS = 80;
const ROWS = 8;
const RECEIPT_PREFIX = "\u001b]9;sytui-native-selection:";
const RECEIPT_SUFFIX = "\u0007";

let session;
// Observe the real default session without changing its host-owned output boundary.
const startNativeFacade = Reflect.get(NativeFacadeBridge.prototype, "start");
const observeSession = mock.method(NativeFacadeBridge.prototype, "start", async function () {
  const result = await startNativeFacade.call(this);
  session = this.session;
  return result;
});
const initialSelection = new TextSelectionController({ active: true });
const physicalMouseEvents = [];
let app;
let runOperation;
let selectedReceiptSent = false;
let releaseTransaction;
let resizedReceiptSent = false;
let teardownOperation;

function json(value) {
  return JSON.stringify(value, (_key, entry) =>
    typeof entry === "bigint" ? entry.toString(10) : entry,
  );
}

function emit(stage, receipt) {
  process.stdout.write(`${RECEIPT_PREFIX}${json({ stage, ...receipt })}${RECEIPT_SUFFIX}`);
}

function errorMessage(value) {
  if (value instanceof Error) return value.message;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "unknown native probe failure";
  } catch {
    return "unknown native probe failure";
  }
}

function compactPoint(point) {
  return point === null ? null : { column: point.column, row: point.row };
}

function compactSelection(selection) {
  return selection === null
    ? null
    : {
        anchor: compactPoint(selection.anchor),
        extent: compactPoint(selection.extent),
      };
}

function compactFrame(frame) {
  if (frame === null) return null;
  return {
    columns: frame.columns,
    rows: frame.rows,
    spans: frame.spans.map((span) => ({
      column: span.column,
      id: span.id ?? null,
      rendererSelected: span.rendererSelected === true,
      row: span.row,
      selectable: span.selectable !== false,
      selected: span.selected === true,
      text: span.text,
      width: span.width,
    })),
    unicodeProfile: frame.unicodeProfile,
  };
}

function sameFrame(nativeFrame, controllerFrame) {
  if (
    nativeFrame === null ||
    controllerFrame === null ||
    nativeFrame.unicodeProfile !== controllerFrame.unicodeProfile ||
    nativeFrame.columns !== controllerFrame.columns ||
    nativeFrame.rows !== controllerFrame.rows ||
    nativeFrame.spans.length !== controllerFrame.spans.length
  ) {
    return false;
  }
  for (const [index, nativeSpan] of nativeFrame.spans.entries()) {
    const controllerSpan = controllerFrame.spans[index];
    if (
      controllerSpan === undefined ||
      (nativeSpan.id ?? null) !== (controllerSpan.id ?? null) ||
      nativeSpan.row !== controllerSpan.row ||
      nativeSpan.column !== controllerSpan.column ||
      nativeSpan.width !== controllerSpan.width ||
      nativeSpan.text !== controllerSpan.text ||
      (nativeSpan.selectable !== false) !== (controllerSpan.selectable !== false) ||
      (nativeSpan.selected === true) !== (controllerSpan.selected === true) ||
      (nativeSpan.rendererSelected === true) !== (controllerSpan.rendererSelected === true)
    ) {
      return false;
    }
  }
  const nativeCells = nativeFrame.cells;
  const controllerCells = controllerFrame.cells;
  if (nativeCells === undefined || controllerCells === undefined) return true;
  if (nativeCells.length !== controllerCells.length) return false;
  return nativeCells.every((nativeCell, index) => {
    const controllerCell = controllerCells[index];
    return (
      controllerCell !== undefined &&
      nativeCell.kind === controllerCell.kind &&
      (nativeCell.spanId ?? null) === (controllerCell.spanId ?? null) &&
      (nativeCell.headOffset ?? null) === (controllerCell.headOffset ?? null) &&
      (nativeCell.selectable === true) === (controllerCell.selectable === true) &&
      (nativeCell.selected === true) === (controllerCell.selected === true) &&
      (nativeCell.rendererSelected === true) === (controllerCell.rendererSelected === true)
    );
  });
}

function frameBinding() {
  const applied = session?.lastAppliedCommit?.() ?? null;
  const nativeFrame = applied?.nativeFrame ?? null;
  const controller = initialSelection.snapshot;
  return {
    appliedTransaction: applied?.transaction ?? null,
    controllerSnapshot: {
      active: controller.active,
      dragging: controller.dragging,
      focused: controller.focused,
      frame: compactFrame(controller.frame),
      // The controller intentionally normalizes away native metadata. Keep the
      // published hash beside that snapshot and only admit it when the frame
      // content is identical.
      frameHash: nativeFrame?.frameHash ?? null,
      revision: controller.revision.toString(10),
      selectedText: controller.selectedText,
      selection: compactSelection(controller.selection),
    },
    frameBound: sameFrame(nativeFrame, controller.frame),
    frameHash: nativeFrame?.frameHash ?? null,
    nativeFrame: nativeFrame === null ? null : compactFrame(nativeFrame),
  };
}

function sourceRange(frame) {
  if (frame === null) throw new Error("native frame was not published");
  const byRow = new Map();
  for (const span of frame.spans) {
    if (span.text.length === 0) continue;
    const row = byRow.get(span.row) ?? [];
    row.push(span);
    byRow.set(span.row, row);
  }
  for (const spans of byRow.values()) {
    spans.sort((left, right) => left.column - right.column);
    if (spans.map((span) => span.text).join("") !== SOURCE) continue;
    const first = spans[0];
    const last = spans.at(-1);
    if (first === undefined || last === undefined) continue;
    return {
      end: { column: last.column + last.width - 1, row: last.row },
      start: { column: first.column, row: first.row },
    };
  }
  throw new Error(`native frame did not publish ${JSON.stringify(SOURCE)}`);
}

function compactMouseEvent(event) {
  return {
    action: event.action,
    button: event.button,
    column: event.column,
    modifiers: [...event.modifiers],
    row: event.row,
    type: event.type,
  };
}

function observeRead(receipt) {
  const events = receipt.events ?? [];
  const hadRelease = physicalMouseEvents.some((event) => event.action === "release");
  for (const event of events) {
    if (event?.type === "mouse") physicalMouseEvents.push(compactMouseEvent(event));
  }
  const hasRelease = physicalMouseEvents.some((event) => event.action === "release");
  if (!hadRelease && hasRelease) {
    releaseTransaction = session.lastAppliedCommit?.()?.transaction ?? null;
  }
  const resize = events.find((event) => event.type === "resize");
  if (!resizedReceiptSent && resize !== undefined) {
    resizedReceiptSent = true;
    emit("resized", { columns: resize.columns, rows: resize.rows });
  }
  emitSelectedIfReady(initialSelection.snapshot);
}

function selectedReceipt() {
  const binding = frameBinding();
  return {
    ...binding,
    copiedText: initialSelection.copy(),
    physicalMouseEvents: [...physicalMouseEvents],
    source: SOURCE,
  };
}

async function closeAfterSelection() {
  await new Promise((resolve) => setTimeout(resolve, 25));
  try {
    const close = await teardown();
    emit("done", {
      closeOutcome: close?.outcome ?? "closed",
      copiedText: initialSelection.copy(),
      physicalMouseEvents: [...physicalMouseEvents],
      sessionDisposed: session.isDisposed(),
    });
    setTimeout(() => process.exit(0), 10);
  } catch (cause) {
    emit("error", { message: errorMessage(cause) });
    setTimeout(() => process.exit(1), 10);
  }
}

function teardown() {
  if (teardownOperation !== undefined) return teardownOperation;
  teardownOperation = (async () => {
    let close;
    try {
      if (app !== undefined) close = await app.close();
    } finally {
      try {
        if (runOperation !== undefined) await runOperation;
      } finally {
        if (!session.isDisposed()) session.dispose();
      }
    }
    return close;
  })();
  return teardownOperation;
}

function emitSelectedIfReady(snapshot) {
  if (selectedReceiptSent) return;
  const binding = frameBinding();
  if (
    releaseTransaction === undefined ||
    Object.is(binding.appliedTransaction, releaseTransaction) ||
    snapshot.dragging ||
    !snapshot.hasSelection
  ) {
    return;
  }
  selectedReceiptSent = true;
  emit("selected", selectedReceipt());
  void closeAfterSelection().catch((cause) => {
    emit("error", { message: errorMessage(cause) });
    setTimeout(() => process.exit(1), 10);
  });
}

initialSelection.subscribe(emitSelectedIfReady);

let startupFailure;
try {
  const startedEmpty =
    initialSelection.snapshot.frame === null &&
    initialSelection.snapshot.selection === null &&
    initialSelection.snapshot.selectedText === "";
  app = createHostedApp({
    advanced: {
      environment: {
        capabilities: { cursor: true, mouse: true, route: "direct" },
        dimensions: { columns: COLUMNS, rows: ROWS },
        inputIsTTY: true,
        outputIsTTY: true,
        platform: process.platform,
        rawModeAvailable: true,
        term: process.env.TERM ?? "xterm-256color",
      },
      mouseCapture: "capture",
      onRead: observeRead,
    },
    element: nativeScreen(
      createNativeStateSource({ initialState: null, render: () => Text({ text: SOURCE }) }),
    ),
    textSelection: initialSelection,
    render: { defaultViewport: { columns: COLUMNS, rows: ROWS } },
  });
  try {
    await app.start();
  } finally {
    observeSession.mock.restore();
  }
  if (session === undefined || session === null) throw new Error("default native session missing");
  const identity = session.artifactIdentity ?? null;
  runOperation = app.run();
  void runOperation.catch((cause) => {
    emit("error", { message: errorMessage(cause) });
    process.exitCode = 1;
  });
  const binding = frameBinding();
  const source = sourceRange(session.lastAppliedCommit?.()?.nativeFrame ?? null);
  emit("ready", {
    artifactIdentity: identity,
    capabilities: app.capabilities.snapshot,
    controllerStartedEmpty: startedEmpty,
    frameBinding: binding,
    styleMouse: app.styleEnvironment.mouse ?? null,
    source,
  });
} catch (cause) {
  startupFailure = cause;
}

if (startupFailure !== undefined) {
  try {
    await teardown();
  } catch (teardownCause) {
    startupFailure = new AggregateError(
      [startupFailure, teardownCause],
      "native probe teardown failed",
    );
  }
  emit("error", {
    message: errorMessage(startupFailure),
  });
  process.exitCode = 1;
}
