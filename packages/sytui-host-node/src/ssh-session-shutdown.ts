import type { SshRemoteSessionCloseReport } from "./ssh-session-types.ts";
import { detachSshStream } from "./ssh-session-lifecycle.ts";
import type { SshRemoteSessionContext } from "./ssh-session-construction.ts";
import { releaseSshStreamDrain } from "./ssh-session-io.ts";
import { notifySshDisconnect, releaseLease, retireLease } from "./ssh-session-support.ts";
import {
  createSshRemoteSessionError,
  SshRemoteSessionError,
  type SshRemoteSessionErrorCode,
} from "./ssh-session-validation.ts";
import { sshRouteIdentity, type SshDisconnectReason } from "./ssh-transport.ts";

export function recordSshFailure(
  context: SshRemoteSessionContext,
  code: SshRemoteSessionErrorCode,
  cause: unknown,
): SshRemoteSessionError {
  const error =
    cause instanceof SshRemoteSessionError ? cause : createSshRemoteSessionError(code, cause);
  context.failure ??= error;
  if (context.lifecycleState === "new" || context.lifecycleState === "opening") {
    context.lifecycleState = "failed";
  }
  return error;
}

export function closeSshSession(
  context: SshRemoteSessionContext,
  reason: SshDisconnectReason,
  cause: unknown,
): Promise<SshRemoteSessionCloseReport> {
  if (context.closeOperation !== null) return context.closeOperation;
  context.disconnectReason = reason;
  context.disconnectCause = cause;
  context.lifecycleState = "closing";
  context.bindingToken += 1;
  context.writeAbortController.abort();
  abortSshResizeOperations(context);
  context.resizeTail = Promise.resolve();
  releaseSshStreamDrain(
    context,
    createSshRemoteSessionError("SYTUI_SSH_CLOSED", context.lifecycleState),
  );
  const detachErrors = detachSshStream(context);
  const operation = Promise.resolve().then(async () => {
    const errors: Error[] = [...detachErrors];
    let terminal;
    try {
      terminal = await context.session.close();
    } catch (closeCause: unknown) {
      const error = recordSshFailure(context, "SYTUI_SSH_TRANSPORT_FAILURE", closeCause);
      errors.push(error);
      terminal = {
        state: "closed" as const,
        modeReport: Object.freeze({ restored: [], errors: [] }),
        writer: context.session.writer.snapshot,
        errors: Object.freeze([]),
      };
    }
    errors.push(...terminal.errors);
    context.lifecycleState = "closed";
    retireLease(context.streamLease, context.owner, errors);
    releaseLease(context.capabilitiesLease, context.owner, errors);
    retireLease(context.modesLease, context.owner, errors);
    releaseLease(context.parserLease, context.owner, errors);
    const report = Object.freeze({
      state: "closed" as const,
      reason: context.disconnectReason ?? reason,
      route: context.route,
      terminal,
      modeReport: terminal.modeReport,
      writer: terminal.writer,
      errors: Object.freeze(errors),
    });
    for (const resolve of context.closeWaiters) resolve(report);
    context.closeWaiters.clear();
    notifySshDisconnect(
      context.onDisconnect,
      sshRouteIdentity(context.route),
      context.disconnectReason ?? reason,
      context.disconnectCause,
      (callbackCause) => {
        context.failure ??= createSshRemoteSessionError(
          "SYTUI_SSH_CALLBACK_FAILURE",
          callbackCause,
        );
      },
    );
    return report;
  });
  context.closeOperation = operation;
  return operation;
}

export function whenSshSessionClosed(
  context: SshRemoteSessionContext,
): Promise<SshRemoteSessionCloseReport> {
  if (context.closeOperation !== null) return context.closeOperation;
  return new Promise<SshRemoteSessionCloseReport>((resolve) => {
    context.closeWaiters.add(resolve);
  });
}

export function abortSshResizeOperations(context: SshRemoteSessionContext): void {
  for (const controller of context.resizeAbortControllers) controller.abort();
  context.resizeAbortControllers.clear();
}
