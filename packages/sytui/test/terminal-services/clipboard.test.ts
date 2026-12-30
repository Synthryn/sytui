import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tmuxBufferWriter, tmuxSocket } from "../../src/terminal-services/clipboard-tmux.ts";
import { nativeClipboard } from "../../src/terminal-services/clipboard.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";

const STALE = "SYTUI_NAPI_STALE_GENERATION: native terminal control generation is stale";
const SEARCH_PATH = `${process.env.PATH}`;
// Hosts without tmux (minimal CI images) cannot run the real-server cases; they report as skipped.
const TMUX_INSTALLED = spawnSync("tmux", ["-V"], { stdio: "ignore" }).status === 0;
const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");

function session(
  environment: Record<string, string>,
  failures: readonly string[] = [],
  tmuxBuffer: (text: string) => Promise<boolean> = () => Promise.resolve(false),
): {
  readonly clipboard: ReturnType<typeof nativeClipboard>;
  readonly written: string[];
} {
  const written: string[] = [];
  const clipboard = nativeClipboard(
    {
      session: {
        writeTerminalSequence: (sequence: Uint8Array): Promise<void> => {
          const failure = failures[written.length];
          written.push(text(sequence));
          return failure === undefined ? Promise.resolve() : Promise.reject(new Error(failure));
        },
      },
    },
    () => detectEnvironment({ environment }),
    tmuxBuffer,
  );
  return { clipboard, written };
}

describe("nativeClipboard", () => {
  it("writes again when a resize made the first write stale", async () => {
    const { clipboard, written } = session({}, [STALE]);
    expect((await clipboard.write("copied")).ok).toBe(true);
    expect(written).toHaveLength(2);
  });

  it("gives up with a failure receipt when every attempt is stale", async () => {
    const { clipboard, written } = session({}, [STALE, STALE, STALE, STALE]);
    expect(await clipboard.write("copied")).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_WRITE_FAILED",
    });
    expect(written).toHaveLength(3);
  });

  it("does not repeat a write refused for another reason", async () => {
    const { clipboard, written } = session({}, [
      "SYTUI_NAPI_INVALID_STATE: native session is already disposed",
    ]);
    expect(await clipboard.write("copied")).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_WRITE_FAILED",
    });
    expect(written).toHaveLength(1);
  });

  it("reports unavailable without a native session", async () => {
    const clipboard = nativeClipboard({ session: null }, () =>
      detectEnvironment({ environment: {} }),
    );
    expect(await clipboard.write("x")).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_UNAVAILABLE",
    });
  });

  it("rejects text over the bound or with a lone surrogate without writing", async () => {
    const { clipboard, written } = session({});
    expect(await clipboard.write("a".repeat(1_048_577))).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_WRITE_FAILED",
    });
    expect(await clipboard.write("\ud800")).toMatchObject({ ok: false });
    expect(written).toEqual([]);
  });

  describe("route", () => {
    it("writes bare OSC 52 on a direct terminal", async () => {
      const { clipboard, written } = session({ TERM_PROGRAM: "ghostty" });
      expect(await clipboard.write("hi")).toEqual({
        ok: true,
        transport: "osc52",
        acceptance: "expected",
      });
      expect(written).toEqual(["\x1b]52;c;aGk=\x07"]);
    });

    it("wraps for tmux with doubled escapes", async () => {
      const { clipboard, written } = session({ TMUX: "/tmp/tmux-1/default,1,0" });
      expect(await clipboard.write("hi")).toMatchObject({ ok: true, transport: "osc52-tmux" });
      expect(written).toEqual(["\x1b]52;c;aGk=\x07\x1bPtmux;\x1b\x1b]52;c;aGk=\x07\x1b\\"]);
    });

    it("writes through the tmux buffer inside tmux and sends no passthrough", async () => {
      const texts: string[] = [];
      const { clipboard, written } = session({ TMUX: "/tmp/tmux-1/default,1,0" }, [], (offered) => {
        texts.push(offered);
        return Promise.resolve(true);
      });
      expect(await clipboard.write("hi")).toEqual({
        ok: true,
        transport: "tmux-buffer",
        acceptance: "unconfirmed",
      });
      expect(texts).toEqual(["hi"]);
      expect(written).toEqual([]);
    });

    it("leaves the primary selection to the passthrough inside tmux", async () => {
      const { clipboard, written } = session({ TMUX: "/tmp/t,1,0" }, [], () =>
        Promise.resolve(true),
      );
      expect(await clipboard.write("hi", { target: "primary" })).toMatchObject({
        transport: "osc52-tmux",
      });
      expect(written).toHaveLength(1);
    });

    it("does not offer text that cannot be encoded to the tmux buffer", async () => {
      const texts: string[] = [];
      const { clipboard } = session({ TMUX: "/tmp/t,1,0" }, [], (offered) => {
        texts.push(offered);
        return Promise.resolve(true);
      });
      expect(await clipboard.write("\ud800")).toMatchObject({ ok: false });
      expect(texts).toEqual([]);
    });

    it("wraps for screen in a plain DCS", async () => {
      const { clipboard, written } = session({ STY: "1.pts-0" });
      expect(await clipboard.write("hi")).toMatchObject({ ok: true, transport: "osc52-screen" });
      expect(written).toEqual(["\x1bP\x1b]52;c;aGk=\x07\x1b\\"]);
    });

    it("never wraps under Mosh, which drops the sequence either way", async () => {
      const { clipboard, written } = session({ TMUX: "x", MOSH_CONNECTION: "1" });
      expect(await clipboard.write("hi")).toMatchObject({ transport: "osc52" });
      expect(written).toEqual(["\x1b]52;c;aGk=\x07"]);
    });

    it("fills the primary selection when asked", async () => {
      const { clipboard, written } = session({});
      await clipboard.write("hi", { target: "primary" });
      expect(written).toEqual(["\x1b]52;p;aGk=\x07"]);
    });

    it("keeps terminal controls inside the base64 payload", async () => {
      const { clipboard, written } = session({});
      await clipboard.write("a\x1b]52;c;?\x07");
      expect(written).toHaveLength(1);
      expect(written[0]?.startsWith("\x1b]52;c;")).toBe(true);
      expect(written[0]?.slice(7, -1)).toMatch(/^[A-Za-z0-9+/=]+$/u);
      expect(written[0]?.endsWith("\x07")).toBe(true);
    });
  });
});

