import { appendFileSync } from "node:fs";
import process from "node:process";

import { loadNodePty } from "./pty/node-pty-test-helper.mjs";

// Stands between tmux and the app and passes everything on, a resize included. On SIGUSR1 it passes
// on only a part of the next frame, `TEARS[n]` of it at the n-th time, and says so in LOG once tmux
// has read that part. On SIGUSR2 it passes on the rest. With LOSE_ANSWER it keeps that answer of
// tmux about its size from the app. With LATE_SIZES the app hears of a resize on SIGUSR2 only, and
// SIGUSR1 is for the app. ANSWERS is how many milliseconds tmux's answers take, "never", or "after input":
// then each comes behind the next key or mouse move. At the end LOG
// says how long the app printed nothing at most, and how long the keys took to show. PRINTS is when the chat
// prints on after such a part: "before" it hears of the new size, which it does not until then, or "after" the
// pane has its size back.
const FRAME = "\u001b[?7l";
const FRAME_END = "\u001b[?7h";
const WHERE = "\u001b[6n";
const ANSWER = /.\[\d+;\d+R/gs;
const SIZE = /.\[8;\d+;\d+t/gs;
const tears = (process.env.TEARS ?? "").split(" ").map(Number);
const late = process.env.LATE_SIZES !== undefined;
const answers = process.env.ANSWERS ?? "0";
const prints = process.env.PRINTS;
const say = (what) => appendFileSync(process.env.LOG, `${what}\n`);

const nodePty = await loadNodePty();
const app = nodePty.spawn(process.execPath, [process.env.APP], {
  cols: process.stdout.columns,
  rows: process.stdout.rows,
  env: process.env,
  name: process.env.TERM,
});
let state = "pass";
let kept = "";
let sizes = 0;
/** The app's own questions for the cursor that tmux has not answered. */
let asked = 0;
let untold = false;
/** The resizes since the last part of a frame, and whether the app hears of one once it has printed. */
let resizes = 0;
let waitsForPrint = false;

/** When the app printed last, and when each key still to be shown came. */
let printed = 0;
let pause = 0;
let pressed = 0;
const waiting = [];
const took = [];

/** The app prints `note 12.` and shows the number of keys as a letter, three times. */
function measure(text) {
  const now = performance.now();
  if (/note \d+\./.test(text)) {
    if (printed > 0) pause = Math.max(pause, now - printed);
    printed = now;
  }
  const shown = [...text.matchAll(/([A-Z])\1\1/g)].at(-1)?.[1];
  if (shown === undefined) return;
  // A frame from before a key still shows an older letter.
  const newest = waiting.findIndex(({ letter }) => letter === shown);
  for (const { at } of waiting.splice(0, newest + 1)) took.push(now - at);
}

function press(keys) {
  for (const _ of keys) {
    pressed += 1;
    waiting.push({ at: performance.now(), letter: String.fromCodePoint(65 + (pressed % 26)) });
  }
}

/** Answers of tmux that wait for input to come first. */
let behind = "";

/** Passes an answer on when its time has come. */
function answer(text) {
  if (answers === "never") return "";
  if (answers === "0") return text;
  if (answers === "after input") {
    // The app starts first: without an answer there it would ask no more.
    if (pressed === 0) return text;
    behind += text;
    return "";
  }
  setTimeout(() => app.write(text), Number(answers));
  return "";
}

function write(text) {
  measure(text);
  asked += text.split(WHERE).length - 1;
  process.stdout.write(text);
  if (!waitsForPrint || !/note \d/.test(text)) return;
  waitsForPrint = false;
  tell();
}

function pass(chunk) {
  if (state === "pass") {
    write(chunk);
    return;
  }
  kept += chunk;
  if (state !== "armed") return;
  const start = kept.indexOf(FRAME);
  if (start < 0) {
    // A mark can come in two parts. Nothing else is held back: the app may wait for an answer to it.
    let part = FRAME.length - 1;
    while (!kept.endsWith(FRAME.slice(0, part))) part -= 1;
    write(kept.slice(0, kept.length - part));
    kept = kept.slice(kept.length - part);
    return;
  }
  const end = kept.indexOf(FRAME_END, start);
  if (end < 0) return;
  // The question goes between two sequences: within one it would break it.
  const cut = kept.indexOf("\u001b", start + Math.floor((end - start) * tears.shift()) + 1);
  state = "asking";
  write(kept.slice(0, cut));
  process.stdout.write(WHERE);
  kept = kept.slice(cut);
}

app.onData(pass);
app.onExit(({ exitCode }) => {
  took.sort((left, right) => left - right);
  const part = (share) => Math.round(took[Math.floor(took.length * share)] ?? 0);
  say(`pause ${Math.round(pause)}`);
  say(`keys ${part(0.5)} ${part(0.95)}`);
  say(`ended ${exitCode}`);
  process.exit(exitCode);
});
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  let input = chunk.replace(ANSWER, (text) => {
    if (asked > 0) {
      asked -= 1;
      return answer(text);
    }
    if (state !== "asking") return text;
    state = "held";
    say("held");
    return "";
  });
  input = input.replace(SIZE, (text) => {
    sizes += 1;
    if (sizes !== Number(process.env.LOSE_ANSWER)) return answer(text);
    say("lost");
    return "";
  });
  if (input === "") return;
  press(input.match(/k/g) ?? []);
  app.write(input);
  // The key that ends the app finds it waiting.
  if (input === "q" || behind === "") return;
  app.write(behind);
  behind = "";
});
function tell() {
  untold = false;
  try {
    app.resize(process.stdout.columns, process.stdout.rows);
  } catch (error) {
    // The app has closed its terminal, and `onExit` comes next: it has to be said how it ended.
    if (!String(error).includes("EBADF")) throw error;
    return;
  }
  say(`told ${process.stdout.columns}x${process.stdout.rows}`);
}
process.stdout.on("resize", () => {
  resizes += 1;
  if (!late) {
    waitsForPrint = prints === "before" && resizes === 1;
    if (!waitsForPrint) tell();
    if (prints === "after" && resizes === 2) app.kill("SIGUSR1");
    return;
  }
  untold = true;
  say(`late ${process.stdout.columns}x${process.stdout.rows}`);
});
process.on("SIGUSR1", () => {
  if (late || prints === "after") app.kill("SIGUSR1");
  if (late) return;
  resizes = 0;
  state = "armed";
});
process.on("SIGUSR2", () => {
  if (untold) {
    tell();
    return;
  }
  if (state !== "held") {
    app.kill("SIGUSR2");
    return;
  }
  state = "pass";
  write(kept);
  kept = "";
});
// The test may have been cut off, and tmux keeps the pane of a program that has ended.
const server = Number(process.env.TMUX.split(",")[1]);
setTimeout(() => {
  app.kill("SIGKILL");
  process.kill(server);
}, Number(process.env.LIMIT_MS)).unref();
say(`pid ${process.pid}`);
