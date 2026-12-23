export interface KittyScene {
  readonly row: number;
  readonly classes: string;
  readonly on: boolean;
}

export interface KittyEvidence {
  /** Everything compared between two observations: cells, their attributes and the placed pixels. */
  readonly shape: string;
  readonly summary: {
    readonly text: string;
    readonly styleGroups: number;
    readonly images: readonly KittyPlacement[];
  };
}

/** A live image placement: cell position and size, and the pixel size of what it shows. */
export interface KittyPlacement {
  readonly row: number;
  readonly col: number;
  readonly c: number;
  readonly r: number;
  readonly z: number;
  readonly width: number;
  readonly height: number;
  readonly pixels: string;
}

/** The scene server's failure when its application gave up on the terminal's graphics replies. */
export const GRAPHICS_UNPROVEN: string;

export interface KittyTerminal {
  /** Start a fresh application showing `scene` in a terminal of the given size. */
  mount(
    scene: KittyScene & {
      readonly environment: object | null;
      readonly columns: number;
      readonly rows: number;
      /** Mount the motion scene (`motion-scene.ts`) instead of the row's recipe. */
      readonly motion?: boolean;
    },
  ): Promise<void>;
  /** Replace the scene of the mounted application. */
  show(scene: KittyScene): Promise<void>;
  /** Type `bytes`; resolves once the application handled them and its frame settled. */
  input(bytes: string): Promise<void>;
  unmount(): Promise<void>;
  /** What the terminal shows as of the last resolved call. */
  evidence(): KittyEvidence;
  /** What it shows as of the last complete frame written so far. */
  live(): KittyEvidence;
  /** The output offset `framesSince` counts from. */
  mark(): number;
  /** How many frames the application finished writing since `mark`. */
  framesSince(mark: number): number;
  /**
   * Poll the live evidence until `done` holds (no fixed sleep). Resolves with the milliseconds
   * waited; rejects once `deadlineMs`, when given, have passed.
   */
  until(done: (live: KittyEvidence) => boolean, what: string, deadlineMs?: number): Promise<number>;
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
