/**
 * Orders render requests against renderer starts. A renderer that started after a request was
 * admitted has read the state that request announced, so a later render for the same input
 * would produce zero operations.
 */
export class RenderCoverage {
  #requested = 0;
  #started = 0;

  get requested(): number {
    return this.#requested;
  }

  request(): void {
    this.#requested += 1;
  }

  /** A renderer is about to read state: every request admitted so far is now shown. */
  begin(): void {
    this.#started = this.#requested;
  }

  /**
   * Whether, once evaluated, a request admitted after `before` has been shown by a renderer.
   * Without `active` nothing is covered.
   */
  coveredSince(before: number, active: boolean): () => boolean {
    const requested = this.#requested;
    return () => active && requested > before && this.#started >= requested;
  }
}
