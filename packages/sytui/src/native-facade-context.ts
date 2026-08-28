import type { StyleEnvironment } from "@sytui/core";
import type {
  InputInteractionArtifactSnapshot,
  NativeCommitContext,
  NativeTargetBinding,
} from "@sytui/host-node";
import type { NativeRootCommit } from "./native-root.ts";
import type { UIViewport } from "./public-types.ts";

export function nativeCommitContext(
  artifacts: InputInteractionArtifactSnapshot | null | undefined,
  preparedRoot: NativeRootCommit | null,
  rootEpoch: bigint,
  viewport: UIViewport,
  targetBindings: readonly NativeTargetBinding[] | undefined,
  styleEnvironment: StyleEnvironment,
): NativeCommitContext | undefined {
  if (artifacts === undefined || artifacts === null) return undefined;
  return Object.freeze({
    sessionGeneration: artifacts.sessionGeneration,
    sceneRevision: artifacts.sceneRevision,
    rootEpoch: String(preparedRoot?.epoch ?? rootEpoch),
    columns: viewport.columns,
    rows: viewport.rows,
    ...(preparedRoot?.frameId === undefined ? {} : { frame: preparedRoot.frameId }),
    ...(targetBindings === undefined ? {} : { targetBindings }),
    ...(styleEnvironment.colorDepth === undefined
      ? {}
      : { colorDepth: styleEnvironment.colorDepth }),
    ...(styleEnvironment.noColor === undefined ? {} : { noColor: styleEnvironment.noColor }),
  });
}
