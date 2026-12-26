import type {
  SytuiClipboardItem,
  SytuiClipboardReadFailure,
  SytuiClipboardTarget,
} from "../react/index.ts";

const ESC = "\u001b";
const ST = `${ESC}\\`;
const ENCODER = new TextEncoder();
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

/** The Kitty id alphabet; anything else is stripped by the terminal, so it never goes out. */
const ID = /^[A-Za-z0-9_+.-]+$/u;

const base64 = (text: string): string => Buffer.from(text, "utf8").toString("base64");

/** One read request: `ESC ] 5522 ; type=read[:loc=primary]:id=<id> ; <base64 mime list> ESC \`. */
export function encodeClipboardRead(
  mimeTypes: readonly string[],
  target: SytuiClipboardTarget,
  id: string,
  grant?: Readonly<{ readonly password: string; readonly name: string }>,
): Uint8Array {
  if (!ID.test(id)) throw new RangeError("a clipboard request id uses letters, digits and _+.-");
  if (mimeTypes.length === 0 || mimeTypes.some((mime) => !/^[^\s;]+$/u.test(mime))) {
    throw new RangeError("clipboard MIME types are non-empty words without spaces");
  }
  const location = target === "primary" ? ":loc=primary" : "";
  const list = base64(mimeTypes.join(" "));
  const who = grant === undefined ? "" : `:pw=${base64(grant.password)}:name=${base64(grant.name)}`;
  return ENCODER.encode(`${ESC}]5522;type=read${location}:id=${id}${who};${list}${ST}`);
}

/** The DECRQM query for the paste-events mode, which a terminal answers only when it speaks OSC 5522. */
export const CLIPBOARD_PROTOCOL_QUERY = ENCODER.encode(`${ESC}[?5522$p`);

/** Whether a DECRPM reply payload (`5522;<Ps>`) says the mode exists: Ps 0 and 4 mean it does not. */
export function clipboardProtocolSupported(payload: string): boolean | null {
  const match = /^5522;(\d)$/u.exec(payload);
  if (match === null) return null;
  return match[1] !== "0" && match[1] !== "4";
}

/** A decoded OSC 5522 packet from the terminal. */
export interface ClipboardPacket {
  readonly type: string;
  readonly status: string;
  readonly id: string | null;
  readonly mime: string | null;
  /** Decoded payload; null when the packet carried none. */
  readonly data: Uint8Array | null;
}

/** Strict standard base64: the alphabet only, padded to a multiple of four. */
function decodeBase64(text: string): Uint8Array | null {
  if (text.length % 4 !== 0 || !BASE64.test(text)) return null;
  return Buffer.from(text, "base64");
}

/**
 * Decode the body of an OSC 5522 reply (everything after `5522;`): `metadata[;payload]`, metadata a
 * colon-separated `key=value` list. Null for a packet that is not well formed, such as invalid base64.
 */
export function decodeClipboardPacket(body: string): ClipboardPacket | null {
  const split = body.indexOf(";");
  const metadata = split < 0 ? body : body.slice(0, split);
  const payload = split < 0 ? "" : body.slice(split + 1);
  const fields = new Map<string, string>();
  for (const field of metadata.split(":")) {
    const equals = field.indexOf("=");
    if (equals > 0) fields.set(field.slice(0, equals), field.slice(equals + 1));
  }
  const type = fields.get("type");
  const status = fields.get("status");
  if (type === undefined || status === undefined) return null;
  let mime: string | null = null;
  const rawMime = fields.get("mime");
  if (rawMime !== undefined) {
    const decoded = decodeBase64(rawMime);
    if (decoded === null) return null;
    mime = Buffer.from(decoded).toString("utf8");
  }
  const data = payload === "" ? null : decodeBase64(payload);
  if (payload !== "" && data === null) return null;
  return { type, status, id: fields.get("id") ?? null, mime, data };
}

export interface ClipboardLimits {
  readonly maxBytes: number;
  readonly maxItems: number;
}

export type ClipboardOutcome =
  | Readonly<{ readonly ok: true; readonly items: readonly SytuiClipboardItem[] }>
  | Readonly<{
      readonly ok: false;
      readonly code: SytuiClipboardReadFailure;
      readonly message: string;
    }>;

