import { AsyncLocalStorage } from "node:async_hooks";
import { SytuiAppError } from "./errors.ts";
import type { InterruptDecision, TerminalLender, TerminalLoan } from "./host/terminal-loan.ts";

/** What a loan needs from the app whose terminal it gives away. */
export interface LoanableApp {
  readonly snapshot: { readonly state: string };
  /** Start no more frames; resolves once the one being drawn is done. */
  holdFrames(): Promise<void>;
  releaseFrames(): void;
  /** Draw a complete frame. */
  repaintInFull(): void;
  readonly interrupt: InterruptDecision;
}

/**
 * One app's `withTerminal`, and the gate its other terminal writes go through while the
 * terminal is away.
 */
export class AppTerminalLoan {
  readonly #lender: TerminalLender | undefined;
  readonly #app: LoanableApp;
  /** Set from the call until the terminal is back; resolves then. */
  #returned: PromiseWithResolvers<void> | null = null;
  /** Marks what `work` calls, which must never wait for its own return. */
  readonly #inWork = new AsyncLocalStorage<true>();
  #closed = false;
  #beforeRepaint: () => void = () => undefined;
  #allowPictureWait: (allowed: boolean) => void = () => undefined;

  constructor(lender: TerminalLender | undefined, app: LoanableApp) {
    this.#lender = lender;
    this.#app = app;
  }

  get lent(): boolean {
    return this.#returned !== null;
  }

  /** Runs before the complete frame that follows a loan. */
  set beforeRepaint(prepare: () => void) {
    this.#beforeRepaint = prepare;
  }

  /** Called with `false` before the last frame is awaited, so that it comes at once, and with `true` after the loan. */
  set allowPictureWait(allow: (allowed: boolean) => void) {
    this.#allowPictureWait = allow;
  }

  /** The app is closing: what waits for the terminal is dropped. */
  close(): void {
    this.#closed = true;
  }

  /** Refuses what reads input, which nobody delivers while the terminal is away. */
  inputRefusal(): SytuiAppError | null {
    if (!this.lent) return null;
    return new SytuiAppError(
      "SYTUI_APP_TERMINAL_LENT",
      "the app cannot read input while its terminal is lent",
      "call step() or run() after withTerminal has settled",
    );
  }

  /** Refuses `work` a wait for the next frame, which is only drawn after `work` settles. */
  frameRefusal(): SytuiAppError | null {
    if (!this.lent || this.#inWork.getStore() !== true) return null;
    return new SytuiAppError(
      "SYTUI_APP_TERMINAL_LENT",
      "the app draws nothing while its terminal is lent",
      "do not wait for a frame inside withTerminal; the app draws again when it settles",
    );
  }

  /**
   * Sends now, or once the terminal is back. A caller inside `work` gets `accepted` at once;
   * an app that closes first gives `dropped` and writes nothing.
   */
  write<Outcome>(
    send: () => Promise<Outcome>,
    accepted: Outcome,
    dropped: Outcome,
  ): Promise<Outcome> {
    const returned = this.#returned;
    if (returned === null) return send();
    if (!this.#open()) return Promise.resolve(dropped);
    const sent = returned.promise.then(() => (this.#open() ? send() : dropped));
    if (this.#inWork.getStore() !== true) return sent;
    void sent;
    return Promise.resolve(accepted);
  }

  async withTerminal<Result>(work: () => Promise<Result> | Result): Promise<Result> {
    const lender = this.#admit();
    const returned = Promise.withResolvers<void>();
    this.#returned = returned;
    try {
      this.#allowPictureWait(false);
      await this.#app.holdFrames();
      this.#assertOpen();
      const loan = await lend(lender, () => {
        // The close takes its turns: nothing may start in the terminal meanwhile.
        this.#closed ||= this.#app.interrupt();
        return this.#closed;
      });
      return await this.#runOn(loan, work);
    } finally {
      this.#returned = null;
      this.#allowPictureWait(true);
      this.#app.releaseFrames();
      returned.resolve();
    }
  }

  #open(): boolean {
    return !this.#closed && this.#app.snapshot.state === "active";
  }

  #assertOpen(): void {
    const state = this.#app.snapshot.state;
    if (state === "new" || state === "opening") {
      throw new SytuiAppError(
        "SYTUI_APP_NOT_STARTED",
        "withTerminal needs a started app",
        "call it once start() or run() has drawn the first frame, for example from a key handler",
      );
    }
    if (!this.#open()) {
      throw new SytuiAppError(
        "SYTUI_APP_CLOSED",
        "the app is closing or closed",
        "call withTerminal only while the app is running",
      );
    }
  }

  #admit(): TerminalLender {
    if (this.lent) {
      throw new SytuiAppError(
        "SYTUI_APP_TERMINAL_LENT",
        "the terminal is already lent",
        "await the running withTerminal call before starting another, and do not nest calls",
      );
    }
    this.#assertOpen();
    if (this.#lender !== undefined) return this.#lender;
    throw new SytuiAppError(
      "SYTUI_APP_TERMINAL_UNAVAILABLE",
      "this app has no terminal to lend",
      "run the app in an interactive terminal on macOS or Linux; headless apps and Windows have none",
    );
  }

  async #runOn<Result>(loan: TerminalLoan, work: () => Promise<Result> | Result): Promise<Result> {
    let outcome: { readonly result: Result } | { readonly error: unknown };
    try {
      this.#assertOpen();
      outcome = { result: await this.#inWork.run(true, () => loan.run(work)) };
    } catch (error: unknown) {
      outcome = { error };
    }
    try {
      this.#takeBack(loan);
    } catch (cause: unknown) {
      if ("error" in outcome) {
        throw new AggregateError(
          [outcome.error, cause],
          "withTerminal work failed and the terminal could not be taken back",
          { cause },
        );
      }
      throw new SytuiAppError(
        "SYTUI_APP_TERMINAL_NOT_RETURNED",
        "the terminal could not be taken back",
        "close the app and start a new one",
        cause,
      );
    }
    if ("error" in outcome) throw outcome.error;
    return outcome.result;
  }

  #takeBack(loan: TerminalLoan): void {
    if (!loan.end() || !this.#open()) return;
    this.#app.releaseFrames();
    this.#beforeRepaint();
    this.#app.repaintInFull();
  }
}

async function lend(lender: TerminalLender, interrupt: InterruptDecision): Promise<TerminalLoan> {
  try {
    return await lender.lend(interrupt);
  } catch (cause: unknown) {
    throw new SytuiAppError(
      "SYTUI_APP_TERMINAL_UNAVAILABLE",
      "the terminal cannot be lent now",
      "call withTerminal while the app is running in the foreground and owns its terminal",
      cause,
    );
  }
}

const LOANS = new WeakMap<object, AppTerminalLoan>();

/** Lets a layer that wraps `app` gate its own writes on the same loan. */
export function registerAppTerminalLoan(app: object, loan: AppTerminalLoan): void {
  LOANS.set(app, loan);
}

export function appTerminalLoan(app: object): AppTerminalLoan | undefined {
  return LOANS.get(app);
}

/** Gives `facade` the loan of the app it wraps. */
export function shareAppTerminalLoan<Facade extends object>(app: object, facade: Facade): Facade {
  const loan = appTerminalLoan(app);
  if (loan !== undefined) registerAppTerminalLoan(facade, loan);
  return facade;
}
