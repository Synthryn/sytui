import { characters, InputPosition, pressedInterrupt } from "./interrupt-search.ts";

/** An app that starts later than this after the one before it gets nothing that was typed for that. */
const KEPT_MS = 1_000;

const ESC = "\u001b";
/**
 * A whole paste, or what the terminal sends by itself: answers, and mouse, focus and size reports.
 * A cursor report of the first row looks like F3 with a modifier, and is taken for the report.
 */
const PASTE_OR_REPORT = new RegExp(
  [
    `(?<paste>${ESC}\\[200~[^]*?${ESC}\\[201~)`,
    `${ESC}\\[M[^]{3}`,
    `${ESC}\\[[<=>?][\\d;:]*[ -/]*[@-~]`,
    `${ESC}\\[[\\d;:]*[ -/]*[IORcnty]`,
    `${ESC}\\][^\u0007${ESC}]*(?:\u0007|${ESC}\\\\)`,
    `${ESC}[PX^_][^${ESC}]*${ESC}\\\\`,
  ].join("|"),
  "gu",
);

let kept: { readonly input: Uint8Array; readonly atMs: number } | null = null;

/** What was typed or pasted in `input`, without what the terminal sent by itself. */
export function typedInput(input: Uint8Array): Uint8Array {
  return Buffer.from(
    characters(input).replace(PASTE_OR_REPORT, (match, paste: string | undefined) => paste ?? ""),
    "latin1",
  );
}

/** Whether a Ctrl+C was pressed in `input`. */
export function holdsInterrupt(input: Uint8Array): boolean {
  return pressedInterrupt(input, new InputPosition().pass(input)) !== null;
}

/** Keep what was typed while an app closed, for the one that follows it in this process. */
export function keepForNextApp(input: Uint8Array): void {
  const typed = typedInput(input);
  kept = typed.byteLength === 0 ? null : { input: typed, atMs: performance.now() };
}

/** What was typed while the app before this one closed, once; null if nothing was. */
export function takeKeptInput(): Uint8Array | null {
  const taken = kept;
  kept = null;
  return taken !== null && performance.now() - taken.atMs <= KEPT_MS ? taken.input : null;
}
