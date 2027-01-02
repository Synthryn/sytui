import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { startTimer } from "../runtime/timers.ts";
import type {
  SytuiClipboard,
  SytuiClipboardReadOptions,
  SytuiClipboardReadReceipt,
  SytuiClipboardTarget,
  SytuiEnvironment,
  SytuiPasteOptions,
  SytuiPasteReceipt,
  SytuiReceivedFile,
} from "../capabilities.ts";
import {
  HELPER_TIMEOUT_MS,
  localClipboardHelper,
  type ClipboardHelper,
} from "./clipboard-helper.ts";
import { processEnvironment } from "../env/env.ts";
import {
  CLIPBOARD_FAILURES,
  CLIPBOARD_PROTOCOL_QUERY,
  ClipboardAssembler,
  clipboardProtocolSupported,
  decodeClipboardPacket,
  encodeClipboardRead,
  type ClipboardOutcome,
} from "./clipboard-protocol.ts";
import { mimeForPath, parsePastedPaths } from "./pasted-paths.ts";
import type { SequenceWriteOutcome } from "./send.ts";
import { passthroughFor, wrapForMultiplexer } from "./sequences.ts";

const DEFAULT_READ_MIME_TYPES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/uri-list",
];
const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_ITEMS = 16;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_PROBE_TIMEOUT_MS = 750;

/** A terminal reply the input parser decoded; the same fields `InputReplyEvent` has. */
export interface TerminalReply {
  readonly kind: string;
  readonly command: string;
  readonly payload: string;
}

export interface ClipboardReaderDeps {
  readonly send: (sequence: Uint8Array) => Promise<SequenceWriteOutcome>;
  readonly environment: () => SytuiEnvironment;
  readonly helper?: ClipboardHelper;
  /** Another program has the terminal, so no reply can arrive. */
  readonly lent?: () => boolean;
  /** The person is at another terminal than the process's own: this machine is not theirs. */
  readonly served?: boolean;
  /** Shown in the terminal's permission prompt. */
  readonly appName?: () => string | undefined;
}

type Failure = Extract<SytuiClipboardReadReceipt, { ok: false }>;

const failure = (code: Failure["code"], message: string): Failure =>
  Object.freeze({ ok: false, code, message });

interface Pending {
  readonly id: string;
  readonly assembler: ClipboardAssembler;
  readonly settle: (outcome: ClipboardOutcome) => void;
}

/**
 * Reads the clipboard with the Kitty clipboard protocol (OSC 5522) through the terminal, and
 * receives its replies from the input stream. One request is in flight at a time, as the protocol
 * asks of a client.
 */
export class ClipboardReader {
  readonly #deps: ClipboardReaderDeps;
  #supported: boolean | null = null;
  #probe: ((supported: boolean) => void) | null = null;
  #pending: Pending | null = null;
  /** The id of an abandoned request whose remaining packets are swallowed until its `DONE`. */
  #draining: string | null = null;
  #queue: Promise<unknown> = Promise.resolve();
  #counter = 0;
  /** One secret per run: a person who answers "Always" is not asked again in this session. */
  readonly #password = randomUUID();
  #listing: ((supported: boolean) => void) | null = null;

  constructor(deps: ClipboardReaderDeps) {
    this.#deps = deps;
  }

  read(options: SytuiClipboardReadOptions = {}): Promise<SytuiClipboardReadReceipt> {
    const run = this.#queue.then(() => this.#read(options));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async receivePaste(text: string, options: SytuiPasteOptions = {}): Promise<SytuiPasteReceipt> {
    // `?? undefined` sends an untyped caller's `null` to the default limit.
    const served = this.#deps.served === true;
    const exists = served ? undefined : existsSync;
    const paths = parsePastedPaths(text, options.maxFiles ?? undefined, exists);
    const files = served ? paths.map(remoteFile) : await Promise.all(paths.map(pathFile));
    // Ordinary text never asks the terminal, which may prompt the user.
    if (files.length === 0 && text.trim() !== "") {
      return Object.freeze({ ok: true, source: "text", files });
    }
    if (files.length > 0 && files.every((file) => file.kind === "path" && file.local)) {
      return Object.freeze({ ok: true, source: "paths", files });
    }
    const receipt = await this.read(options);
    if (receipt.ok) {
      const bytes = receipt.items.map((item): SytuiReceivedFile => ({
        kind: "bytes",
        mime: item.mime,
        bytes: item.bytes,
      }));
      return Object.freeze({ ok: true, source: "clipboard", files: bytes });
    }
    return files.length > 0 ? Object.freeze({ ok: true, source: "paths", files }) : receipt;
  }

