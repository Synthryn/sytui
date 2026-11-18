export interface TerminalModel {
  readonly dimensions: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly screenEraseCount: number;
  readonly blankScreenCount: number;
  replay(value: string | Uint8Array): void;
  replayPublication(value: string | Uint8Array): void;
  resize(columns: number, rows: number): void;
  resetBlankScreenCount(): void;
  snapshot(): readonly string[];
  finalSnapshot(): readonly string[];
}

export interface TerminalModelCellObservation {
  readonly kind: "erase" | "write";
  readonly column: number;
  readonly row: number;
  readonly character: string;
  readonly style: TerminalModelPaintStyle;
}

export interface TerminalModelPaintStyle {
  readonly foreground: string;
  readonly background: string;
  readonly underlineColor: string;
  readonly attributes: readonly (
    | "bold"
    | "dim"
    | "inverse"
    | "italic"
    | "strikethrough"
    | "underline"
  )[];
}

export interface TerminalModelObserver {
  readonly onCell?: (observation: TerminalModelCellObservation) => void;
  readonly onSgr?: (parameters: readonly number[]) => void;
}

export interface TerminalFrame {
  readonly columns: number;
  readonly rows: number;
  readonly spans: readonly Readonly<{
    readonly row: number;
    readonly column: number;
    readonly width: number;
    readonly text: string;
  }>[];
}

export function createTerminalModel(
  columns: number,
  rows: number,
  observer?: TerminalModelObserver,
): TerminalModel;
export function frameRows(frame: TerminalFrame): readonly string[];
export function frameText(frame: TerminalFrame): string;
export function countScreenErases(value: string | Uint8Array): number;
