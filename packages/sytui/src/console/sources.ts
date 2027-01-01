import type { NativeAppliedCommit } from "../host/index.ts";
import type { ConsoleAppView } from "./port.ts";
import type { HelloRecord } from "./schema.ts";

/** The page as the last committed frame shows it. */
export interface PageSource {
  attach(view: ConsoleAppView): void;
  committed(commit: NativeAppliedCommit): void;
  surface(): Pick<HelloRecord, "columns" | "rows" | "route" | "cellPixels">;
  /** What masked fields hold now: only to take it out of other text, never to answer with. */
  maskedValues(): readonly string[];
}
