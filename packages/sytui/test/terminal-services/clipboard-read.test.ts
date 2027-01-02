import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  SytuiClipboardItem,
  SytuiClipboardReadReceipt,
  SytuiPasteReceipt,
  SytuiReceivedFile,
} from "../../src/capabilities.ts";
import { detectEnvironment } from "../../src/terminal-services/environment.ts";
import {
  ClipboardReader,
  acceptClipboardReply,
  registerClipboardReader,
  type TerminalReply,
} from "../../src/terminal-services/clipboard-read.ts";
import {
  decodeClipboardPacket,
  encodeClipboardRead,
} from "../../src/terminal-services/clipboard-protocol.ts";
import { parsePastedPaths } from "../../src/terminal-services/pasted-paths.ts";
import { nativeClipboard, UNAVAILABLE_CLIPBOARD } from "../../src/terminal-services/clipboard.ts";

function must<Value>(value: Value | null | undefined): Value {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}

function itemsOf(receipt: SytuiClipboardReadReceipt): readonly SytuiClipboardItem[] {
  if (!receipt.ok) throw new Error(receipt.message);
  return receipt.items;
}

function bytesOf(receipt: SytuiPasteReceipt): Extract<SytuiReceivedFile, { kind: "bytes" }> {
  const file = must(receipt.ok ? receipt.files[0] : null);
  if (file.kind !== "bytes") throw new Error("expected bytes");
  return file;
}

const b64 = (value: string | Uint8Array): string => Buffer.from(value).toString("base64");
const latin1 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5]);

const osc = (id: string, metadata: string, payload = ""): TerminalReply => ({
  kind: "osc",
  command: "5522",
  payload: `type=read:${metadata}:id=${id}${payload === "" ? "" : `;${payload}`}`,
});
const ok = (id: string): TerminalReply => osc(id, "status=OK");
const done = (id: string): TerminalReply => osc(id, "status=DONE");
const data = (id: string, mime: string, chunk: Uint8Array): TerminalReply =>
  osc(id, `status=DATA:mime=${b64(mime)}`, b64(chunk));
const failed = (id: string, status: string): TerminalReply => osc(id, `status=${status}`);
const modeReport = (state: number): TerminalReply => ({
  kind: "csi",
  command: "y",
  payload: `5522;${state}`,
});

interface Terminal {
  readonly reader: ClipboardReader;
  readonly sent: string[];
}

// A terminal that answers the mode query with `mode` (null: silence) and each read with `reply(id)`.
function terminal(
  mode: number | null,
  reply: (id: string) => readonly TerminalReply[],
  variables: Record<string, string> = {},
  appName?: () => string,
): Terminal {
  const sent: string[] = [];
  const reader: ClipboardReader = new ClipboardReader({
    ...(appName === undefined ? {} : { appName }),
    environment: () => detectEnvironment({ environment: variables }),
    send: (sequence) => {
      const text = latin1(sequence);
      sent.push(text);
      if (text.includes("[?5522$p") && mode !== null) {
        queueMicrotask(() => reader.acceptReply(modeReport(mode)));
      }
      const id = /type=read(?::loc=primary)?:id=([^;:]+)/u.exec(text)?.[1];
      // The type listing that probes a terminal without mode 5522 goes unanswered here.
      if (id !== undefined && id !== "probe") {
        queueMicrotask(() => {
          for (const packet of reply(id)) reader.acceptReply(packet);
        });
      }
      return Promise.resolve({ written: true });
    },
  });
  return { reader, sent };
}

const png = (id: string): readonly TerminalReply[] => [
  ok(id),
  data(id, "image/png", PNG.subarray(0, 8)),
  data(id, "image/png", PNG.subarray(8)),
  done(id),
];

