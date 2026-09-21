import type { UIElement, RenderContext, UIViewport } from "./types-element.ts";

export interface MountError {
  readonly code:
    | "mount-disposed"
    | "mount-invalid-input"
    | "mount-limit-exceeded"
    | "mount-source-failed"
    | "mount-listener-failed";
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type MountResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: MountError }>;

export interface AppSource<State> {
  getSnapshot(): State;
  subscribe(listener: () => void): () => void;
  /**
   * Render the current state for the active terminal viewport.
   *
   * The context remains optional so existing one-argument sources continue to
   * type-check; hosts always provide it when invoking a source.
   */
  render(state: State, context?: RenderContext): UIElement;
  dispose(): void;
}

export type MountRequest =
  | Readonly<{ readonly kind: "focus"; readonly nodeId: string; readonly revision: bigint }>
  | Readonly<{
      readonly kind: "scroll";
      readonly nodeId: string;
      readonly column: number;
      readonly row: number;
      readonly revision: bigint;
    }>
  | Readonly<{ readonly kind: "measure"; readonly nodeId: string; readonly revision: bigint }>
  | Readonly<{
      readonly kind: "command";
      readonly nodeId: string;
      readonly commandId: string;
      readonly arguments: Readonly<Record<string, boolean | number | string | null>>;
      readonly revision: bigint;
    }>;

export interface MountMeasurement {
  readonly nodeId: string;
  readonly revision: bigint;
  readonly bounds: null;
}

export interface MountedSnapshot<State> {
  readonly sessionGeneration: bigint;
  readonly revision: bigint;
  readonly state: State;
  readonly element: UIElement;
  readonly status: "active" | "failed" | "disposed";
  readonly error: MountError | null;
}

export type MountListener<State> = (snapshot: MountedSnapshot<State>) => void;
export interface MountOptions {
  readonly sessionGeneration?: bigint;
  readonly maxRequests?: number;
  readonly viewport?: UIViewport;
}
