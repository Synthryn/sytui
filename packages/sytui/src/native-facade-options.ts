import type { NativeSelectionPaintTicket } from "./selection-paint.ts";
import type {
  InputInteractionHost,
  NodeTerminalHost,
  NativeAppliedCommit,
  NativeRenderFeedbackLoop,
  NativeOutputWatermark,
  NativeSessionHandle,
  NativeFrameSnapshot,
  NativeTextSelection,
  NativeSessionOwnership,
  NodeTerminalNativeInputIngress,
} from "@sytui/host-node";
import type { MotionAuthoringNativeAdapter, StyleEnvironment, StyleTheme } from "@sytui/core";
import type { NativeRootCommitSource } from "./native-root.ts";
import type { AppSource, UIElement, UIViewport } from "./public-types.ts";
import type { NativeOutputHandler } from "./native-output-boundary.ts";
import type { NativeFacadeOutputContext } from "./native-facade-context.ts";

export type NativeInputIngressHost = {
  readonly attachNativeInputIngress: (ingress: NodeTerminalNativeInputIngress) => () => void;
  readonly stopNativeInputAdmissions?: () => Promise<void>;
  readonly inputArrivalWatermark?: () => bigint | null;
};

export interface NativeFacadeBridgeOptions<State> extends NativeFacadeOutputContext {
  readonly source: AppSource<State>;
  readonly viewport: UIViewport;
  readonly rootProvider?: () => UIElement | null;
  readonly rootCommitSource?: NativeRootCommitSource;
  readonly interaction?: InputInteractionHost;
  readonly routeGeneration?: string;
  /** Consume terminal interrupt keys at the physical read boundary. */
  readonly consumeInterrupts?: boolean;
  readonly sessionFactory?: () => NativeSessionHandle;
  readonly sessionOwnership?: NativeSessionOwnership;
  readonly nativeOutputOwnership?: "host" | "native";
  /** Publishes only facade-accepted applied commits to the owning render context. */
  readonly onAcceptedAppliedCommit?: (commit: NativeAppliedCommit | null) => void;
  /** Invalidates measured geometry after a newer applied motion frame. */
  readonly onAcceptedMotionCommit?: (commit: NativeAppliedCommit) => void;
  /** Reports a render feedback loop detected by the native orchestrator. */
  readonly onRenderFeedbackLoop?: (loop: NativeRenderFeedbackLoop) => void;
  /** Called after native session lease ownership is established. */
  readonly onSessionLease?: (session: NativeSessionHandle) => void;
  /** Releases an acquired session when lease ownership cannot be established. */
  readonly onSessionLeaseFailure?: () => void;
  /** Gates pointer dispatch at the owning SyTUI interaction boundary. */
  readonly setNativePointerInputAdmission?: (
    admitted: boolean,
    suppressHostParsedPointers?: boolean,
  ) => void;
  readonly inputIngressHost?: NativeInputIngressHost;
  /** Optional renderer-wide text selection supplied by the owning host. */
  readonly selection?: () => NativeTextSelection | undefined;
  readonly selectionFrame?: (
    frame: NativeFrameSnapshot | null,
    paint?: NativeSelectionPaintTicket,
  ) => void;
  readonly selectionDragging?: () => boolean;
  readonly selectionPaintHost?: Readonly<{
    readonly app: object;
    readonly host: NodeTerminalHost;
    readonly interaction: InputInteractionHost;
  }>;
  readonly suppressNativeResize?: (operation: () => Promise<void>) => Promise<void>;
  /** Maps complete terminal dimensions to the selected renderer region. */
  readonly renderDimensions?: () => { readonly columns: number; readonly rows: number };
  /** Theme and terminal preferences used by the native retained projection. */
  readonly theme?: StyleTheme;
  readonly styleEnvironment?: StyleEnvironment;
  /** Rust-owned motion compiler used to retain JSX transition intents. */
  readonly motionAuthoring?: MotionAuthoringNativeAdapter;
  /** Require the framed output and applied-witness API used by the sole writer. */
  readonly nativeOutputAuthority?: boolean;
  readonly onOutput?: NativeOutputHandler;
  /** Stages the public frame/root witness before native admission. */
  readonly onNativeRootPrepared?: (correlation: {
    readonly frame: string;
    readonly rootEpoch: string;
  }) => void;
  /** Cancels a prepared witness when publication aborts before host admission. */
  readonly onNativeRootAborted?: (correlation: {
    readonly frame: string;
    readonly rootEpoch: string;
  }) => void;
  /** Called after the initial native output reconciliation has drained. */
  readonly onNativeOutputReady?: () => void;
  /** Binds an applied native witness before its bytes reach the host writer. */
  readonly onNativeOutputCorrelation?: (watermark: NativeOutputWatermark) => void;
  /** Called for an applied native commit that emitted no output bytes. */
  readonly onNativeOutputComplete?: (watermark: NativeOutputWatermark) => void;
  readonly onError?: (error: unknown) => void | Promise<void>;
}
