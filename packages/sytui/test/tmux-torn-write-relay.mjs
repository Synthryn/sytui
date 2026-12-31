import { appendFileSync } from "node:fs";
import process from "node:process";

import { loadNodePty } from "./pty/node-pty-test-helper.mjs";

// Stands between tmux and the app and passes everything on, a resize included. On SIGUSR1 it passes
// on only a part of the next frame, `TEARS[n]` of it at the n-th time, and says so in LOG once tmux
// has read that part. On SIGUSR2 it passes on the rest. With LOSE_ANSWER it keeps that answer of
// tmux about its size from the app. With LATE_SIZES the app hears of a resize on SIGUSR2 only, and
// SIGUSR1 is for the app.
const FRAME = "\u001b[?7l";
const FRAME_END = "\u001b[?7h";
const WHERE = "\u001b[6n";
const ANSWER = /.\[\d+;\d+R/gs;
const SIZE = /.\[8;\d+;\d+t/gs;
const tears = (process.env.TEARS ?? "").split(" ").map(Number);
const late = process.env.LATE_SIZES !== undefined;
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

function write(text) {
  asked += text.split(WHERE).length - 1;
  process.stdout.write(text);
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
  say(`ended ${exitCode}`);
  process.exit(exitCode);
});
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  let input = chunk.replace(ANSWER, (answer) => {
    if (asked > 0) {
      asked -= 1;
      return answer;
    }
    if (state !== "asking") return answer;
    state = "held";
    say("held");
    return "";
  });
  input = input.replace(SIZE, (answer) => {
    sizes += 1;
    if (sizes !== Number(process.env.LOSE_ANSWER)) return answer;
    say("lost");
    return "";
  });
  if (input !== "") app.write(input);
});
function tell() {
  untold = false;
  app.resize(process.stdout.columns, process.stdout.rows);
  say(`told ${process.stdout.columns}x${process.stdout.rows}`);
}
process.stdout.on("resize", () => {
  if (!late) {
    tell();
    return;
  }
  untold = true;
  say(`late ${process.stdout.columns}x${process.stdout.rows}`);
});
process.on("SIGUSR1", () => {
  if (late) app.kill("SIGUSR1");
  else state = "armed";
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
