import type { DirectFramePayload } from "./host-source.ts";
import type { InputInteractionArtifactSnapshot } from "@sytui/host-node";
import type { SceneSnapshot } from "@sytui/spec";
import type { UIElement, UIViewport } from "./public-types.ts";

export interface NativeRootCommit {
  readonly artifacts?: InputInteractionArtifactSnapshot;
  readonly direct?: DirectFramePayload;
  readonly epoch: bigint;
  readonly frameId?: string;
  readonly phase: "prepared" | "committed" | "aborted";
  readonly root: UIElement;
  readonly nativeRoot?: UIElement;
  readonly scene?: SceneSnapshot;
  readonly syntheticNodeIds?: ReadonlySet<string>;
  readonly targetIdentities?: ReadonlyMap<string, string>;
  readonly viewport: UIViewport | null;
}

export interface NativeRootCommitSource {
  readonly subscribe: (listener: (commit: NativeRootCommit) => void) => () => void;
}
