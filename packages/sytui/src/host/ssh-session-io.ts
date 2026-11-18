import { omitUndefined } from "../runtime/optional.ts";
import type { CapabilityObservation, CapabilityObservationReceipt } from "./capability.ts";
import type { InputEvent } from "./input-types.ts";
import { rejectInteractionOnAbort } from "./interaction-handlers.ts";
import { parseTerminalDimensions, type TerminalDimensions } from "./platform-adapter.ts";
import type { SessionOutputReceipt } from "./session.ts";
import type { SshRemoteSessionContext } from "./ssh-session-construction.ts";
import type { SshRemoteSessionFeedOptions, SshRemoteSessionOutput } from "./ssh-session-types.ts";
import { reportsStreamBackpressure, resizeReceipt } from "./ssh-session-support.ts";
import type { SshResizeContext, SshResizeReceipt, SshStreamWriteResult } from "./ssh-transport.ts";
import {
  createSshRemoteSessionError,
  inputBytes,
  MAX_SSH_INPUT_BYTES,
  normalizeStreamWrite,
} from "./ssh-session-validation.ts";
import type { WriterSnapshot, WriterWriteResult } from "./writer.ts";
import { isPromiseLike } from "../runtime/guards.ts";

export function feedSshInput(
  context: SshRemoteSessionContext,
  input: Uint8Array | string,
  options: SshRemoteSessionFeedOptions = {},
) {
  const bytes = inputBytes(input);
  const requestedGeneration = options.routeGeneration ?? context.route.routeGeneration;
  if (requestedGeneration !== context.route.routeGeneration) {
    context.quarantinedBytes += bytes.byteLength;
    return Object.freeze({
      acceptedBytes: 0,
      events: Object.freeze([]),
      outcome: "quarantined" as const,
      reason: "stale-generation" as const,
      routeGeneration: context.route.routeGeneration,
    });
  }
  if (context.lifecycleState === "closed" || context.lifecycleState === "closing") {
    context.quarantinedBytes += bytes.byteLength;
    return Object.freeze({
      acceptedBytes: 0,
      events: Object.freeze([]),
      outcome: "quarantined" as const,
      reason: "closed" as const,
      routeGeneration: context.route.routeGeneration,
    });
  }
  if (context.lifecycleState !== "active") {
    context.quarantinedBytes += bytes.byteLength;
    return Object.freeze({
      acceptedBytes: 0,
      events: Object.freeze([]),
      outcome: "quarantined" as const,
      reason: "inactive" as const,
      routeGeneration: context.route.routeGeneration,
    });
  }
  const events: InputEvent[] = [];
  let acceptedBytes = 0;
  const lifecycleToken = context.bindingToken;
  while (acceptedBytes < bytes.byteLength) {
    if (lifecycleToken !== context.bindingToken || context.lifecycleState !== "active") {
      context.quarantinedBytes += bytes.byteLength - acceptedBytes;
      break;
    }
    const chunk = bytes.subarray(
      acceptedBytes,
      acceptedBytes + Math.min(context.session.inputChunkBytes, MAX_SSH_INPUT_BYTES),
    );
    const result = context.session.feedInput(
      chunk,
      omitUndefined({
        atMs: options.atMs,
        routeGeneration: context.route.routeGeneration,
      }),
    );
    acceptedBytes += result.acceptedBytes;
    context.inputBytes += result.acceptedBytes;
    events.push(...result.events);
    try {
      emitSshEvents(context, result.events, lifecycleToken);
    } catch (cause: unknown) {
      context.quarantinedBytes += bytes.byteLength - acceptedBytes;
      throw cause;
    }
    if (lifecycleToken !== context.bindingToken || context.lifecycleState !== "active") {
      context.quarantinedBytes += bytes.byteLength - acceptedBytes;
      break;
    }
    if (result.acceptedBytes === 0) break;
  }
  return Object.freeze({
    acceptedBytes,
    events: Object.freeze(events),
    outcome: "accepted" as const,
    reason: null,
    routeGeneration: context.route.routeGeneration,
  });
}

export async function sendSshOutput(
  context: SshRemoteSessionContext,
  output: SshRemoteSessionOutput,
): Promise<SessionOutputReceipt> {
  if (
    output.routeGeneration !== undefined &&
    output.routeGeneration !== context.route.routeGeneration
  ) {
    throw createSshRemoteSessionError("SYTUI_SSH_ROUTE_STALE", output.routeGeneration);
  }
  const receipt = await context.session.send({
    ...output,
    routeGeneration: context.route.routeGeneration,
  });
  if (receipt.outcome === "failed") {
    const cause = receipt.writer.error ?? new Error("remote output write failed");
    const error = context.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
    await context.close("error", cause);
    throw error;
  }
  return receipt;
}