// Kitty before mode 5522: the mode query says no, the type listing and the reads are answered.
function listingOnlyTerminal(): Terminal {
  const sent: string[] = [];
  const reader: ClipboardReader = new ClipboardReader({
    environment: () => detectEnvironment({ environment: {} }),
    send: (sequence) => {
      const text = latin1(sequence);
      sent.push(text);
      const id = /:id=([^;:]+)/u.exec(text)?.[1];
      queueMicrotask(() => {
        const replies = id === undefined ? [modeReport(0)] : png(id);
        for (const packet of replies) reader.acceptReply(packet);
      });
      return Promise.resolve({ written: true });
    },
  });
  return { reader, sent };
}

function oversizedThenPng(id: string): readonly TerminalReply[] {
  const big = Buffer.alloc(4096, 7);
  const first = [ok(id), data(id, "image/png", big), data(id, "image/png", big), done(id)];
  return id === "sytui-1" ? first : png(id);
}

describe("OSC 5522 packets", () => {
  it("encodes a read request as the protocol specifies", () => {
    const request = latin1(encodeClipboardRead(["text/plain", "image/png"], "clipboard", "r1"));
    expect(request).toBe(`\u001b]5522;type=read:id=r1;${b64("text/plain image/png")}\u001b\\`);
    expect(latin1(encodeClipboardRead(["image/png"], "primary", "r1"))).toContain(
      "type=read:loc=primary:id=r1;",
    );
  });

  it("decodes the reply packets of the specification", () => {
    expect(decodeClipboardPacket("type=read:status=OK")).toMatchObject({
      status: "OK",
      data: null,
    });
    const packet = decodeClipboardPacket(
      `type=read:status=DATA:mime=${b64("image/png")};${b64(PNG)}`,
    );
    expect(must(packet).mime).toBe("image/png");
    expect(Buffer.from(must(must(packet).data)).equals(PNG)).toBe(true);
    expect(decodeClipboardPacket("type=read:status=EPERM")).toMatchObject({ status: "EPERM" });
  });

  it("rejects a packet whose base64 is invalid or unpadded", () => {
    expect(decodeClipboardPacket("type=read:status=DATA:mime=aW1hZ2UvcG5n;AB*D")).toBeNull();
    expect(decodeClipboardPacket("type=read:status=DATA:mime=aW1hZ2UvcG5n;QUJD\nREVG")).toBeNull();
    expect(decodeClipboardPacket("type=read:status=DATA:mime=aW1hZ2UvcG5n;QUJDRA")).toBeNull();
    expect(decodeClipboardPacket("status=OK")).toBeNull();
  });
});

