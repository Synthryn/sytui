import type { InputEvent, InputFeedOptions, InputFeedResult, InputSignal } from "./index.ts";
import type { WriterSnapshot } from "./writer.ts";
import {
  createSessionOutputReceipt,
  type SessionOutput,
  type SessionOutputReceipt,
  type SessionRuntime,
} from "./session-receipt.ts";
import {
  assertInteractive,
  assertOutputState,
  assertRoute,
  hasEvent,
  validateOutput,
  validateRouteGeneration,
  TerminalSessionError,
} from "./session-validation.ts";
import * as sessionScreen from "./session-screen.ts";

export function advanceInput(runtime: SessionRuntime, atMs: number): readonly InputEvent[] {
  assertInteractive(runtime);
  return runtime.parser.advance?.(atMs) ?? [];
}

export function feedInput(
  runtime: SessionRuntime,
  input: Uint8Array | string,
  options: InputFeedOptions = {},
): InputFeedResult {
  assertInteractive(runtime);
  if (options.routeGeneration !== undefined) assertRoute(runtime, options.routeGeneration);
  return runtime.parser.feed(input, { ...options, routeGeneration: runtime.routeGeneration.value });
}

export function eof(runtime: SessionRuntime, atMs?: number): readonly InputEvent[] {
  assertInteractive(runtime);
  return runtime.parser.eof(atMs);
}

export function compositionEnd(
  runtime: SessionRuntime,
  text: string,
  cursor?: number,
  atMs?: number,
): readonly InputEvent[] {
  assertInteractive(runtime);
  const parser = runtime.parser;
  if (parser.compositionEnd === undefined) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "a parser with native IME composition support",
      "configured parser does not expose compositionEnd",
      "configure a parser that supports composition",
    );
  }
  return parser.compositionEnd(text, cursor, atMs);
}

export function compositionStart(
  runtime: SessionRuntime,
  preedit = "",
  cursor?: number,
  atMs?: number,
): readonly InputEvent[] {
  assertInteractive(runtime);
  const parser = runtime.parser;
  if (parser.compositionStart === undefined) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "a parser with native IME composition support",
      "configured parser does not expose compositionStart",
      "configure a parser that supports composition",
    );
  }
  return parser.compositionStart(preedit, cursor, atMs);
}

export function compositionUpdate(
  runtime: SessionRuntime,
  preedit: string,
  cursor?: number,
  atMs?: number,
): readonly InputEvent[] {
  assertInteractive(runtime);
  const parser = runtime.parser;
  if (parser.compositionUpdate === undefined) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "a parser with native IME composition support",
      "configured parser does not expose compositionUpdate",
      "configure a parser that supports composition",
    );
  }
  return parser.compositionUpdate(preedit, cursor, atMs);
}

export function compositionCancel(runtime: SessionRuntime, atMs?: number): readonly InputEvent[] {
  assertInteractive(runtime);
  const parser = runtime.parser;
  if (parser.compositionCancel === undefined) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_INVALID_STATE",
      "a parser with native IME composition support",
      "configured parser does not expose compositionCancel",
      "configure a parser that supports composition",
    );
  }
  return parser.compositionCancel(atMs);
}

export function resize(
  runtime: SessionRuntime,
  columns: number,
  rows: number,
  atMs?: number,
): readonly InputEvent[] {
  assertInteractive(runtime);
  const events = runtime.parser.resize(columns, rows, atMs);
  if (hasEvent(events, "resize")) runtime.invalidateBaseline();
  return sessionScreen.resizeSessionScreen(runtime.screen, events, { columns, rows });
}

export function setFooterHeight(runtime: SessionRuntime, rows: number): void {
  assertInteractive(runtime);
  sessionScreen.setSessionFooterHeight(runtime.screen, rows);
  runtime.invalidateBaseline();
}

export function signal(
  runtime: SessionRuntime,
  signalValue: InputSignal,
  atMs?: number,
): readonly InputEvent[] {
  assertInteractive(runtime);
  const events = runtime.parser.signal(signalValue, atMs);
  if (signalValue === "window-change" && hasEvent(events, "signal")) {
    runtime.invalidateBaseline();
  }
  return events;
}

export function beginRoute(
  runtime: SessionRuntime,
  routeGeneration: string,
  options: Readonly<{ readonly atMs?: number }> = {},
): readonly InputEvent[] {
  assertInteractive(runtime);
  const nextGeneration = validateRouteGeneration(routeGeneration);
  const events = runtime.parser.beginRoute(nextGeneration, options);
  if (events.some((event) => event.type === "error")) return events;
  runtime.routeGeneration.value = nextGeneration;
  runtime.invalidateBaseline();
  return events;
}

export async function send(
  runtime: SessionRuntime,
  output: SessionOutput,
): Promise<SessionOutputReceipt> {
  assertOutputState(runtime);
  validateOutput(output);
  const lifecycleGeneration = runtime.lifecycleGeneration;
  if (output.routeGeneration !== undefined) assertRoute(runtime, output.routeGeneration);
  if (runtime.recoveryState === "full-frame-required" && !output.completeFrame) {
    throw new TerminalSessionError(
      "SYTUI_SESSION_RECOVERY_REQUIRED",
      "a complete frame after invalidation or uncertain output",
      "incremental output while a full frame is required",
      "rebuild and submit a complete frame",
    );
  }
  if (runtime.state === "desynchronized") {
    if (!output.completeFrame) {
      throw new TerminalSessionError(
        "SYTUI_SESSION_RECOVERY_REQUIRED",
        "a complete recovery frame",
        "ordinary output while desynchronized",
        "submit a complete frame before resuming ordinary output",
      );
    }
    runtime.writer.recover();
    runtime.state = "recovering";
  }
  const writer = await runtime.writer.submit({
    transactionId: output.transactionId,
    bytes: output.bytes,
    ...(output.recoveryBytes === undefined ? {} : { recoveryBytes: output.recoveryBytes }),
  });
  if (lifecycleGeneration !== runtime.lifecycleGeneration) {
    if (
      writer.outcome !== "completed" &&
      runtime.state !== "closing" &&
      runtime.state !== "closed"
    ) {
      runtime.baselineFrameId = null;
      runtime.recoveryState = "full-frame-required";
      runtime.state = "failed";
    }
  } else {
    if (writer.outcome === "completed") {
      runtime.baselineFrameId = output.targetFrameId;
      runtime.recoveryState = "none";
      runtime.state = "active";
    } else if (writer.outcome === "desynchronized") {
      runtime.baselineFrameId = null;
      runtime.recoveryState = "full-frame-required";
      runtime.state = "desynchronized";
    } else {
      runtime.baselineFrameId = null;
      runtime.recoveryState = "full-frame-required";
      runtime.state = "failed";
    }
  }
  return createSessionOutputReceipt(runtime, output, writer);
}

export async function flushWriter(runtime: SessionRuntime): Promise<WriterSnapshot> {
  assertOutputState(runtime);
  return runtime.writer.flush().then((snapshot) => Object.freeze(snapshot));
}
