export interface InputSelectionViewport {
  readonly topLine: number;
  readonly leftColumn: number;
}

/** Offsets are UTF-16. */
export interface InputSelection {
  readonly cursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly viewport?: InputSelectionViewport;
}