export function flushSshWriter(context: SshRemoteSessionContext): Promise<WriterSnapshot> {
  return context.session.flushWriter();
}

export function resizeSshSession(
  context: SshRemoteSessionContext,
  columns: number,
  rows: number,
  options: Readonly<{ readonly atMs?: number; readonly routeGeneration?: string }> = {},
): Promise<SshResizeReceipt> {
  const dimensions = parseResizeDimensions(columns, rows);
  if (dimensions === null) {
    return Promise.reject(
      createSshRemoteSessionError(
        "SYTUI_SSH_INVALID_STATE",
        `${columns}x${rows} is not a positive viewport`,
      ),
    );
  }
  const token = context.bindingToken;
  const requestedGeneration = options.routeGeneration ?? context.route.routeGeneration;
  if (requestedGeneration !== context.route.routeGeneration) {
    return Promise.resolve(
      resizeReceipt(
        dimensions,
        [],
        "quarantined",
        "stale-generation",
        context.route.routeGeneration,
      ),
    );
  }
  const previous = context.resizeTail;
  const operation = previous.then(
    () => resizeSshSessionExclusive(context, dimensions, requestedGeneration, token, options.atMs),
    () => resizeSshSessionExclusive(context, dimensions, requestedGeneration, token, options.atMs),
  );
  context.resizeTail = operation.then(
    () => undefined,
    () => undefined,
  );
  return operation;
}

export function observeSshCapability(
  context: SshRemoteSessionContext,
  observation: CapabilityObservation,
): CapabilityObservationReceipt {
  return context.capabilityView.observe(observation);
}

export function writeSshStream(
  context: SshRemoteSessionContext,
  bytes: Uint8Array,
  offset: number,
): WriterWriteResult | Promise<WriterWriteResult> {
  if (context.lifecycleState === "closed" || context.lifecycleState === "closing") {
    throw createSshRemoteSessionError("SYTUI_SSH_CLOSED", context.lifecycleState);
  }
  if (context.streamBackpressured) {
    return waitForSshStreamDrain(context).then(() => writeSshStream(context, bytes, offset));
  }
  return writeSshStreamNow(context, bytes, offset);
}

export function releaseSshStreamDrain(context: SshRemoteSessionContext, cause?: unknown): void {
  context.streamBackpressured = false;
  const waiters = [...context.streamDrainWaiters];
  context.streamDrainWaiters.clear();
  for (const waiter of waiters) {
    if (cause === undefined) waiter.resolve();
    else waiter.reject(cause);
  }
}

export function emitSshEvents(
  context: SshRemoteSessionContext,
  events: readonly InputEvent[],
  lifecycleToken = context.bindingToken,
): void {
  if (events.length === 0) return;
  for (const event of events) {
    if (lifecycleToken !== context.bindingToken || context.lifecycleState !== "active") return;
    try {
      context.onEvent?.(event);
      if (lifecycleToken !== context.bindingToken || context.lifecycleState !== "active") return;
      for (const listener of context.subscribers) {
        if (lifecycleToken !== context.bindingToken || context.lifecycleState !== "active") return;
        listener(event);
      }
    } catch (cause: unknown) {
      const error = context.recordFailure("SYTUI_SSH_CALLBACK_FAILURE", cause);
      void context.close("error", cause);
      throw error;
    }
  }
}

function parseResizeDimensions(columns: number, rows: number): TerminalDimensions | null {
  return parseTerminalDimensions({ columns, rows });
}

