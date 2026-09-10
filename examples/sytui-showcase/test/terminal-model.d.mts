export interface TerminalModel {
  readonly dimensions: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly screenEraseCount: number;
  replay(value: string | Uint8Array): void;
  resize(columns: number, rows: number): void;
  snapshot(): readonly string[];
  finalSnapshot(): readonly string[];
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

export function createTerminalModel(columns: number, rows: number): TerminalModel;
export function frameRows(frame: TerminalFrame): readonly string[];
export function frameText(frame: TerminalFrame): string;
export function hasVisibleText(value: string | Uint8Array): boolean;
export function countScreenErases(value: string | Uint8Array): number;
