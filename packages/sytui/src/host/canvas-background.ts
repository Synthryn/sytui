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

const STYLE = /\p{Cc}\[([\d:;]*)m/gu;

function withoutLeadingZeros(code: string): string {
  return code.replace(/^0+/u, "");
}

/** Whether style parameters leave the terminal's own background set. */
function endsOnDefaultBackground(style: string): boolean {
  let unset = false;
  const codes = style.split(";").values();
  for (const written of codes) {
    // `00` is the reset and `049` is `49`.
    const code = withoutLeadingZeros(written);
    if (code === "" || code === "49") unset = true;
    else if (code === "38" || code === "48" || code === "58") {
      if (code === "48") unset = false;
      // The colour's own numbers are not codes.
      const numbers = withoutLeadingZeros(codes.next().value ?? "") === "2" ? 3 : 1;
      for (let number = 0; number < numbers; number += 1) codes.next();
    } else if (/^(?:48:.*|4[0-7]|10[0-7])$/u.test(code)) unset = false;
  }
  return unset;
}

/**
 * `row` with the page's background `canvas` under every cell that names none of its own: a style
 * that goes back to the terminal's background goes back to the page's.
 */
export function onCanvas(row: string, canvas: string): string {
  if (canvas === "") return row;
  return row.replaceAll(STYLE, (style: string, codes: string, at: number) =>
    at + style.length < row.length && endsOnDefaultBackground(codes) ? style + canvas : style,
  );
}
