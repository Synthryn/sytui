import {
  createNativeSession,
  type NativeCapabilitySnapshot,
  type NativeOutputProfile,
  type NativeTerminalModes,
  type NodeTerminalApp,
  type TerminalDimensions,
} from "@sytui/host-node";
import {
  createNativeFacadeBridge,
  type NativeFacadeBridge,
  type trackNativeRoot,
} from "./native-facade.ts";
import type * as PublicTypes from "./public-types.ts";

export function createPublicNativeBridge<State>(
  source: PublicTypes.AppSource<State>,
  dimensions: TerminalDimensions,
  trackedRoot: ReturnType<typeof trackNativeRoot>,
  assembled: NodeTerminalApp<State, PublicTypes.UIElement>,
  suppressNativeResize: (operation: () => Promise<void>) => Promise<void>,
  consumeInterrupts: boolean,
  theme: PublicTypes.SytuiTheme | undefined,
  styleEnvironment: Readonly<PublicTypes.StyleEnvironment> | undefined,
): NativeFacadeBridge<State> {
  const nativeBridge = createNativeFacadeBridge({
    source,
    viewport: dimensions,
    rootProvider: trackedRoot.rootProvider,
    rootCommitSource: trackedRoot,
    interaction: assembled.interaction,
    routeGeneration: assembled.session.snapshot.routeGeneration,
    sessionFactory: () => createNativeSession({ headless: true }),
    profile: assembled.selection.profile satisfies NativeOutputProfile,
    capabilitySnapshot: () =>
      assembled.capabilities.snapshot.capabilities satisfies NativeCapabilitySnapshot,
    modes: assembled.selection.modes satisfies NativeTerminalModes,
    consumeInterrupts,
    inputIngressHost: assembled.host,
    suppressNativeResize,
    ...(theme === undefined ? {} : { theme }),
    ...(styleEnvironment === undefined ? {} : { styleEnvironment }),
    nativeOutputAuthority: true,
    onOutput: (bytes, watermark) => assembled.host.writeNativeOutput(bytes, watermark),
    onNativeRootPrepared: assembled.host.stageNativeOutputCorrelation,
    onNativeRootAborted: assembled.host.cancelNativeOutputCorrelation,
    onNativeOutputReady: () => assembled.host.markNativeOutputReady(),
    onNativeOutputCorrelation: assembled.host.bindNativeOutputCorrelation,
    onNativeOutputComplete: (watermark) => assembled.host.acknowledgeNativeOutput(watermark),
    onError: (error) => assembled.host.rejectNativeOutputAuthority(error),
  });
  assembled.host.enableNativeOutputAuthority();
  assembled.host.deferNativeOutputBarriers();
  assembled.host.attachNativeOutputAuthority(() => nativeBridge.start());
  return (
    assembled.app.setBeforeHostClose(async () => {
      // Native disposal failures are included in the attached facade's close
      // report; they must not prevent the physical host from detaching its
      // stream listeners and restoring terminal ownership.
      try {
        await nativeBridge.dispose();
      } catch (cause: unknown) {
        // The bridge retains a disposal failure for the outer lifecycle
        // boundary. Re-throw unexpected failures so this hook never hides a
        // failure that cannot be represented in that boundary.
        if (nativeBridge.lastError === null) throw cause;
      }
    }),
    nativeBridge
  );
}
