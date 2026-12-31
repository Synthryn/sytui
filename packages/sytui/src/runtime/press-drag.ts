/** Set while the `onPress` of a release that ends a drag runs. */
let releasedAfterDrag = false;

/**
 * Whether the `onPress` now running ends a drag: the pointer left the cell it pressed, which
 * selects text. A link then does not open its address, as in a browser.
 */
export function pressEndsDrag(): boolean {
  return releasedAfterDrag;
}

/** Runs `press` with what `pressEndsDrag` answers meanwhile. */
export function pressAfter(dragged: boolean, press: () => void): void {
  releasedAfterDrag = dragged;
  try {
    press();
  } finally {
    releasedAfterDrag = false;
  }
}
