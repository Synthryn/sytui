/**
 * Orders render requests against renderer starts. A renderer that started after a request was
 * admitted has read the state that request announced, so a later render for the same input
 * would produce zero operations.
 */
export class RenderCoverage {
  #requested = 0;
  #started = 0;
  #startedGeometry = "";

  get requested(): number {
    return this.#requested;
  }

  request(): void {
    this.#requested += 1;
  }

  /**
   * A renderer is about to read state: every request admitted so far is now shown, at the
   * terminal size `geometry` names.
   */
  begin(geometry: string): void {
    this.#started = this.#requested;
    this.#startedGeometry = geometry;
  }

  /**
   * Whether, once evaluated, a request admitted after `before` has been shown by a renderer.
   * Without `active` nothing is covered. A `resized` input is covered only by a renderer that
   * read the size `geometry()` names now: a request admitted while the app idled in the read,
   * and drawn before the terminal changed size, shows the old size.
   */
  coveredSince(
    before: number,
    active: boolean,
    resized: boolean,
    geometry: () => string,
  ): () => boolean {
    const requested = this.#requested;
    return () =>
      active &&
      requested > before &&
      this.#started >= requested &&
      (!resized || this.#startedGeometry === geometry());
  }
}