  /** Offer one terminal reply; true when it belonged to a clipboard request and is consumed. */
  acceptReply(reply: TerminalReply): boolean {
    if (reply.kind === "csi" && reply.command === "y") {
      const supported = clipboardProtocolSupported(reply.payload);
      if (supported === null || this.#probe === null) return false;
      this.#probe(supported);
      return true;
    }
    if (reply.kind !== "osc" || reply.command !== "5522") return false;
    if (this.#listing !== null) {
      // Any answer to the type listing proves the protocol; DONE or an error ends it.
      const packet = decodeClipboardPacket(reply.payload);
      if (packet !== null && packet.status !== "OK" && packet.status !== "DATA")
        this.#listing(true);
      return true;
    }
    const packet = decodeClipboardPacket(reply.payload);
    const pending = this.#pending;
    if (
      packet !== null &&
      this.#draining !== null &&
      (packet.id ?? this.#draining) === this.#draining
    ) {
      if (packet.status !== "DATA" && packet.status !== "OK") this.#draining = null;
      return true;
    }
    if (pending === null) return false;
    if (packet === null) {
      pending.settle(
        failure("SYTUI_CLIPBOARD_READ_FAILED", "the terminal sent a malformed packet"),
      );
      return true;
    }
    if (packet.id !== null && packet.id !== pending.id) return false;
    const outcome = pending.assembler.push(packet);
    if (outcome !== null) pending.settle(outcome);
    return true;
  }

  async #read(options: SytuiClipboardReadOptions): Promise<SytuiClipboardReadReceipt> {
    const mimeTypes = options.mimeTypes ?? DEFAULT_READ_MIME_TYPES;
    const target = options.target ?? "clipboard";
    if (options.consent !== undefined && !(await options.consent({ mimeTypes, target }))) {
      return failure("SYTUI_CLIPBOARD_DENIED", "the application did not allow a clipboard read");
    }
    const environment = this.#deps.environment();
    // A helper reads the machine the app runs on, which is the user's only without SSH or Mosh.
    const here = this.#deps.served !== true && !environment.ssh.value && !environment.mosh.value;
    const local = options.localHelper === true && here;
    if (environment.mosh.value) {
      return failure("SYTUI_CLIPBOARD_UNSUPPORTED", "Mosh drops clipboard protocol sequences");
    }
    if (this.#deps.lent?.() === true) {
      if (local) return this.#readLocally(mimeTypes, target, options);
      return failure(
        "SYTUI_CLIPBOARD_UNAVAILABLE",
        "the terminal is lent; read the clipboard once withTerminal has settled",
      );
    }
    const wrap = passthroughFor(environment);
    const supported = await this.#support(wrap, options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS);
    if (supported !== true) {
      if (supported !== false) return supported;
      if (local) return this.#readLocally(mimeTypes, target, options);
      return failure(
        "SYTUI_CLIPBOARD_UNSUPPORTED",
        CLIPBOARD_FAILURES.SYTUI_CLIPBOARD_UNSUPPORTED.message,
      );
    }
    const id = `sytui-${(this.#counter += 1).toString(36)}`;
    let request: Uint8Array;
    try {
      request = wrapForMultiplexer(
        encodeClipboardRead(mimeTypes, target, id, {
          password: this.#password,
          name: options.appName ?? this.#deps.appName?.() ?? "Terminal app",
        }),
        wrap,
      );
    } catch (cause: unknown) {
      return failure(
        "SYTUI_CLIPBOARD_READ_FAILED",
        cause instanceof Error ? cause.message : "bad request",
      );
    }
    const outcome = await this.#exchange(id, request, options);
    if (!outcome.ok) return Object.freeze(outcome);
    return Object.freeze({
      ok: true,
      transport: wrap === null ? "osc5522" : `osc5522-${wrap}`,
      items: Object.freeze(outcome.items),
    });
  }

  async #readLocally(
    mimeTypes: readonly string[],
    target: SytuiClipboardTarget,
    options: SytuiClipboardReadOptions,
  ): Promise<SytuiClipboardReadReceipt> {
    const helper = this.#deps.helper ?? localClipboardHelper(processEnvironment);
    const outcome = await helper({
      mimeTypes,
      target,
      maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
      maxItems: options.maxItems ?? DEFAULT_MAX_ITEMS,
      timeoutMs: options.timeoutMs ?? HELPER_TIMEOUT_MS,
    });
    if (!outcome.ok) return Object.freeze(outcome);
    return Object.freeze({
      ok: true,
      transport: "local-helper",
      items: Object.freeze(outcome.items),
    });
  }

