import type { DirectInputHooks } from "../direct-event-types.ts";
import type { DirectFrameHost } from "../host-source.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeAppliedCommit,
  NativeSessionHandle,
} from "../host/index.ts";
import type { SytuiApp } from "../facade-types.ts";

/** What a console reads of its app, in place and only when asked. */
export interface ConsoleAppView {
  readonly direct: Pick<
    DirectFrameHost,
    "elementOf" | "testIdOf" | "styleNodes" | "classRecords" | "styleEvidence"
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
}

/** The console of one app. The host calls it, so nothing here throws or waits. */
export interface AppConsole {
  attach(view: ConsoleAppView): void;
  started(app: SytuiApp<null>): void;
  committed(commit: NativeAppliedCommit): void;
  close(): void;
}