function resizeSshSessionExclusive(
  context: SshRemoteSessionContext,
  dimensions: TerminalDimensions,
  requestedGeneration: string,
  token: number,
  atMs: number | undefined,
): Promise<SshResizeReceipt> {
  if (requestedGeneration !== context.route.routeGeneration || token !== context.bindingToken) {
    return Promise.resolve(
      resizeReceipt(
        dimensions,
        [],
        "quarantined",
        "stale-generation",
        context.route.routeGeneration,
      ),
    );
  }
  if (context.lifecycleState === "closed" || context.lifecycleState === "closing") {
    return Promise.resolve(
      resizeReceipt(dimensions, [], "quarantined", "closed", context.route.routeGeneration),
    );
  }
  if (context.lifecycleState !== "active") {
    return Promise.resolve(
      resizeReceipt(dimensions, [], "quarantined", "inactive", context.route.routeGeneration),
    );
  }
  const events = context.session.resize(dimensions.columns, dimensions.rows, atMs);
  context.dimensions = dimensions;
  emitSshEvents(context, events);
  if (token !== context.bindingToken || context.lifecycleState !== "active") {
    return Promise.resolve(
      resizeReceipt(
        dimensions,
        events,
        "quarantined",
        "stale-generation",
        context.route.routeGeneration,
      ),
    );
  }
  const resize = context.resize;
  if (resize === undefined) {
    return Promise.resolve(
      resizeReceipt(
        dimensions,
        events,
        "local-only",
        "resize-unavailable",
        context.route.routeGeneration,
      ),
    );
  }
  const resizeAbortController = new AbortController();
  context.resizeAbortControllers.add(resizeAbortController);
  const resizeContext: SshResizeContext = Object.freeze({
    routeId: context.route.routeId,
    routeGeneration: context.route.routeGeneration,
    signal: resizeAbortController.signal,
  });
  const operation = Promise.resolve().then(() =>
    resize.resize(dimensions.columns, dimensions.rows, resizeContext),
  );
  return rejectInteractionOnAbort(operation, resizeContext.signal, () =>
    createSshRemoteSessionError("SYTUI_SSH_CLOSED", "resize cancelled during shutdown"),
  )
    .then(
      () => {
        if (token !== context.bindingToken || context.lifecycleState !== "active") {
          return resizeReceipt(
            dimensions,
            events,
            "quarantined",
            "stale-generation",
            context.route.routeGeneration,
          );
        }
        return resizeReceipt(dimensions, events, "forwarded", null, context.route.routeGeneration);
      },
      (cause: unknown) => {
        if (
          token !== context.bindingToken ||
          context.lifecycleState !== "active" ||
          resizeContext.signal.aborted
        ) {
          return resizeReceipt(
            dimensions,
            events,
            "quarantined",
            "stale-generation",
            context.route.routeGeneration,
          );
        }
        const error = context.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
        void context.close("error", cause);
        throw error;
      },
    )
    .finally(() => {
      context.resizeAbortControllers.delete(resizeAbortController);
    });
}

function writeSshStreamNow(
  context: SshRemoteSessionContext,
  bytes: Uint8Array,
  offset: number,
): WriterWriteResult | Promise<WriterWriteResult> {
  const remaining = bytes.byteLength - offset;
  if (offset < 0 || offset > bytes.byteLength) {
    throw createSshRemoteSessionError(
      "SYTUI_SSH_TRANSPORT_FAILURE",
      `invalid write offset ${offset}`,
    );
  }
  const chunk = bytes.slice(offset);
  const lifecycleToken = context.bindingToken;
  let result: SshStreamWriteResult | PromiseLike<SshStreamWriteResult>;
  try {
    result = context.stream.write(chunk);
  } catch (cause: unknown) {
    throw createSshRemoteSessionError("SYTUI_SSH_TRANSPORT_FAILURE", cause);
  }
  if (isPromiseLike(result)) {
    const operation = Promise.resolve(result).then((accepted) => {
      if (lifecycleToken !== context.bindingToken || context.lifecycleState !== "active") {
        throw createSshRemoteSessionError(
          "SYTUI_SSH_CLOSED",
          "stream write cancelled during shutdown",
        );
      }
      const normalized = normalizeStreamWrite(accepted, remaining);
      if (
        !context.writeAbortController.signal.aborted &&
        reportsStreamBackpressure(accepted, normalized)
      ) {
        context.streamBackpressured = true;
      }
      return normalized;
    });
    return rejectInteractionOnAbort(operation, context.writeAbortController.signal, () =>
      createSshRemoteSessionError("SYTUI_SSH_CLOSED", "stream write cancelled during shutdown"),
    );
  }
  if (lifecycleToken !== context.bindingToken || context.lifecycleState !== "active") {
    throw createSshRemoteSessionError("SYTUI_SSH_CLOSED", "stream write cancelled during shutdown");
  }
  const normalized = normalizeStreamWrite(result, remaining);
  if (reportsStreamBackpressure(result, normalized)) context.streamBackpressured = true;
  return normalized;
}

function waitForSshStreamDrain(context: SshRemoteSessionContext): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    context.streamDrainWaiters.add({ resolve, reject });
  });
}
