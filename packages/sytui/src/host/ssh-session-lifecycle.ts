import type { InputEvent } from "./input-types.ts";
import { emitSshEvents, feedSshInput, releaseSshStreamDrain } from "./ssh-session-io.ts";
import {
  snapshotSshRemoteSession,
  type SshRemoteSessionContext,
} from "./ssh-session-construction.ts";
import type { SshRemoteSessionSnapshot } from "./ssh-session-types.ts";
import {
  removeSshStreamListeners,
  streamBindingEntries,
  type SshStreamBindings,
} from "./ssh-stream-binding.ts";
import type { SshStreamEvent, SshStreamListener } from "./ssh-transport.ts";
import {
  createSshRemoteSessionError,
  safeByteLength,
  SshRemoteSessionError,
} from "./ssh-session-validation.ts";

export function subscribeToSshSession(
  context: SshRemoteSessionContext,
  listener: (event: InputEvent) => void,
): () => void {
  if (typeof listener !== "function") {
    throw createSshRemoteSessionError(
      "SYTUI_SSH_INVALID_STATE",
      "an input event listener function",
    );
  }
  context.subscribers.add(listener);
  let active = true;
  return (): void => {
    if (!active) return;
    active = false;
    context.subscribers.delete(listener);
  };
}

export function openSshSession(
  context: SshRemoteSessionContext,
): Promise<SshRemoteSessionSnapshot> {
  if (context.lifecycleState === "active")
    return Promise.resolve(snapshotSshRemoteSession(context));
  if (context.lifecycleState === "opening" && context.openOperation !== null) {
    return context.openOperation;
  }
  if (context.lifecycleState !== "new") {
    return Promise.reject(
      createSshRemoteSessionError("SYTUI_SSH_INVALID_STATE", context.lifecycleState),
    );
  }
  const lifecycleToken = context.bindingToken;
  context.lifecycleState = "opening";
  const operation = Promise.resolve().then(async () => {
    try {
      if (lifecycleToken !== context.bindingToken || context.lifecycleState !== "opening") {
        throw createSshRemoteSessionError("SYTUI_SSH_CLOSED", context.lifecycleState);
      }
      attachSshStream(context);
      if (context.lifecycleState !== "opening") {
        throw createSshRemoteSessionError("SYTUI_SSH_CLOSED", context.lifecycleState);
      }
      await context.session.open();
      if (context.lifecycleState !== "opening") {
        throw createSshRemoteSessionError("SYTUI_SSH_CLOSED", context.lifecycleState);
      }
      context.lifecycleState = "active";
      return snapshotSshRemoteSession(context);
    } catch (cause: unknown) {
      const error = context.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
      await context.close("error", cause);
      throw error;
    }
  });
  context.openOperation = operation;
  void operation.then(
    () => {
      if (context.openOperation === operation) context.openOperation = null;
      return undefined;
    },
    () => {
      if (context.openOperation === operation) context.openOperation = null;
      return undefined;
    },
  );
  return operation;
}

function attachSshStream(context: SshRemoteSessionContext): void {
  if (context.streamBindings !== null) return;
  const token = ++context.bindingToken;
  const bindings: SshStreamBindings = {
    token,
    data: (...arguments_) => handleSshData(context, token, arguments_[0]),
    end: () => handleSshEnd(context, token),
    close: () => handleSshClose(context, token),
    error: (...arguments_) => handleSshError(context, token, arguments_[0]),
    drain: () => handleSshDrain(context, token),
  };
  const attached: (readonly [SshStreamEvent, SshStreamListener])[] = [];
  context.streamBindings = bindings;
  try {
    for (const [event, listener] of streamBindingEntries(bindings)) {
      if (token !== context.bindingToken || context.lifecycleState !== "opening") {
        removeAttachedSshStreamListeners(context, attached);
        return;
      }
      context.stream.on(event, listener);
      attached.push([event, listener]);
      if (token !== context.bindingToken || context.lifecycleState !== "opening") {
        removeAttachedSshStreamListeners(context, attached);
        return;
      }
    }
  } catch (cause: unknown) {
    removeAttachedSshStreamListeners(context, attached);
    throw createSshRemoteSessionError("SYTUI_SSH_INVALID_STREAM", cause);
  }
}

export function detachSshStream(context: SshRemoteSessionContext): Error[] {
  const bindings = context.streamBindings;
  context.streamBindings = null;
  context.bindingToken += 1;
  if (bindings === null) return [];
  const failures = removeSshStreamListeners(context.stream, bindings).map((cause) =>
    createSshRemoteSessionError("SYTUI_SSH_TRANSPORT_FAILURE", cause),
  );
  try {
    // A channel may still fail after the session left it, and an unheard `error` ends the server.
    context.stream.removeListener("error", ignoreLateStreamError);
    context.stream.on("error", ignoreLateStreamError);
  } catch (cause: unknown) {
    failures.push(createSshRemoteSessionError("SYTUI_SSH_TRANSPORT_FAILURE", cause));
  }
  return failures;
}

function ignoreLateStreamError(): void {
  // The session is gone, so nothing is left to close or report.
}

function removeAttachedSshStreamListeners(
  context: SshRemoteSessionContext,
  attached: readonly (readonly [SshStreamEvent, SshStreamListener])[],
): void {
  for (const [event, listener] of attached) {
    try {
      context.stream.removeListener(event, listener);
    } catch {
      // Preserve the original attach failure; the caller still owns cleanup.
    }
  }
  context.streamBindings = null;
}

function handleSshData(context: SshRemoteSessionContext, token: number, value: unknown): void {
  if (token !== context.bindingToken) {
    context.quarantinedBytes += safeByteLength(value);
    return;
  }
  try {
    if (typeof value !== "string" && !(value instanceof Uint8Array)) {
      throw new SshRemoteSessionError(
        "SYTUI_SSH_INVALID_STREAM",
        "stream data was not bytes or text",
      );
    }
    const receipt = feedSshInput(context, value, { atMs: context.clock.now() });
    if (receipt.outcome === "quarantined" && receipt.reason === "stale-generation") {
      context.quarantinedBytes += safeByteLength(value);
    }
  } catch (cause: unknown) {
    context.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
    void context.close("error", cause);
  }
}

function handleSshEnd(context: SshRemoteSessionContext, token: number): void {
  if (token !== context.bindingToken) return;
  try {
    if (context.lifecycleState === "active")
      emitSshEvents(context, context.session.eof(context.clock.now()));
  } catch (cause: unknown) {
    context.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
  }
  void context.close("end", null);
}

function handleSshClose(context: SshRemoteSessionContext, token: number): void {
  if (token !== context.bindingToken) return;
  void context.close("close", null);
}

function handleSshError(context: SshRemoteSessionContext, token: number, cause: unknown): void {
  if (token !== context.bindingToken) return;
  context.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
  void context.close("error", cause);
}

function handleSshDrain(context: SshRemoteSessionContext, token: number): void {
  if (token !== context.bindingToken) return;
  releaseSshStreamDrain(context);
  if (context.lifecycleState !== "active") return;
  if (context.session.writer.snapshot.state !== "backpressure") return;
  try {
    context.session.writer.resume();
  } catch (cause: unknown) {
    context.recordFailure("SYTUI_SSH_TRANSPORT_FAILURE", cause);
    void context.close("error", cause);
  }
}
