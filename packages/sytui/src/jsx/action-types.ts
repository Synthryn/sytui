export interface SytuiKeyStroke {
  readonly key: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift" | "super")[];
}

export type SytuiPointerPhase = "cancel" | "move" | "press" | "release" | "wheel";

export type SytuiPointerDevice = "mouse" | "pen" | "touch" | "trackpad" | "unknown";

export type SytuiPointerContactPolicy = "multi-contact" | "single-primary";

export type SytuiPointerWheelDirection = "down" | "left" | "right" | "up";

export type SytuiPointerAxis = "both" | "horizontal" | "none" | "vertical";

export interface SytuiActionPointerMetadata {
  readonly phase: SytuiPointerPhase;
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly deltaColumn?: number;
  readonly deltaRow?: number;
  readonly axis?: SytuiPointerAxis;
  readonly modifiers: readonly ("alt" | "control" | "meta" | "shift" | "super")[];
  readonly pointerId?: number;
  readonly device?: SytuiPointerDevice;
  readonly isPrimary?: boolean;
  readonly contactCount?: number;
  readonly contactPolicy?: SytuiPointerContactPolicy;
  readonly wheel?: Readonly<{
    readonly axis: SytuiPointerAxis;
    readonly direction: SytuiPointerWheelDirection;
    readonly delta: number;
    readonly deltaColumn: number;
    readonly deltaRow: number;
  }>;
}

/** Immutable, terminal-safe link facts delivered to an app-owned opener. */
export interface SytuiActionLinkMetadata {
  readonly uri: string;
  readonly display: string;
}

export interface UIActionContext {
  readonly nodeId: string;
  readonly actionId: string;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  /** Aborted when the owning application begins teardown. */
  readonly signal?: AbortSignal;
  readonly key?: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift" | "super")[];
  readonly sequence?: readonly SytuiKeyStroke[];
  readonly gesture?: "activate" | "context" | "drag" | "scroll";
  readonly button?: "auxiliary" | "primary" | "secondary" | null;
  /** Present only for a current semantic link with a validated URI and label. */
  readonly link?: SytuiActionLinkMetadata;
  /** Coordinates and motion captured with the command-producing pointer receipt. */
  readonly pointer?: SytuiActionPointerMetadata;
}

export interface SytuiInteractionContext {
  readonly signal: AbortSignal;
}

export type UIActionHandler = (
  context: UIActionContext,
  interaction?: SytuiInteractionContext,
) => void | Promise<void>;
