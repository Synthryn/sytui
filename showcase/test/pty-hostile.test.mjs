import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { COLUMNS, drewImage, KITTY_ENV, kittyTerminal, launch, ROWS, skip } from "./pty-app.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../scripts/release/owned-temporary-directory.mjs";

// A report that decodes to Ctrl-C (code 3 or `c` with Control) is a legitimate quit, so it is
// turned into another key.
const withoutQuit = (data) =>
  data
    .replaceAll("\u001b[3;", "\u001b[5;")
    .replaceAll("\u001b[3u", "\u001b[5u")
    .replaceAll("\u001b[99;", "\u001b[98;")
    .replaceAll("\u001b[99u", "\u001b[98u");

/**
 * A seeded stream of what a hostile or broken terminal can send: mouse reports with absurd
 * coordinates and buttons, reports and control strings with huge or missing parameters,
 * unterminated pastes, raw bytes, odd Unicode and resizes down to one cell. Returns the next write.
 */
function hostileInput(seed, terminal) {
  let state = seed;
  const random = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (limit) => Math.floor(random() * limit);
  const pick = (values) => values[int(values.length)];
  const number = () =>
    pick([0, 1, 2, 5, 80, 255, 256, 9999, 65_535, 65_536, 2_147_483_647, 4_294_967_296, int(200)]);
  const generators = [
    () =>
      `\u001b[<${pick([0, 1, 2, 3, 4, 8, 16, 32, 35, 64, 65, 66, 67, 128, 129, 255])};${number()};${number()}${pick(["M", "m"])}`,
    () =>
      `\u001b[${number()};${number()}${pick(["R", "t", "~", "u", "H", "A", "B", "C", "D", "Z", "c", "n", "y"])}`,
    () =>
      `\u001b[${Array.from({ length: int(40) }, number).join(";")}${pick(["m", "u", "~", "t"])}`,
    () =>
      `\u001b[200~${"x".repeat(int(3) === 0 ? 200_000 : int(300))}${int(4) === 0 ? "" : "\u001b[201~"}`,
    () => `\u001b_G${"i=1,".repeat(int(50))};${"A".repeat(int(2000))}\u001b\\`,
    () => `\u001b]${number()};${"z".repeat(int(500))}${pick(["\u0007", "\u001b\\", ""])}`,
    () => `\u001bP${"q".repeat(int(500))}${pick(["\u001b\\", ""])}`,
    // Raw bytes, without Ctrl-C: that one is a legitimate quit.
    () =>
      Buffer.from(
        Array.from({ length: 1 + int(40) }, () => int(256)).map((byte) => (byte === 3 ? 4 : byte)),
      ).toString("latin1"),
    () =>
      pick([
        "\u001b",
        "\u001b[",
        "\u001b[<",
        "\u001b[?",
        "\u001b]",
        "\u001bO",
        "\u001b[1;",
        "\u0000",
      ]),
    () =>
      pick(["\u001b[A", "\u001b[B", "\t", "\u001b[Z", "\r", " ", "\u001b[5~"]).repeat(1 + int(30)),
    () =>
      String.fromCodePoint(
        ...Array.from({ length: 1 + int(20) }, () =>
          pick([
            0x1_f600, 0x200d, 0xfe0f, 0x0301, 0x202e, 0xd7ff, 0x10_ffff, 0x1_f1e6, 0x3042, 0xad,
          ]),
        ),
      ),
    () => {
      terminal.resize(
        pick([1, 2, 3, 10, 20, 47, 48, 80, 200, 500]),
        pick([1, 2, 3, 5, 24, 60, 200]),
      );
      return "";
    },
    () => `\u001b[?${number()};${pick([0, 1, 2, 3, 4])}$y`,
    () => `\u001b[<${pick([0, 2])};${1 + int(COLUMNS)};${1 + int(ROWS)}M`.repeat(1 + int(4)),
    () => `\u001b[<${32 + pick([0, 3])};${1 + int(COLUMNS)};${1 + int(ROWS)}M`.repeat(1 + int(60)),
  ];
  return { next: () => withoutQuit(pick(generators)()), pause: () => 5 + int(40) };
}

/**
 * Why the app said it ended, from its log file (`undefined` when it wrote no exit record), and the
 * errors it logged.
 */
function appLog(logFile) {
  const lines = existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n") : [];
  const last = lines.findLast((line) => line.includes('"sytui.app.exit"'));
  return {
    reason: last === undefined ? undefined : JSON.parse(last).reason,
    errors: lines.filter((line) => line.includes('"level":"error"')),
  };
}

for (const seed of [2, 3, 5]) {
  void test(
    `survives hostile terminal input on the kitty route (seed ${String(seed)})`,
    { skip },
    async (t) => {
      const directory = createOwnedDirectory("sytui-hostile-");
      const logFile = join(directory, "app.jsonl");
      try {
        const env = { ...KITTY_ENV, SYTUI_LOG: `info,file=${logFile}` };
        const app = launch(t.signal, env, kittyTerminal());
        const ended = { event: null };
        app.terminal.onExit((event) => {
          ended.event = event;
        });
        // Quiet alone can end between the probe replies and the first page.
        await app.wrote(drewImage);
        await app.settled();
        const input = hostileInput(seed, app.terminal);
        for (let step = 0; step < 300 && ended.event === null; step += 1) {
          const data = input.next();
          if (data !== "") app.terminal.write(data);
          await app.pace(input.pause());
        }
        // No quiet wait: the stream can leave a spinner turning or a stepper held, which never stop
        // drawing. End a control string and a paste it may have left open, so the quit key is read
        // as a key. Random reports can spell Ctrl-C too: that is the user quitting, just as clean.
        app.terminal.write("\u001b\\\u001b[201~");
        if (ended.event === null) app.terminal.resize(COLUMNS, ROWS);
        // A process ended by a signal has exit code 0 here too.
        const { exitCode, signal } = await app.quit();
        assert.deepEqual(
          { exitCode, signal, ...appLog(logFile) },
          { exitCode: 0, signal: 0, reason: "interrupt", errors: [] },
        );
      } finally {
        removeOwnedDirectory(directory);
      }
    },
  );
}

void test(
  "stays up when the mouse is pressed on a screen showing Unicode the runtime measures differently",
  { skip },
  async (t) => {
    const app = launch(t.signal, KITTY_ENV, kittyTerminal());
    const ended = { event: null };
    app.terminal.onExit((event) => {
      ended.event = event;
    });
    await app.wrote(drewImage);
    await app.settled();
    // Typed into the sidebar filter: a digit, a combining accent and an emoji variation selector.
    // The engine lays that out in one cell; the runtime's own rules call it two.
    app.terminal.write("6\u0301\ufe0f");
    await app.settled(0, 200);
    app.terminal.write(
      "\u001b[<0;87;7M\u001b[<0;87;7m\u001b[<0;10;3M\u001b[<32;40;3M\u001b[<0;40;3m",
    );
    await app.settled(0, 300);
    assert.equal(ended.event, null, "the app ended: " + app.output.slice(-800));
    assert.equal((await app.quit()).exitCode, 0);
  },
);