  /** Whether the terminal speaks OSC 5522, asked once with DECRQM; a failure receipt when it cannot be asked. */
  async #support(
    wrap: ReturnType<typeof passthroughFor>,
    timeoutMs: number,
  ): Promise<boolean | Failure> {
    if (this.#supported !== null) return this.#supported;
    const answered = new Promise<boolean>((resolve) => {
      this.#probe = resolve;
    });
    const written = await this.#deps.send(wrapForMultiplexer(CLIPBOARD_PROTOCOL_QUERY, wrap));
    if (!written.written) {
      this.#probe = null;
      return failure(
        written.available ? "SYTUI_CLIPBOARD_READ_FAILED" : "SYTUI_CLIPBOARD_UNAVAILABLE",
        written.message,
      );
    }
    const replied = await withTimeout<boolean | null>(answered, timeoutMs, null);
    this.#probe = null;
    let supported = replied ?? false;
    if (!supported) {
      // Kitty before mode 5522 existed answers 0 here and still serves reads. Listing the types needs no permission.
      const listed = new Promise<boolean>((resolve) => {
        this.#listing = resolve;
      });
      const asked = await this.#deps.send(
        wrapForMultiplexer(encodeClipboardRead(["."], "clipboard", "probe"), wrap),
      );
      supported = asked.written && (await withTimeout(listed, timeoutMs, false));
      this.#listing = null;
    }
    // Silence is not an answer: the terminal may be lent to another program, so ask again next time.
    if (supported || replied !== null) this.#supported = supported;
    return supported;
  }

  async #exchange(
    id: string,
    request: Uint8Array,
    options: SytuiClipboardReadOptions,
  ): Promise<ClipboardOutcome> {
    const assembler = new ClipboardAssembler({
      maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
      maxItems: options.maxItems ?? DEFAULT_MAX_ITEMS,
    });
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const done = Promise.withResolvers<ClipboardOutcome>();
    this.#pending = { id, assembler, settle: done.resolve };
    this.#draining = null;
    const written = await this.#deps.send(request);
    const outcome = written.written
      ? await withTimeout<ClipboardOutcome>(
          done.promise,
          timeoutMs,
          failure("SYTUI_CLIPBOARD_TIMEOUT", `the terminal did not answer within ${timeoutMs} ms`),
        )
      : failure(
          written.available ? "SYTUI_CLIPBOARD_READ_FAILED" : "SYTUI_CLIPBOARD_UNAVAILABLE",
          written.message,
        );
    this.#pending = null;
    // An abandoned reply may still be streaming; it is swallowed up to its end.
    const abandoned =
      !outcome.ok &&
      (outcome.code === "SYTUI_CLIPBOARD_TOO_LARGE" || outcome.code === "SYTUI_CLIPBOARD_TIMEOUT");
    this.#draining = abandoned ? id : null;
    return outcome;
  }
}

/** A path on the person's machine, which this process does not look up. */
function remoteFile(path: string): SytuiReceivedFile {
  return Object.freeze({ kind: "path", path, mime: mimeForPath(path), local: false });
}

async function pathFile(path: string): Promise<SytuiReceivedFile> {
  const info = await stat(path).catch(() => null);
  const folder = info?.isDirectory() === true;
  const mime = folder ? "inode/directory" : mimeForPath(path);
  return Object.freeze({ kind: "path", path, mime, local: folder || info?.isFile() === true });
}

/** The promise's value, or `onTimeout` once `ms` have passed. */
export async function withTimeout<Value>(
  promise: Promise<Value>,
  ms: number,
  onTimeout: Value,
): Promise<Value> {
  const expired = Promise.withResolvers<Value>();
  const timer = startTimer(() => expired.resolve(onTimeout), ms, { unref: true });
  try {
    return await Promise.race([promise, expired.promise]);
  } finally {
    timer.cancel();
  }
}

const READERS = new WeakMap<SytuiClipboard, ClipboardReader>();

/** Remember the reader behind a clipboard, so the input path can hand it terminal replies. */
export function registerClipboardReader(clipboard: SytuiClipboard, reader: ClipboardReader): void {
  READERS.set(clipboard, reader);
}

/** Offer a terminal reply to the clipboard of a running app; true when it was a clipboard reply. */
export function acceptClipboardReply(clipboard: SytuiClipboard, reply: TerminalReply): boolean {
  return READERS.get(clipboard)?.acceptReply(reply) ?? false;
}
