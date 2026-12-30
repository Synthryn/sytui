const BEGIN_SYNCHRONIZED = "\u001b[?2026h";
const CLEAR_SCREEN = "\u001b[2J";
const HOME = "\u001b[H";
const ESCAPE = "\u001b";
/** Sets a background and nothing else, where the style of a first cell starts with a reset. */
const BACKGROUND = /^\[(?:4[0-8]|10[0-7])(?:;\d+)*m/;

/**
 * The page's own background as the SGR that sets it, or "" for the terminal default. Rows the
 * footer scrolls in or frees take it, so they match the page instead of the terminal's own colour.
 * Only a complete frame (one that opens by clearing the screen) names it, right after the clear;
 * other frames return `undefined`.
 */
export function completeFrameBackground(frame: Uint8Array): string | undefined {
  let text = new TextDecoder().decode(frame.subarray(0, 64));
  if (text.startsWith(BEGIN_SYNCHRONIZED)) text = text.slice(BEGIN_SYNCHRONIZED.length);
  if (!text.startsWith(CLEAR_SCREEN)) return undefined;
  text = text.slice(CLEAR_SCREEN.length);
  if (!text.startsWith(HOME + ESCAPE)) return "";
  const background = BACKGROUND.exec(text.slice(HOME.length + ESCAPE.length));
  return background === null ? "" : ESCAPE + background[0];
}
