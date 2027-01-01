/** The terminal while something else owns it. */
export interface TerminalLoan {
  /** Runs `work` so that its own writes to standard output reach the terminal. */
  run<Result>(work: () => Promise<Result> | Result): Promise<Result>;
  /**
   * Takes the terminal back and reads its current size. Idempotent.
   *
   * Returns `false`, and writes nothing, when the app closed during the loan. The caller draws a
   * complete frame after `true`.
   */
  end(): boolean;
}

/** Ends the app for a Ctrl+C if the key does that in it; `false` when the app keeps the key. */
export type InterruptDecision = () => boolean;

/** Gives the terminal away without stopping the process. */
export interface TerminalLender {
  /**
   * Restores the terminal modes, stops reading input and resolves once neither can happen again
   * until {@link TerminalLoan.end}.
   *
   * The caller lets the frame in flight finish first. Rejects with a `TerminalAppError` when the
   * terminal is not open, not owned, suspended or already lent.
   *
   * `interrupt` is asked when a Ctrl+C was typed while the terminal was being given away. An app
   * that keeps the key gets it once the terminal is back.
   */
  lend(interrupt: InterruptDecision): Promise<TerminalLoan>;
}