describe("tmux socket", () => {
  it.each([
    ["/tmp/tmux-501/default,123,0", "/tmp/tmux-501/default"],
    ["/tmp/a,b/sock,9,12", "/tmp/a,b/sock"],
    ["/tmp/t", null],
    ["", null],
    [undefined, null],
  ])("reads the socket of %s", (value, socket) => {
    expect(tmuxSocket(value)).toBe(socket);
  });
});

describe("tmux buffer write without a tmux that takes the text", () => {
  const received: NodeJS.Signals[] = [];
  const receive = (signal: NodeJS.Signals): void => void received.push(signal);
  afterEach(() => {
    process.off("SIGPIPE", receive);
    received.length = 0;
  });

  it.each([
    ["is missing", "no-such-tmux-binary"],
    ["stops before it reads the text", "false"],
  ])("falls back without a signal that ends the app when tmux %s", async (_, binary) => {
    const environment = { TMUX: "/nonexistent/sock,1,0", PATH: SEARCH_PATH };
    process.on("SIGPIPE", receive);
    // More than a pipe holds.
    expect(await tmuxBufferWriter(() => environment, binary)("x".repeat(4_000_000))).toBe(false);
    // Signals arrive in order, so one raised earlier has been received by then.
    const last = once(process, "SIGWINCH");
    process.kill(process.pid, "SIGWINCH");
    await last;
    expect(received).toEqual([]);
  });
});

describe.runIf(TMUX_INSTALLED)("tmux buffer write against a real tmux server", () => {
  const roots: string[] = [];
  afterEach(() => {
    vi.useRealTimers();
    for (const root of roots.splice(0)) {
      try {
        execFileSync("tmux", ["-S", join(root, "sock"), "kill-server"], { stdio: "ignore" });
      } catch {
        // The server is already gone.
      }
      rmSync(root, { recursive: true, force: true });
    }
  });

  function server(): { readonly socket: string; readonly environment: Record<string, string> } {
    const root = mkdtempSync(join(tmpdir(), "sytui-tmux-"));
    roots.push(root);
    const socket = join(root, "sock");
    execFileSync("tmux", ["-S", socket, "-f", "/dev/null", "new-session", "-d", "-s", "t"], {
      env: { PATH: SEARCH_PATH, TMUX_TMPDIR: root },
      stdio: "ignore",
    });
    return {
      socket,
      environment: { TMUX: `${socket},1,0`, PATH: SEARCH_PATH, TMUX_TMPDIR: root },
    };
  }

  it("fills the buffer of the server named by TMUX and reports tmux-buffer", async () => {
    const { socket, environment } = server();
    // A loaded host may take longer than the writer's kill deadline; only the test limit ends this.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const clipboard = nativeClipboard(
      { session: null },
      () => detectEnvironment({ environment }),
      tmuxBufferWriter(() => environment),
    );
    expect(await clipboard.write("héllo\nworld")).toMatchObject({
      ok: true,
      transport: "tmux-buffer",
    });
    expect(execFileSync("tmux", ["-S", socket, "show-buffer"], { encoding: "utf8" })).toBe(
      "héllo\nworld",
    );
  });

  it("falls back to the passthrough when the tmux binary is unavailable", async () => {
    const { environment } = server();
    const written: string[] = [];
    const clipboard = nativeClipboard(
      {
        session: {
          writeTerminalSequence: (bytes) => (written.push(text(bytes)), Promise.resolve()),
        },
      },
      () => detectEnvironment({ environment }),
      tmuxBufferWriter(() => environment, join(tmpdir(), "no-such-tmux-binary")),
    );
    expect(await clipboard.write("hi")).toMatchObject({ ok: true, transport: "osc52-tmux" });
    expect(written).toHaveLength(1);
  });

  it("falls back when the server socket is gone", async () => {
    const environment = { TMUX: "/nonexistent/sock,1,0", PATH: SEARCH_PATH };
    const writer = tmuxBufferWriter(() => environment);
    expect(await writer("hi")).toBe(false);
  });
});
