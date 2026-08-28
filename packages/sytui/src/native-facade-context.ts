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
): NativeCommitContext {
  const fallbackRootEpoch = String(preparedRoot?.epoch ?? rootEpoch);
  return Object.freeze({
    // Native output must receive the negotiated profile even when interaction
    // artifacts are unavailable. The fallback witness remains diagnostic-only
    // because no pending publication is queued without artifacts.
    sessionGeneration: artifacts?.sessionGeneration ?? "1",
    sceneRevision: artifacts?.sceneRevision ?? fallbackRootEpoch,
    rootEpoch: fallbackRootEpoch,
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
