export interface TerminalModel {
  replay(value: string | Uint8Array): void;
  resize(columns: number, rows: number): void;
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
}

export function createTerminalModel(
  columns: number,
  rows: number,
  observer?: TerminalModelObserver,
): TerminalModel;
