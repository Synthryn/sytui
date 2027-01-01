import { spawn } from "node:child_process";
import type { Environment } from "../env/env.ts";
import { POWERSHELL, windowsProgram } from "../env/windows-program.ts";
import { startTimer } from "../runtime/timers.ts";
import type { SytuiClipboardTarget } from "../capabilities.ts";
import type { ClipboardOutcome } from "./clipboard-protocol.ts";

/** Long enough for a slow selection owner, short enough that a hung helper does not hold a paste. */
export const HELPER_TIMEOUT_MS = 5_000;
/** A listing of clipboard types is a few hundred bytes. */
const MAX_LIST_BYTES = 65_536;

interface ClipboardHelperRequest {
  readonly mimeTypes: readonly string[];
  readonly target: SytuiClipboardTarget;
  readonly maxBytes: number;
  readonly maxItems: number;
  readonly timeoutMs: number;
}

export type ClipboardHelper = (request: ClipboardHelperRequest) => Promise<ClipboardOutcome>;

interface Helper {
  /** Prints the types the clipboard holds, one per line; absent for a helper that reads text only. */
  readonly list?: readonly [string, readonly string[]];
  readonly read: (type: string) => readonly [string, readonly string[]];
}

// shortcut: macOS and Windows read text only; images there need a script per platform.
function helperFor(
  platform: NodeJS.Platform,
  env: Environment,
  target: SytuiClipboardTarget,
): Helper | null {
  const clipboard = target === "clipboard";
  if (platform === "darwin") return clipboard ? { read: () => ["pbpaste", []] } : null;
  if (platform === "win32") {
    const powerShell = windowsProgram(POWERSHELL);
    if (!clipboard || powerShell === null) return null;
    const script =
      "[Console]::OutputEncoding=[Text.Encoding]::UTF8;[Console]::Write((Get-Clipboard -Raw))";
    return { read: () => [powerShell, ["-NoProfile", "-NonInteractive", "-Command", script]] };
  }
  if (env.WAYLAND_DISPLAY) {
    const selection = clipboard ? [] : ["--primary"];
    return {
      list: ["wl-paste", [...selection, "--list-types"]],
      read: (type) => ["wl-paste", [...selection, "--no-newline", "--type", type]],
    };
  }
  if (env.DISPLAY) {
    const selection = ["-selection", target, "-o", "-t"];
    return {
      list: ["xclip", [...selection, "TARGETS"]],
      read: (type) => ["xclip", [...selection, type]],
    };
  }
  return null;
}

type Run = { readonly bytes: Uint8Array } | { readonly failed: "exit" | "size" | "time" };

/** Run one helper without a shell, killing it after `timeoutMs` or past `maxBytes` of output. */
function run(
  [command, args]: readonly [string, readonly string[]],
  env: Environment,
  maxBytes: number,
  timeoutMs: number,
): Promise<Run> {
  const done = Promise.withResolvers<Run>();
  const child = spawn(command, args, {
    env: Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined)),
    stdio: ["ignore", "pipe", "ignore"],
  });
  const chunks: Buffer[] = [];
  let length = 0;
  const stop = (failed: "size" | "time"): void => {
    done.resolve({ failed });
    child.kill("SIGKILL");
    child.stdout.destroy();
  };
  const timer = startTimer(() => stop("time"), timeoutMs, { unref: true });
  child.stdout.on("data", (chunk: Buffer) => {
    length += chunk.length;
    if (length > maxBytes) stop("size");
    else chunks.push(chunk);
  });
  child.once("error", () => done.resolve({ failed: "exit" }));
  child.once("close", (code) =>
    done.resolve(code === 0 ? { bytes: Buffer.concat(chunks) } : { failed: "exit" }),
  );
  return done.promise.finally(() => timer.cancel());
}

function helperFailure(reason: "exit" | "size" | "time"): ClipboardOutcome {
  if (reason === "size") {
    return {
      ok: false,
      code: "SYTUI_CLIPBOARD_TOO_LARGE",
      message: "the clipboard holds more than the read accepts",
    };
  }
  if (reason === "time") {
    return {
      ok: false,
      code: "SYTUI_CLIPBOARD_TIMEOUT",
      message: "the clipboard helper did not answer in time",
    };
  }
  return {
    ok: false,
    code: "SYTUI_CLIPBOARD_READ_FAILED",
    message: "the clipboard helper is missing or failed",
  };
}

/** The names plain text goes by; `xclip` and `xsel` copies are often only the X11 ones. */
const TEXT_TYPES = ["text/plain", "text/plain;charset=utf-8", "UTF8_STRING", "STRING"];

/** A requested type, and the name the clipboard holds it under. */
type Offer = readonly [mime: string, held: string];

/** The types to ask a helper for: those requested that the clipboard says it holds. */
function offered(listing: Uint8Array, requested: readonly string[]): readonly Offer[] {
  const held = new Set(Buffer.from(listing).toString("utf8").split(/\r?\n/u));
  return requested.flatMap((mime) => {
    const name = (mime === "text/plain" ? TEXT_TYPES : [mime]).find((type) => held.has(type));
    return name === undefined ? [] : [[mime, name] as const];
  });
}

/** Read the clipboard of this machine with `wl-paste`, `xclip`, `pbpaste` or PowerShell. */
export function localClipboardHelper(
  environment: () => Environment,
  platform: NodeJS.Platform = process.platform,
): ClipboardHelper {
  return async ({ mimeTypes, target, maxBytes, maxItems, timeoutMs }) => {
    const env = environment();
    const helper = helperFor(platform, env, target);
    if (helper === null) {
      return {
        ok: false,
        code: "SYTUI_CLIPBOARD_UNSUPPORTED",
        message: "no local clipboard helper reads this selection here",
      };
    }
    let types: readonly Offer[] = mimeTypes
      .filter((type) => type === "text/plain")
      .map((type) => [type, type] as const);
    if (helper.list !== undefined) {
      const listing = await run(helper.list, env, MAX_LIST_BYTES, timeoutMs);
      if ("failed" in listing) return helperFailure(listing.failed);
      types = offered(listing.bytes, mimeTypes);
    }
    const items: { mime: string; bytes: Uint8Array }[] = [];
    let total = 0;
    for (const [mime, held] of types.slice(0, maxItems)) {
      const read = await run(helper.read(held), env, maxBytes - total, timeoutMs);
      if ("failed" in read) return helperFailure(read.failed);
      if (read.bytes.length === 0) continue;
      total += read.bytes.length;
      items.push(Object.freeze({ mime, bytes: read.bytes }));
    }
    if (items.length === 0) {
      return {
        ok: false,
        code: "SYTUI_CLIPBOARD_EMPTY",
        message: "the clipboard holds none of the requested types",
      };
    }
    return { ok: true, items };
  };
}