describe("ClipboardReader.read", () => {
  it("assembles the chunks of one MIME type into one item", async () => {
    const { reader, sent } = terminal(2, png);
    const receipt = await reader.read({ mimeTypes: ["image/png"] });
    expect(receipt).toMatchObject({ ok: true, transport: "osc5522" });
    const items = itemsOf(receipt);
    expect(items.map((item) => item.mime)).toEqual(["image/png"]);
    expect(Buffer.from(must(items[0]).bytes).equals(PNG)).toBe(true);
    expect(sent[0]).toBe("\u001b[?5522$p");
  });

  it("keeps the items of several MIME types apart, in order", async () => {
    const { reader } = terminal(1, (id) => [
      ok(id),
      data(id, "text/plain", Buffer.from("hi")),
      data(id, "image/png", PNG),
      done(id),
    ]);
    const items = itemsOf(await reader.read());
    expect(items.map((item) => item.mime)).toEqual(["text/plain", "image/png"]);
  });

  it("asks the terminal whether it speaks the protocol once, and sends no read when it does not", async () => {
    const refusing = terminal(0, png);
    for (const _ of [1, 2]) {
      expect(await refusing.reader.read()).toMatchObject({
        ok: false,
        code: "SYTUI_CLIPBOARD_UNSUPPORTED",
      });
    }
    // The mode query, then the type listing.
    expect(refusing.sent).toHaveLength(2);
    const silent = terminal(null, png);
    expect(await silent.reader.read({ probeTimeoutMs: 20 })).toMatchObject({
      code: "SYTUI_CLIPBOARD_UNSUPPORTED",
    });
    expect(silent.sent).toHaveLength(2);
    // Silence may only mean the terminal was busy, so the next read asks again.
    await silent.reader.read({ probeTimeoutMs: 20 });
    expect(silent.sent).toHaveLength(4);
    const supporting = terminal(2, png);
    await supporting.reader.read();
    await supporting.reader.read();
    expect(supporting.sent.filter((text) => text.includes("[?5522$p"))).toHaveLength(1);
  });

  it("reads from a terminal that denies the mode but answers a type listing", async () => {
    const { reader, sent } = listingOnlyTerminal();
    expect(await reader.read()).toMatchObject({ ok: true });
    expect(sent).toHaveLength(3);
    expect(sent[2]).toContain(":pw=");
  });

  it.each([
    ["EPERM", "SYTUI_CLIPBOARD_DENIED"],
    ["EBUSY", "SYTUI_CLIPBOARD_BUSY"],
    ["ENOSYS", "SYTUI_CLIPBOARD_EMPTY"],
  ] as const)("maps the terminal's %s to %s", async (status, code) => {
    const { reader } = terminal(2, (id) => [failed(id, status)]);
    expect(await reader.read()).toMatchObject({ ok: false, code });
  });

  it.each(["toString", "__proto__"])("fails cleanly on the status %s", async (status) => {
    const { reader } = terminal(2, (id) => [failed(id, status)]);
    expect(await reader.read()).toMatchObject({ ok: false, code: "SYTUI_CLIPBOARD_READ_FAILED" });
  });

  it("reports an empty clipboard when the reply carries no data", async () => {
    const { reader } = terminal(2, (id) => [ok(id), done(id)]);
    expect(await reader.read()).toMatchObject({ ok: false, code: "SYTUI_CLIPBOARD_EMPTY" });
  });

  it("stops at the byte limit, swallows the rest of that reply, and reads again afterwards", async () => {
    const { reader } = terminal(2, oversizedThenPng);
    expect(await reader.read({ maxBytes: 5000 })).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_TOO_LARGE",
    });
    expect(reader.acceptReply(done("sytui-1"))).toBe(true);
    expect(await reader.read({ maxBytes: 5000 })).toMatchObject({ ok: true });
  });

  it("stops at the item limit", async () => {
    const { reader } = terminal(2, (id) => [
      ok(id),
      data(id, "text/plain", Buffer.from("a")),
      data(id, "image/png", PNG),
      done(id),
    ]);
    expect(await reader.read({ maxItems: 1 })).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_TOO_LARGE",
    });
  });

  it("asks consent before sending anything", async () => {
    const { reader, sent } = terminal(2, png);
    const asked: string[][] = [];
    const receipt = await reader.read({
      consent: (request) => {
        asked.push([...request.mimeTypes]);
        return false;
      },
      mimeTypes: ["image/png"],
    });
    expect(receipt).toMatchObject({ ok: false, code: "SYTUI_CLIPBOARD_DENIED" });
    expect(asked).toEqual([["image/png"]]);
    expect(sent).toEqual([]);
  });

  it("answers each app without a terminal by itself", async () => {
    const answer = Promise.withResolvers<boolean>();
    const asked = UNAVAILABLE_CLIPBOARD.read({ consent: () => answer.promise });
    const order: string[] = [];
    const other = UNAVAILABLE_CLIPBOARD.read().then(() => order.push("other"));
    setImmediate(() => answer.resolve(false));
    await asked.then(() => order.push("asked"));
    await other;
    expect(order).toEqual(["other", "asked"]);
  });

  it("times out when the terminal never answers the read", async () => {
    const { reader } = terminal(2, () => []);
    expect(await reader.read({ timeoutMs: 30 })).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_TIMEOUT",
    });
  });

  it("fails on a malformed packet and on data before the terminal accepted the request", async () => {
    const malformed = terminal(2, (id) => [
      ok(id),
      osc(id, "status=DATA:mime=aW1hZ2UvcG5n", "AB*D"),
    ]);
    expect(await malformed.reader.read()).toMatchObject({ code: "SYTUI_CLIPBOARD_READ_FAILED" });
    const early = terminal(2, (id) => [data(id, "image/png", PNG)]);
    expect(await early.reader.read()).toMatchObject({ code: "SYTUI_CLIPBOARD_READ_FAILED" });
  });

  it("wraps requests for tmux and refuses over Mosh", async () => {
    const tmux = terminal(2, png, { TMUX: "/tmp/t,1,0" });
    const receipt = await tmux.reader.read();
    expect(receipt).toMatchObject({ ok: true, transport: "osc5522-tmux" });
    expect(tmux.sent.length).toBeGreaterThan(0);
    expect(tmux.sent.every((text) => text.startsWith("\u001bPtmux;"))).toBe(true);
    const mosh = terminal(2, png, { MOSH_CONNECTION: "1" });
    expect(await mosh.reader.read()).toMatchObject({ code: "SYTUI_CLIPBOARD_UNSUPPORTED" });
    expect(mosh.sent).toEqual([]);
  });

  it("does not consume replies it did not ask for", () => {
    const { reader } = terminal(2, png);
    expect(reader.acceptReply(ok("stray"))).toBe(false);
    expect(reader.acceptReply({ kind: "osc", command: "52", payload: "c;AAAA" })).toBe(false);
    expect(reader.acceptReply(modeReport(2))).toBe(false);
  });

  it("routes a clipboard's replies to its reader and ignores other clipboards", async () => {
    const { reader } = terminal(2, png);
    const clipboard = nativeClipboard({ session: null }, () =>
      detectEnvironment({ environment: {} }),
    );
    registerClipboardReader(clipboard, reader);
    expect(acceptClipboardReply(clipboard, ok("stray"))).toBe(false);
    const unknown = nativeClipboard({ session: null }, () =>
      detectEnvironment({ environment: {} }),
    );
    expect(acceptClipboardReply(unknown, ok("stray"))).toBe(false);
    expect(await unknown.read()).toMatchObject({ code: "SYTUI_CLIPBOARD_UNAVAILABLE" });
  });
});

