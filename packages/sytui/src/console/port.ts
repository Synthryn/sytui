import type { DirectInputHooks } from "../direct-event-types.ts";
import type { DirectFrameHost } from "../host-source.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeAppliedCommit,
  NativeSessionHandle,
} from "../host/index.ts";
import type { StdioWaitingInput } from "../host/stdio-framing.ts";
import type { SytuiApp } from "../facade-types.ts";
import type { ResolvedProfile } from "../profile/index.ts";

/** What a console reads of its app, in place and only when asked. */
export interface ConsoleAppView {
  readonly direct: Pick<
    DirectFrameHost,
    "elementOf" | "testIdOf" | "styleNodes" | "classRecords" | "refusedClasses" | "styleEvidence"
  > & {
    readonly events: Pick<DirectInputHooks, "fields"> & {
      /** What a press at a cell would go to, null for nobody; absent where the host does not tell. */
      readonly pressReceiver?: (column: number, row: number) => bigint | null;
    };
  };
  readonly artifacts: () => InputInteractionArtifactSnapshot | null | undefined;
  /** Layout is solved in pixels. */
  readonly pixelLayout: boolean;
  /** Null before the terminal session opened and after it closed. */
  readonly session: () => NativeSessionHandle | null;
  /** Typed and not read by the app yet; null while it has no terminal. */
  readonly waitingInput: () => StdioWaitingInput | null;
}

/** The console of one app. The host calls it, so nothing here throws or waits. */
export interface AppConsole {
  /** The settings the app's frames are recorded with; `own` is what the app asked for itself. */
  profile(own: ResolvedProfile | null): ResolvedProfile;
  attach(view: ConsoleAppView): void;
  started(app: SytuiApp<null>): void;
  committed(commit: NativeAppliedCommit): void;
  /** The terminal reported a new size. */
  resized(columns: number, rows: number): void;
  close(): void;
}
