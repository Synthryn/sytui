import type { DirectInputHooks } from "../direct-event-types.ts";
import type { NativeAppliedCommit, NativeSessionHandle } from "../host/index.ts";

/** What a console reads of its app, in place and only when asked. */
export interface ConsoleAppView {
  readonly direct: { readonly events: Pick<DirectInputHooks, "fields"> };
  /** Null before the terminal session opened and after it closed. */
  readonly session: () => NativeSessionHandle | null;
}

/** The console of one app. The host calls it, so nothing here throws or waits. */
export interface AppConsole {
  attach(view: ConsoleAppView): void;
  committed(commit: NativeAppliedCommit): void;
  close(): void;
}
