import type {
  SytuiClipboardTarget,
  SytuiEnvironment,
  SytuiNotificationRoute,
  SytuiTerminalName,
  SytuiNotificationUrgency,
} from "../react/index.ts";

const ESC = "\u001b";
const BEL = "\u0007";
const ST = `${ESC}\\`;
const ENCODER = new TextEncoder();

/** Largest UTF-8 clipboard text one OSC 52 write carries. */
const MAX_CLIPBOARD_BYTES = 1_048_576;
/** Longest notification title and body, in UTF-16 code units. */
export const MAX_NOTIFICATION_TITLE = 256;
export const MAX_NOTIFICATION_BODY = 4096;
/** Longest terminal title, in UTF-16 code units after control characters are removed. */
export const MAX_TERMINAL_TITLE = 256;
/** GNU screen buffers one DCS string in 768 bytes; each chunk of a longer sequence gets its own envelope. */
export const SCREEN_DCS_CHUNK_BYTES = 512;

export type PassthroughWrap = "screen" | "tmux";

/**
 * The passthrough a multiplexer needs for a sequence it would otherwise swallow. Mosh drops the
 * sequence either way, so it is never wrapped.
 */
export function passthroughFor(environment: SytuiEnvironment): PassthroughWrap | null {
  if (environment.mosh.value) return null;
  const multiplexer = environment.multiplexer.value;
  return multiplexer === "tmux" || multiplexer === "screen" ? multiplexer : null;
}

const URGENCY_CODE: Readonly<Record<SytuiNotificationUrgency, number>> = {
  low: 0,
  normal: 1,
  critical: 2,
};

/** One OSC 52 write: `ESC ] 52 ; <target> ; <base64> BEL`, `c` for the clipboard and `p` for the primary selection. */
export function encodeOsc52Write(text: string, target: SytuiClipboardTarget): Uint8Array {
  const bytes = ENCODER.encode(text);
  if (!text.isWellFormed() || bytes.length > MAX_CLIPBOARD_BYTES) {
    throw new RangeError(
      `clipboard text must be well-formed and at most ${MAX_CLIPBOARD_BYTES} bytes`,
    );
  }
  const selection = target === "primary" ? "p" : "c";
  return ENCODER.encode(`${ESC}]52;${selection};${Buffer.from(bytes).toString("base64")}${BEL}`);
}

/** GNU screen may read other bytes as the end of its own string, so only printable ASCII passes. */
export function screenSafe(text: string, keep = ""): string {
  return text.replace(/[^\x20-\x7e]/gu, (character) =>
    keep.includes(character) ? character : "?",
  );
}

/** Control characters would end or corrupt the sequence they are embedded in; they become spaces. */
function plain(text: string): string {
  let output = "";
  let control = false;
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    const isControl = code < 0x20 || (code >= 0x7f && code <= 0x9f);
    if (!isControl) output += character;
    else if (!control) output += " ";
    control = isControl;
  }
  return output.replace(INVISIBLE, "").trim();
}

/** The identifier characters the Kitty notification protocol allows. */
function identifier(id: string): string {
  return id.replaceAll(/[^A-Za-z0-9_+.-]/gu, "-");
}

/** Kitty takes at most this much payload, before encoding, in one chunk. */
const KITTY_PAYLOAD_BYTES = 2048;

function kittyPayloads(text: string): string[] {
  const parts: string[] = [];
  let part = "";
  let bytes = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character);
    if (bytes + size > KITTY_PAYLOAD_BYTES) {
      parts.push(part);
      part = "";
      bytes = 0;
    }
    part += character;
    bytes += size;
  }
  parts.push(part);
  return parts;
}

export interface NotificationFields {
  readonly title: string;
  readonly body: string;
  readonly urgency: SytuiNotificationUrgency;
  /** Show it even while the terminal window has the focus. */
  readonly always?: boolean;
  readonly id: string;
  /** Only the Kitty protocol carries it. */
  readonly appName?: string | undefined;
}

/**
 * One desktop notification for `route`:
 * - `osc99`: the Kitty protocol, a title chunk then a body chunk (`d=0` then `d=1`), with the urgency;
 * - `osc9`: `ESC ] 9 ; <title>: <body> BEL`, one message without an urgency;
 * - `osc777`: `ESC ] 777 ; notify ; <title> ; <body> BEL`, where a `;` in the title would split the field.
 */
