import { graphemeBoundaries } from "./controllers/text-input-graphemes.ts";
import { DEFAULT_UNICODE_PROFILE, unicodeProfileCellWidth } from "./core/unicode-profile.ts";
import { startTimer, type Timer } from "./runtime/timers.ts";

/** What a focused text field holds; a masked field's value is never given. */
export interface LinearField {
  readonly value: string;
  readonly masked: boolean;
}

/** The text fields and dialogs of the running app, as linear mode reads them. */
export interface LinearFieldSource {
  /** The field at `node` as it is now, null when `node` takes no text. */
  field(node: bigint): LinearField | null;
  /** The words of the dialog at `node` outside its title and controls. */
  dialogBody(node: bigint): string;
  /** Hears of each Enter in a field, before the application handles it. */
  observeSubmit(listener: (node: bigint, field: LinearField) => void): void;
  /**
   * What the fields that hide their text hold, and after `keepHidden` also what they held then and
   * took since: only to take it out of other text.
   */
  hiddenValues(): readonly string[];
  /** Keeps what those fields hold in place of what was kept before; a console asks at each frame. */
  keepHidden(): void;
  /** Keeps nothing any longer. */
  dropHidden(): void;
}

export interface FieldEchoOutput {
  write(text: string): void;
  /** A terminal shows the line as it is typed; a pipe gets it whole. */
  readonly terminal: boolean;
  /** Whether the terminal can go back to the start of a line and clear it. */
  readonly rewrites: boolean;
  columns(): number;
  /** The field as it is now: keys can arrive faster than frames. */
  field(node: bigint): LinearField | null;
}

interface Field {
  readonly node: bigint;
  readonly name: string;
  readonly value: string;
  readonly masked: boolean;
}

/** How long nothing is said before a line that speech ended is written again. */
const QUIET_MS = 1000;

/** Application text never reaches the terminal as control sequences. */
function printable(text: string): string {
  return text.replace(/[\p{Cc}\u2028\u2029]/gu, " ");
}

function cells(text: string): number {
  const boundaries = graphemeBoundaries(text);
  let width = 0;
  for (let at = 1; at < boundaries.length; at += 1) {
    const grapheme = text.slice(boundaries[at - 1], boundaries[at]);
    width += unicodeProfileCellWidth(grapheme, DEFAULT_UNICODE_PROFILE);
  }
  return width;
}

/**
 * The line of the focused text field, `name: value`, as a shell prompt shows what is typed: every
 * other line ends it first. `draw` writes it again when the value has changed since, else only once
 * nothing has been said for a moment: a screen reader would read it after every line.
 */
export function fieldEcho(output: FieldEchoOutput) {
  let current: Field | null = null;
  /** The value on the line that is open on the terminal; null while no line is open. */
  let shown: string | null = null;
  /** The value a pipe was last given; a masked field's notice counts as given. */
  let sent: string | null = null;
  /** The value on the line that speech ended; null once the line is written again or left. */
  let ended: string | null = null;
  let quiet: Timer | undefined;

  const hold = (): void => {
    quiet?.cancel();
    quiet = undefined;
  };

  const end = (): void => {
    if (shown === null) return;
    output.write("\r\n");
    shown = null;
  };
  const say = (line: string): void => {
    if (shown !== null) ended = shown;
    hold();
    end();
    output.write(`${line}\r\n`);
  };
  const update = (prompt: string, from: string, to: string): void => {
    if (to.startsWith(from)) {
      output.write(to.slice(from.length));
      return;
    }
    const onOneRow = cells(prompt + from) < output.columns();
    const last = from.slice(graphemeBoundaries(from).at(-2) ?? 0);
    if (onOneRow && from === to + last) {
      output.write("\b \b".repeat(cells(last)));
      return;
    }
    output.write(onOneRow && output.rewrites ? "\r\u001b[K" : "\r\n");
    output.write(prompt + to);
  };
  /** `now` writes the line even though its value is the one speech ended. */
  const draw = (now = false): void => {
    if (current === null) return;
    const { name, value, masked } = current;
    if (masked) {
      if (sent === null) say(`${name}: hidden`);
      sent = "";
      return;
    }
    if (!output.terminal) return;
    const prompt = `${name}: `;
    const text = printable(value);
    if (shown === null && ended === text && !now) {
      // Not restarted by later frames: an animating screen commits them without a pause.
      quiet ??= startTimer(() => draw(true), QUIET_MS, { unref: true });
      return;
    }
    hold();
    ended = null;
    if (shown === null) output.write(prompt + text);
    else if (text !== shown) update(prompt, shown, text);
    shown = text;
  };
  const leave = (): void => {
    if (current !== null && !current.masked) {
      const { node, name } = current;
      const value = output.field(node)?.value ?? current.value;
      current = { ...current, value };
      if (output.terminal) {
        // Only what was typed since the line was last on the terminal is shown once more.
        if (printable(value) !== (shown ?? ended)) draw(true);
        end();
      } else if (value !== "" && value !== sent) say(`${name}: ${printable(value)}`);
    }
    hold();
    current = null;
    sent = null;
    ended = null;
  };
  return {
    /** The focused field of a frame; it ends the line of the field focus has left. */
    focus(node: bigint | null, name: string, field: LinearField | null): void {
      const next = node === null || field === null ? null : { node, name, ...field };
      if (current !== null && (current.node !== next?.node || current.masked !== next.masked)) {
        leave();
      }
      current = next;
    },
    /** Enter in a field: its line is complete. */
    submit: (node: bigint, field: LinearField): void => {
      if (current?.node !== node || current.masked || field.masked) return;
      current = { ...current, value: field.value };
      if (output.terminal) {
        draw(true);
        end();
        return;
      }
      say(`${current.name}: ${printable(field.value)}`);
      sent = field.value;
    },
    say,
    draw: (): void => draw(),
    close: leave,
  };
}