describe("ClipboardReader.receivePaste", () => {
  let directory = "";
  let image = "";
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "sytui-paste-"));
    image = join(directory, "my shot.PNG");
    await writeFile(image, PNG);
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("returns dropped local files as paths without asking the terminal", async () => {
    const { reader, sent } = terminal(2, png);
    const receipt = await reader.receivePaste(image.replaceAll(" ", "\\ "));
    expect(receipt).toEqual({
      ok: true,
      source: "paths",
      files: [{ kind: "path", path: image, mime: "image/png", local: true }],
    });
    expect(sent).toEqual([]);
  });

  it("returns a dropped folder as a path, not as old clipboard content", async () => {
    const { reader, sent } = terminal(2, png);
    expect(await reader.receivePaste(directory)).toEqual({
      ok: true,
      source: "paths",
      files: [{ kind: "path", path: directory, mime: "inode/directory", local: true }],
    });
    expect(sent).toEqual([]);
  });

  it("reads the bytes through the clipboard when the dropped path is not on this machine", async () => {
    const { reader } = terminal(2, png);
    const receipt = await reader.receivePaste("/Users/them/Desktop/shot.png");
    expect(receipt).toMatchObject({ ok: true, source: "clipboard" });
    expect(bytesOf(receipt).mime).toBe("image/png");
    expect(Buffer.from(bytesOf(receipt).bytes).equals(PNG)).toBe(true);
  });

  it("falls back to the paths when the terminal cannot deliver the bytes", async () => {
    const { reader } = terminal(0, png);
    expect(await reader.receivePaste("'/Users/them/Desktop/shot.png'")).toEqual({
      ok: true,
      source: "paths",
      files: [
        { kind: "path", path: "/Users/them/Desktop/shot.png", mime: "image/png", local: false },
      ],
    });
  });

  it("reads an empty paste from the clipboard, and reports why when it cannot", async () => {
    expect(await terminal(2, png).reader.receivePaste("")).toMatchObject({
      ok: true,
      source: "clipboard",
    });
    expect(await terminal(0, png).reader.receivePaste("")).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_UNSUPPORTED",
    });
  });

  it("treats other text as text and never touches the terminal", async () => {
    const { reader, sent } = terminal(2, png);
    expect(await reader.receivePaste("hello /tmp world")).toEqual({
      ok: true,
      source: "text",
      files: [],
    });
    expect(sent).toEqual([]);
  });

  it("enforces the size limit on the clipboard fallback", async () => {
    const { reader } = terminal(2, png);
    expect(await reader.receivePaste("", { maxBytes: 4 })).toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_TOO_LARGE",
    });
  });

  it("resolves local paths even without a native terminal", async () => {
    const clipboard = nativeClipboard({ session: null }, () =>
      detectEnvironment({ environment: {} }),
    );
    expect(await clipboard.receivePaste(image.replaceAll(" ", "\\ "))).toMatchObject({
      ok: true,
      source: "paths",
    });
  });
});