export function encodeNotification(
  route: Exclude<SytuiNotificationRoute, "bell">,
  fields: NotificationFields,
  /** Ends a Kitty chunk. Inside screen's envelope the ST would end the envelope, so BEL. */
  end: string = ST,
  /** Sends Kitty payloads as base64, which keeps any text whole through GNU screen. */
  base64 = false,
): Uint8Array {
  const title = plain(fields.title);
  const body = plain(fields.body);
  if (route === "osc99") {
    const id = identifier(fields.id);
    const chunks = [
      ...kittyPayloads(title).map((text) => ({ text, part: "" })),
      ...(body === "" ? [] : kittyPayloads(body).map((text) => ({ text, part: ":p=body" }))),
    ];
    const application =
      fields.appName === undefined ? "" : `:f=${Buffer.from(fields.appName).toString("base64")}`;
    const occasion = fields.always ? "" : ":o=unfocused";
    const head = `:u=${URGENCY_CODE[fields.urgency]}${occasion}${application}`;
    return ENCODER.encode(
      chunks
        .map(({ text, part }, index) => {
          const done = index < chunks.length - 1 ? ":d=0" : index > 0 ? ":d=1" : "";
          const metadata = `i=${id}${done}${index === 0 ? head : ""}${part}${base64 ? ":e=1" : ""}`;
          const payload = base64 ? Buffer.from(text).toString("base64") : text;
          return `${ESC}]99;${metadata};${payload}${end}`;
        })
        .join(""),
    );
  }
  if (route === "osc9") {
    const message = body === "" ? title : `${title}: ${body}`;
    // ConEmu-style terminals read a leading digit as a subcommand, `4` as progress.
    return ENCODER.encode(`${ESC}]9;${/^\d/u.test(message) ? " " : ""}${message}${BEL}`);
  }
  return ENCODER.encode(`${ESC}]777;notify;${title.replaceAll(";", ",")};${body}${BEL}`);
}

/**
 * Wrap a sequence so the multiplexer forwards it to the outer terminal:
 * - `tmux`: `ESC P tmux ; <sequence with every ESC doubled> ESC \`, forwarded only with `allow-passthrough`;
 * - `screen`: `ESC P <sequence> ESC \`, split into one envelope per {@link SCREEN_DCS_CHUNK_BYTES}.
 */
export function wrapForMultiplexer(sequence: Uint8Array, wrap: PassthroughWrap | null): Uint8Array {
  if (wrap === null) return sequence;
  if (wrap === "tmux") {
    const inner = Buffer.from(sequence)
      .toString("latin1")
      .replaceAll(ESC, ESC + ESC);
    return Buffer.concat([
      Buffer.from(`${ESC}Ptmux;`),
      Buffer.from(inner, "latin1"),
      Buffer.from(ST),
    ]);
  }
  const parts: Buffer[] = [];
  for (let start = 0; start < sequence.length; start += SCREEN_DCS_CHUNK_BYTES) {
    parts.push(
      Buffer.from(`${ESC}P`),
      Buffer.from(sequence.subarray(start, start + SCREEN_DCS_CHUNK_BYTES)),
      Buffer.from(ST),
    );
  }
  return Buffer.concat(parts);
}

/** Save the terminal's window title on its title stack (xterm `CSI 22 ; 2 t`). */
export const PUSH_TERMINAL_TITLE = ENCODER.encode(`${ESC}[22;2t`);
/**
 * Restore the title saved by {@link PUSH_TERMINAL_TITLE} (xterm `CSI 23 ; 2 t`). Terminals without
 * a title stack are first given an empty title, which returns their own; WezTerm needs its name.
 */
export function encodeTitleRestore(terminal: SytuiTerminalName | undefined): Uint8Array {
  const fallback = terminal === "wezterm" ? "wezterm" : "";
  return ENCODER.encode(`${ESC}]2;${fallback}${BEL}${ESC}[23;2t`);
}

/** C0, DEL and C1 controls; ESC and BEL among them would end or open a sequence. */
const TITLE_CONTROLS = /\p{Cc}/gu;

/**
 * Bidi controls and other characters that draw nothing, which can reorder or hide text. Kept: ZWNJ,
 * which spelling needs, and the joiner and tags that hold one emoji together.
 */
const INVISIBLE =
  /(?!\u200c)(?!(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d(?=\p{Extended_Pictographic}))(?!(?<=\u{1f3f4}[\u{e0020}-\u{e007e}]*)[\u{e0020}-\u{e007f}])\p{Cf}/gu;

/** The title text with control and invisible characters removed. */
export function sanitizeTerminalTitle(title: string): string {
  return title.replace(TITLE_CONTROLS, "").replace(INVISIBLE, "");
}

/** `ESC ] 2 ; <title> BEL`; the caller passes a sanitized title. A multiplexer reads this itself, so it is never wrapped. */
export function encodeTerminalTitle(title: string): Uint8Array {
  return ENCODER.encode(`${ESC}]2;${title}${BEL}`);
}
