import type { SshDuplexStream, SshStreamEvent, SshStreamListener } from "./ssh-transport.ts";

export interface SshStreamBindings {
  readonly token: number;
  readonly data: SshStreamListener;
  readonly end: SshStreamListener;
  readonly close: SshStreamListener;
  readonly error: SshStreamListener;
  readonly drain: SshStreamListener;
}

export function streamBindingEntries(
  bindings: SshStreamBindings,
): readonly (readonly [SshStreamEvent, SshStreamListener])[] {
  return [
    ["data", bindings.data],
    ["end", bindings.end],
    ["close", bindings.close],
    ["error", bindings.error],
    ["drain", bindings.drain],
  ];
}

export function removeSshStreamListeners(
  stream: SshDuplexStream,
  bindings: SshStreamBindings,
): readonly unknown[] {
  const causes: unknown[] = [];
  for (const [event, listener] of streamBindingEntries(bindings)) {
    try {
      stream.removeListener(event, listener);
    } catch (cause: unknown) {
      causes.push(cause);
    }
  }
  return causes;
}
