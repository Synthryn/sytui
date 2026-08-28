/** Logical editing state supplied by an input owner before native rendering. */
export interface InputSelectionViewport {
  readonly topLine: number;
  readonly leftColumn: number;
}

/** UTF-16 selection state; native composition owns its terminal geometry. */
export interface InputSelection {
  readonly cursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly viewport?: InputSelectionViewport;
}