describe("parsePastedPaths", () => {
  const S = String.raw;
  it.each<[string, string[]]>([
    ["/tmp/a.png", ["/tmp/a.png"]],
    ["/tmp/a.png ", ["/tmp/a.png"]],
    [S`/tmp/my\ file.png`, ["/tmp/my file.png"]],
    ["'/tmp/my file.png'", ["/tmp/my file.png"]],
    ['"/tmp/my file.png"', ["/tmp/my file.png"]],
    ["/tmp/a.png /tmp/b.png", ["/tmp/a.png", "/tmp/b.png"]],
    ["/tmp/a.png\n/tmp/b.png", ["/tmp/a.png", "/tmp/b.png"]],
    ["/tmp/a.png\r/tmp/b.png", ["/tmp/a.png", "/tmp/b.png"]],
    ["'/tmp/a b.png''/tmp/c d.png'", ["/tmp/a b.png/tmp/c d.png"]],
    [S`'/tmp/it'\''s.png'`, ["/tmp/it's.png"]],
    [`'/tmp/it'"'"'s.png'`, ["/tmp/it's.png"]],
    [S`"/tmp/a\$b.png"`, ["/tmp/a$b.png"]],
    [S`"/tmp/a\"b.png"`, ['/tmp/a"b.png']],
    [S`$'/tmp/a\tb.png'`, []],
    ["/tmp/é日本.png", ["/tmp/é日本.png"]],
    [S`/tmp/a\=b\,c\+d\@e\:f\%g.png`, ["/tmp/a=b,c+d@e:f%g.png"]],
    ["/tmp/my file.png", []],
    ["/tmp/my a.png\n/tmp/my b.png", []],
    ["file:///tmp/a.png", ["/tmp/a.png"]],
    ["file:///tmp/my%20file%23.png", ["/tmp/my file#.png"]],
    ["file://localhost/tmp/a.png", ["/tmp/a.png"]],
    ["file://nas/share/a.png", []],
    ["FILE:///tmp/a.png", ["/tmp/a.png"]],
    ["file:///tmp/a.png\r\nfile:///tmp/b.png\r\n", ["/tmp/a.png", "/tmp/b.png"]],
    ["file:///C:/Users/me/a.png", [S`C:\Users\me\a.png`]],
    [S`C:\Users\me\a.png`, [S`C:\Users\me\a.png`]],
    [S`"C:\Users\me\my file.png"`, [S`C:\Users\me\my file.png`]],
    [S`C:\Users\me\(draft)\a.png`, [S`C:\Users\me\(draft)\a.png`]],
    [S`C:\$Recycle.Bin\a.png`, [S`C:\$Recycle.Bin\a.png`]],
    [S`D:\[2026]\a.png`, [S`D:\[2026]\a.png`]],
    [S`D:\~tmp\a.png`, [S`D:\~tmp\a.png`]],
    [S`D:\#x\!y\&z\{w}\a.png`, [S`D:\#x\!y\&z\{w}\a.png`]],
    [S`"C:\Users\me\(my draft)\a.png"`, [S`C:\Users\me\(my draft)\a.png`]],
    [S`C:\Users\O'Brien\a.png`, [S`C:\Users\O'Brien\a.png`]],
    [S`C:\one\ C:\two`, ["C:\\one\\", S`C:\two`]],
    ["C:/Users/me/a.png", ["C:/Users/me/a.png"]],
    [S`\\nas\share\a.png`, [S`\\nas\share\a.png`]],
    [S`"\\nas\my share\a.png"`, [S`\\nas\my share\a.png`]],
    [S`\\wsl.localhost\Ubuntu\home\me\a.png`, [S`\\wsl.localhost\Ubuntu\home\me\a.png`]],
    [S`\\wsl$\Ubuntu\home\me\a.png`, [S`\\wsl$\Ubuntu\home\me\a.png`]],
    [S`\\?\C:\a.png`, [S`\\?\C:\a.png`]],
    ["/c/Users/me/a.png", ["/c/Users/me/a.png"]],
    ["~/a.png", []],
    ["./a.png", []],
    ["see /tmp/a.png please", []],
    ["/help", ["/help"]],
    ["/model /clear", ["/model", "/clear"]],
    ["// ", ["//"]],
    ["/^a+$/", ["/^a+$/"]],
    ["", []],
    [Array.from({ length: 33 }, (_, index) => `/tmp/${String(index)}`).join(" "), []],
  ])("reads %j", (text, paths) => {
    expect(parsePastedPaths(text)).toEqual(paths);
  });

  it.each(["hello", "relative/path.png", "'/unclosed", "/a/\u0007b.png"])(
    "takes %j for text",
    (text) => {
      expect(parsePastedPaths(text)).toEqual([]);
    },
  );

  it.each<[string, string[]]>([
    ["/tmp/my file.png", ["/tmp/my file.png"]],
    ["/tmp/my a.png\n/tmp/it's (1).txt", ["/tmp/my a.png", "/tmp/it's (1).txt"]],
  ])("reads the existing files of %j", (text, paths) => {
    expect(parsePastedPaths(text, 32, (path) => paths.includes(path))).toEqual(paths);
  });

  it("takes a paste of more paths than the limit for text", () => {
    const text = Array.from({ length: 5 }, (_, index) => `/a/${String(index)}.png`).join("\n");
    expect(parsePastedPaths(text, 4)).toEqual([]);
    expect(parsePastedPaths(text, 5)).toHaveLength(5);
  });
});

describe("clipboard permission prompt", () => {
  it("names the app's window title", async () => {
    const { reader, sent } = terminal(1, png, {}, () => "Notes");
    await reader.read();
    expect(sent.at(-1)).toContain(`:name=${b64("Notes")};`);
  });
});

describe("a clipboard read while the terminal is lent", () => {
  it("says the terminal is away instead of asking it", async () => {
    const sent: Uint8Array[] = [];
    const clipboard = nativeClipboard(
      {
        session: {
          writeTerminalSequence: (sequence: Uint8Array) => {
            sent.push(sequence);
            return Promise.resolve();
          },
        },
        gate: { lent: true, write: (_send, accepted) => Promise.resolve(accepted) },
      },
      () => detectEnvironment({ environment: { KITTY_WINDOW_ID: "1" } }),
    );

    await expect(clipboard.read()).resolves.toMatchObject({
      ok: false,
      code: "SYTUI_CLIPBOARD_UNAVAILABLE",
      message: "the terminal is lent; read the clipboard once withTerminal has settled",
    });
    expect(sent).toEqual([]);
  });
});
