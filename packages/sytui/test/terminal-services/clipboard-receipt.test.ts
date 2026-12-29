import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nativeClipboard } from "../../src/terminal-services/clipboard.ts";
import { localClipboardHelper } from "../../src/terminal-services/clipboard-helper.ts";
import { ClipboardReader } from "../../src/terminal-services/clipboard-read.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";

const TMUX = { TMUX: "/tmp/sytui-test/default,1,0" };

function session(environment: Record<string, string>) {
  const written: string[] = [];
  const clipboard = nativeClipboard(
    {
      session: {
        writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
          written.push(Buffer.from(sequence).toString("latin1"));
          return Promise.resolve();
        },
      },
    },
    () => detectEnvironment({ environment }),
    () => Promise.resolve(false),
  );
  return { clipboard, written };
}

describe("clipboard write receipts", () => {
  it("expects a write only where the terminal is known to take it", async () => {
    const kitty = session({ TERM: "xterm-kitty", KITTY_WINDOW_ID: "1" });
    expect(await kitty.clipboard.write("a")).toMatchObject({ acceptance: "expected" });
    for (const environment of [{ KONSOLE_VERSION: "230800" }, { TERM: "xterm" }]) {
      expect(await session(environment).clipboard.write("a")).toMatchObject({
        acceptance: "unconfirmed",
      });
    }
  });

  it("sends tmux the plain form first and then the wrapped one", async () => {
    const { clipboard, written } = session(TMUX);
    await clipboard.write("a");
    expect(written).toEqual(["\x1b]52;c;YQ==\x07\x1bPtmux;\x1b\x1b]52;c;YQ==\x07\x1b\\"]);
  });

  it("fails a write tmux would silently drop", async () => {
    const { clipboard, written } = session(TMUX);
    expect(await clipboard.write("a".repeat(900_000))).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_WRITE_FAILED",
    });
    expect(written).toEqual([]);
  });
});

const read = async (environment: Record<string, string>) => {
  let asked = 0;
  let reader: ClipboardReader | null = null;
  reader = new ClipboardReader({
    send: () => {
      // The terminal answers that it does not know the protocol.
      queueMicrotask(() => reader?.acceptReply({ kind: "csi", command: "y", payload: "?5522;0$" }));
      return Promise.resolve({ written: true });
    },
    environment: () => detectEnvironment({ environment }),
    helper: () => {
      asked += 1;
      return Promise.resolve({ ok: true, items: [] });
    },
  });
  return { receipt: await reader.read({ localHelper: true }), asked };
};

describe("local clipboard helper", () => {
  it("reads with a helper locally and never over SSH", async () => {
    expect(await read({})).toMatchObject({
      receipt: { ok: true, transport: "local-helper" },
      asked: 1,
    });
    expect(await read({ SSH_TTY: "/dev/pts/1" })).toMatchObject({
      receipt: { ok: false, code: "SYTUI_CLIPBOARD_UNSUPPORTED" },
      asked: 0,
    });
  });

  it.skipIf(process.platform === "win32")(
    "asks xclip only for offered types, and stops on size and time",
    async () => {
      const directory = mkdtempSync(join(tmpdir(), "sytui-helper-"));
      try {
        const xclip = join(directory, "xclip");
        writeFileSync(
          xclip,
          '#!/bin/sh\nif [ -n "$HANG" ]; then exec sleep 30; fi\ncase "$5" in TARGETS) printf "TARGETS\\nimage/png\\n";; *) printf 0123456789;; esac\n',
        );
        chmodSync(xclip, 0o755);
        const env = { DISPLAY: ":0", PATH: `${directory}:${process.env.PATH}` };
        const request = {
          mimeTypes: ["image/jpeg", "image/png"],
          target: "clipboard" as const,
          maxBytes: 64,
          maxItems: 4,
          timeoutMs: 5_000,
        };
        const helper = localClipboardHelper(() => env, "linux");
        expect(await helper(request)).toEqual({
          ok: true,
          items: [{ mime: "image/png", bytes: Buffer.from("0123456789") }],
        });
        // An xclip or xsel copy offers only the X11 text names.
        writeFileSync(
          xclip,
          '#!/bin/sh\ncase "$5" in TARGETS) printf "TARGETS\\nUTF8_STRING\\n";; UTF8_STRING) printf held;; esac\n',
        );
        expect(await helper({ ...request, mimeTypes: ["text/plain"] })).toEqual({
          ok: true,
          items: [{ mime: "text/plain", bytes: Buffer.from("held") }],
        });
        writeFileSync(
          xclip,
          '#!/bin/sh\nif [ -n "$HANG" ]; then exec sleep 30; fi\ncase "$5" in TARGETS) printf "TARGETS\\nimage/png\\n";; *) printf 0123456789;; esac\n',
        );
        expect(await helper({ ...request, maxBytes: 4 })).toMatchObject({
          code: "SYTUI_CLIPBOARD_TOO_LARGE",
        });
        const hung = localClipboardHelper(() => ({ ...env, HANG: "1" }), "linux");
        expect(await hung({ ...request, timeoutMs: 100 })).toMatchObject({
          code: "SYTUI_CLIPBOARD_TIMEOUT",
        });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  );
});
