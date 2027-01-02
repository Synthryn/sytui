import { Component, type ReactNode } from "react";
import { ElementLimitError } from "../../react/direct/load.ts";

/** Of the part that React built before there was no room, this much is tried. */
const TRIED = 0.95;

/** Where to cut `text` before `limit`: after a line, else after a word, else at `start`. */
function cutBefore(text: string, start: number, limit: number): number {
  for (const gap of ["\n", " "]) {
    const at = text.lastIndexOf(gap, limit - 1) + 1;
    if (at > start) return at;
  }
  return start;
}

const beginsWith = (text: string, head: string): boolean =>
  // `===` on slices compares in bulk; `startsWith` goes character by character.
  text.length >= head.length && text.slice(0, head.length) === head;

/** How much of a source one `Markdown` draws: all of it until the app has no room for an element. */
export class MarkdownFit {
  readonly #onCut: () => void;
  /** A run was refused in the render under way, so the runs after it draw nothing. */
  full = false;
  /** The text of the last render, and the last one that was drawn to its end. */
  #shown = "";
  #drawn = "";
  #cut: string | null = null;
  /** From this length on a source that begins with `#cut` is known to be too long. */
  #refused = 0;

  constructor(onCut: () => void) {
    this.#onCut = onCut;
  }

  /** The beginning of `source` to draw. */
  take(source: string): string {
    this.full = false;
    const cut = this.#cut;
    this.#shown =
      cut !== null && source.length >= this.#refused && beginsWith(source, cut) ? cut : source;
    return this.#shown;
  }

  /** The last render is on the screen. */
  drew(): void {
    if (!this.full) this.#drawn = this.#shown;
  }

  /** The blocks between two offsets did not fit: keeps what was drawn before, else tries the part that did. */
  refuse(start: number, end: number, part: number): void {
    const shown = this.#shown;
    const drawn = this.#drawn.length;
    const at =
      drawn > 0 && drawn < shown.length && beginsWith(shown, this.#drawn)
        ? Math.max(drawn, start)
        : cutBefore(shown, start, start + Math.floor((end - start) * part * TRIED));
    this.#refused = end;
    this.#cut = shown.slice(0, at);
    this.#onCut();
  }
}

interface MarkdownRunProps {
  readonly fit: MarkdownFit;
  /** Offsets of the run in the text drawn. */
  readonly start: number;
  readonly end: number;
  readonly children?: ReactNode;
}

interface MarkdownRunState {
  readonly failure: { readonly error: unknown } | null;
}

/** A run of blocks. One the app has no room for is taken back, and the document is cut there. */
export class MarkdownRun extends Component<MarkdownRunProps, MarkdownRunState> {
  override state: MarkdownRunState = { failure: null };

  static getDerivedStateFromError(error: unknown): MarkdownRunState {
    return { failure: { error } };
  }

  override componentDidCatch(error: unknown): void {
    const { fit, start, end } = this.props;
    fit.refuse(start, end, error instanceof ElementLimitError ? error.part : 0);
    this.setState({ failure: null });
  }

  override render(): ReactNode {
    const { fit, children } = this.props;
    const { failure } = this.state;
    if (failure !== null) {
      // Any other error belongs to the boundary around the document.
      if (!(failure.error instanceof ElementLimitError)) throw failure.error;
      fit.full = true;
    }
    return fit.full ? null : children;
  }
}
