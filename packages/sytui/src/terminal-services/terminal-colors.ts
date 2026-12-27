import type {
  SytuiEnvironment,
  SytuiTerminalColors,
  SytuiTerminalColorsRead,
} from "../capabilities.ts";
import type { TerminalReplyRecord } from "../react/index.ts";
import { withTimeout } from "./clipboard-read.ts";
import { writeSequence, type SequenceSessionSource } from "./send.ts";

const ANSWER_TIMEOUT_MS = 750;
const PALETTE_SIZE = 16;
/** Palette entries 16 to 255, used in turn to mark where the answers to one question start. */
const MARKERS = 240;
const INDEX = /^\d{1,3}$/u;
const COLOR = /^(rgba?):([\da-f/]+)$/iu;
const CHANNEL = /^[\da-f]{1,4}$/iu;

const ACCEPTORS = new WeakMap<SytuiTerminalColorsRead, (reply: TerminalReplyRecord) => void>();

/** Without a physical native terminal nothing can answer. */
export const UNAVAILABLE_TERMINAL_COLORS: SytuiTerminalColorsRead = () => Promise.resolve(null);

/** `rgb:` or `rgba:` with 1 to 4 hex digits a channel, as `#rrggbb`; alpha is dropped. */
function hexColor(spec: string): string | null {
  const [, scheme = "", values = ""] = COLOR.exec(spec) ?? [];
  const channels = values.split("/");
  if (channels.length !== (scheme.length === 4 ? 4 : 3)) return null;
  if (!channels.every((digits) => CHANNEL.test(digits))) return null;
  const bytes = channels.slice(0, 3).map((digits) =>
    Math.round((Number.parseInt(digits, 16) * 255) / (16 ** digits.length - 1))
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${bytes.join("")}`;
}

/** The answers to one question, as they arrive. */
class Question {
  readonly complete = Promise.withResolvers<undefined>();
  readonly #marker: number;
  #marked = false;
  #foreground: string | null = null;
  #background: string | null = null;
  readonly #palette = new Map<number, string>();

  constructor(marker: number) {
    this.#marker = marker;
  }

  /** The marker goes first: a terminal answers in order, so earlier palette answers precede it. */
  query(): Uint8Array {
    let query = `\x1b]4;${this.#marker};?\x1b\\\x1b]10;?\x1b\\\x1b]11;?\x1b\\`;
    for (let index = 0; index < PALETTE_SIZE; index += 1) query += `\x1b]4;${index};?\x1b\\`;
    return new TextEncoder().encode(query);
  }

  accept({ command, payload }: TerminalReplyRecord): void {
    if (command === "10") this.#foreground = hexColor(payload) ?? this.#foreground;
    else if (command === "11") this.#background = hexColor(payload) ?? this.#background;
    else this.#acceptPalette(payload.split(";"));
    const colorsDone = this.#foreground !== null && this.#background !== null;
    if (colorsDone && this.#palette.size === PALETTE_SIZE) {
      this.complete.resolve(undefined);
    }
  }

  /** `index;colour` pairs. Entries count only after the marker, so none is from before. */
  #acceptPalette(fields: readonly string[]): void {
    for (let at = 0; at + 1 < fields.length; at += 2) {
      const field = fields[at] ?? "";
      if (!INDEX.test(field)) continue;
      const index = Number(field);
      if (index === this.#marker) {
        this.#marked = true;
        // This question's own default colours follow the marker; any held now are older.
        this.#foreground = null;
        this.#background = null;
      } else if (this.#marked && index < PALETTE_SIZE) {
        const color = hexColor(fields[at + 1] ?? "");
        if (color !== null) this.#palette.set(index, color);
      }
    }
  }

  colors(): SytuiTerminalColors | null {
    const foreground = this.#foreground;
    const background = this.#background;
    if (foreground === null && background === null && this.#palette.size === 0) return null;
    const palette =
      this.#palette.size === PALETTE_SIZE
        ? Object.freeze(
            Array.from({ length: PALETTE_SIZE }, (_, index) => this.#palette.get(index) ?? ""),
          )
        : null;
    return Object.freeze({ foreground, background, palette });
  }
}

export function nativeTerminalColors(
  bridge: SequenceSessionSource,
  environment: () => SytuiEnvironment,
): SytuiTerminalColorsRead {
  let asked = 0;
  let current: Question | null = null;
  let pending: Promise<SytuiTerminalColors | null> | null = null;

  const ask = async (question: Question): Promise<SytuiTerminalColors | null> => {
    // Never wrapped for tmux, which answers for its pane.
    const written = await writeSequence(bridge, question.query());
    if (written.written) {
      await withTimeout(question.complete.promise, ANSWER_TIMEOUT_MS, undefined);
    }
    current = null;
    pending = null;
    return written.written ? question.colors() : null;
  };
  const read: SytuiTerminalColorsRead = () => {
    const { mosh, multiplexer } = environment();
    if (mosh.value || multiplexer.value === "screen") return Promise.resolve(null);
    if (pending === null) {
      current = new Question(16 + (asked % MARKERS));
      asked += 1;
      pending = ask(current);
    }
    return pending;
  };
  ACCEPTORS.set(read, (reply) => {
    current?.accept(reply);
  });
  return read;
}

/**
 * Offer a terminal reply to the colour question of a running app; true when it is a colour answer.
 * Answers with no question out are taken too, so a late one never reaches the input handlers.
 */
export function acceptTerminalColorsReply(
  read: SytuiTerminalColorsRead,
  reply: TerminalReplyRecord,
): boolean {
  const { kind, command } = reply;
  if (kind !== "osc" || (command !== "4" && command !== "10" && command !== "11")) return false;
  const accept = ACCEPTORS.get(read);
  accept?.(reply);
  return accept !== undefined;
}
