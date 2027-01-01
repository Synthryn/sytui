import type { SytuiApp } from "../facade-types.ts";
import type { NativeAppliedCommit } from "../host/index.ts";
import type { ResolvedProfile } from "../profile/index.ts";
import type { ConsoleAppView } from "./port.ts";
import type {
  ElementQuery,
  ElementRecord,
  FrameRecord,
  FramesQuery,
  HelloRecord,
  InputRecord,
  ResizeRecord,
  ScreenQuery,
  ScreenRecord,
} from "./schema.ts";

/** The page as the last committed frame shows it. */
export interface PageSource {
  attach(view: ConsoleAppView): void;
  started(app: SytuiApp<null>): void;
  committed(commit: NativeAppliedCommit): void;
  surface(): Pick<HelloRecord, "columns" | "rows" | "route" | "cellPixels">;
  /** Each is read when it is taken, all before the next frame. */
  elements(query: ElementQuery): Iterable<ElementRecord>;
  /** Null before the first frame. */
  screen(query: ScreenQuery): ScreenRecord | null;
  /**
   * What masked fields hold now and what was kept of them: only to take it out of other text, never
   * to answer with.
   */
  maskedValues(): readonly string[];
  /** Keeps what masked fields hold until the next call: text can outlast the field it is from. */
  keepMasked(): void;
  dropMasked(): void;
}

/** Frames, resizes and waiting input. */
export interface TimingSource {
  profile(own: ResolvedProfile | null): ResolvedProfile;
  attach(view: ConsoleAppView): void;
  committed(commit: NativeAppliedCommit): void;
  resized(columns: number, rows: number): void;
  read(query: FramesQuery): readonly (FrameRecord | ResizeRecord | InputRecord)[];
  close(): void;
}