/** Cause and fix of every clipboard failure code; the error-code reference reads `message` and `remedy` here. */
export const CLIPBOARD_FAILURES = Object.freeze({
  SYTUI_CLIPBOARD_BUSY: {
    message: "the terminal is busy with another clipboard request",
    remedy: "wait for the other clipboard request to finish, then read again",
  },
  SYTUI_CLIPBOARD_DENIED: {
    message: "the terminal or the user refused clipboard access",
    remedy:
      "allow clipboard access for this app in the terminal settings or prompt, or paste with the terminal's paste key",
  },
  SYTUI_CLIPBOARD_EMPTY: {
    message: "the clipboard has none of the requested types",
    remedy: "copy an item of a requested type first, or request more MIME types",
  },
  SYTUI_CLIPBOARD_READ_FAILED: {
    message: "the clipboard read failed",
    remedy:
      "retry the read; if it keeps failing, paste with the terminal's paste key instead of reading the clipboard",
  },
  SYTUI_CLIPBOARD_TIMEOUT: {
    message: "the terminal did not answer the clipboard read in time",
    remedy:
      "the terminal does not answer clipboard reads: enable clipboard read access in its settings, answer its permission prompt, or paste with the terminal's paste key",
  },
  SYTUI_CLIPBOARD_TOO_LARGE: {
    message: "the clipboard data is larger than the read limits",
    remedy: "copy less data, or raise maxBytes or maxItems in the read options",
  },
  SYTUI_CLIPBOARD_UNSUPPORTED: {
    message: "the terminal does not speak the clipboard protocol (OSC 5522)",
    remedy:
      "use a terminal with Kitty clipboard protocol support (Kitty, Ghostty); under Mosh use SSH, or paste with the terminal's paste key",
  },
  SYTUI_CLIPBOARD_WRITE_FAILED: {
    message: "the clipboard write failed",
    remedy:
      "keep the text well formed and at most 1 MiB, and check that the terminal session is still attached; then retry the write",
  },
} satisfies Record<string, { readonly message: string; readonly remedy: string }>);

const STATUS_FAILURES: Readonly<
  Record<string, Extract<keyof typeof CLIPBOARD_FAILURES, SytuiClipboardReadFailure>>
> = {
  EPERM: "SYTUI_CLIPBOARD_DENIED",
  EBUSY: "SYTUI_CLIPBOARD_BUSY",
  ENOSYS: "SYTUI_CLIPBOARD_EMPTY",
};

/**
 * Collects one read reply: `status=OK`, `DATA` chunks per MIME type, then `DONE`. `push` returns the
 * outcome once the reply is complete or fails, and null while more packets are due.
 */
export class ClipboardAssembler {
  readonly #limits: ClipboardLimits;
  readonly #items: { mime: string; chunks: Uint8Array[] }[] = [];
  #bytes = 0;
  #started = false;

  constructor(limits: ClipboardLimits) {
    this.#limits = limits;
  }

  push(packet: ClipboardPacket): ClipboardOutcome | null {
    if (packet.type !== "read") return null;
    // The status comes from the terminal and may name an `Object.prototype` member.
    const code = Object.hasOwn(STATUS_FAILURES, packet.status)
      ? STATUS_FAILURES[packet.status]
      : undefined;
    if (code !== undefined) return { ok: false, code, message: CLIPBOARD_FAILURES[code].message };
    if (packet.status === "OK") {
      this.#started = true;
      return null;
    }
    if (!this.#started) return this.#fail("the terminal sent data before it accepted the request");
    if (packet.status === "DONE") return this.#finish();
    if (packet.status !== "DATA") return this.#fail(`unknown clipboard status ${packet.status}`);
    return this.#add(packet);
  }

  #add(packet: ClipboardPacket): ClipboardOutcome | null {
    if (packet.mime === null) return this.#fail("a clipboard data packet named no MIME type");
    const data = packet.data ?? new Uint8Array(0);
    this.#bytes += data.length;
    if (this.#bytes > this.#limits.maxBytes) {
      return {
        ok: false,
        code: "SYTUI_CLIPBOARD_TOO_LARGE",
        message: `clipboard data is larger than ${this.#limits.maxBytes} bytes`,
      };
    }
    let item = this.#items.at(-1);
    if (item?.mime !== packet.mime) {
      if (this.#items.length >= this.#limits.maxItems) {
        return {
          ok: false,
          code: "SYTUI_CLIPBOARD_TOO_LARGE",
          message: `clipboard holds more than ${this.#limits.maxItems} items`,
        };
      }
      item = { mime: packet.mime, chunks: [] };
      this.#items.push(item);
    }
    item.chunks.push(data);
    return null;
  }

  #finish(): ClipboardOutcome {
    if (this.#items.length === 0) {
      return {
        ok: false,
        code: "SYTUI_CLIPBOARD_EMPTY",
        message: CLIPBOARD_FAILURES.SYTUI_CLIPBOARD_EMPTY.message,
      };
    }
    return {
      ok: true,
      items: this.#items.map(({ mime, chunks }) => ({ mime, bytes: Buffer.concat(chunks) })),
    };
  }

  #fail(message: string): ClipboardOutcome {
    return { ok: false, code: "SYTUI_CLIPBOARD_READ_FAILED", message };
  }
}
