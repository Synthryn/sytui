export interface KittyScene {
  readonly row: number;
  readonly classes: string;
  readonly on: boolean;
}

export interface KittyEvidence {
  /** Everything compared between two observations: cells, their attributes and the placed pixels. */
  readonly shape: string;
  readonly summary: object;
}

export interface KittyTerminal {
  /** Start a fresh application showing `scene` in a terminal of the given size. */
  mount(
    scene: KittyScene & {
      readonly environment: object | null;
      readonly columns: number;
      readonly rows: number;
    },
  ): Promise<void>;
  /** Replace the scene of the mounted application. */
  show(scene: KittyScene): Promise<void>;
  /** Type `bytes`; resolves once the application handled them and its frame settled. */
  input(bytes: string): Promise<void>;
  unmount(): Promise<void>;
  /** What the terminal shows as of the last resolved call. */
  evidence(): KittyEvidence;
  close(): Promise<void>;
}

/** Why this host cannot open the terminal, by the rule every PTY suite follows; false when it can. */
export function kittyTerminalSkip(): Promise<string | false>;

export function openKittyTerminal(options?: {
  readonly env?: Readonly<Record<string, string>>;
}): Promise<KittyTerminal>;

export function replayCells(
  text: string,
  size: { readonly columns: number; readonly rows: number },
): {
  readonly rows: readonly string[];
  /** Per row, runs of `[cells, visible attributes]`. */
  readonly styles: readonly (readonly (readonly [number, string])[])[];
  readonly unmodelled: readonly string[];
};
