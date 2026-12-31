import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import process from "node:process";

import { loadNodePty } from "./pty/node-pty-test-helper.mjs";

// Stands between tmux and the app and passes everything on, a resize included. On SIGUSR1 it passes
// on only a part of the next frame, `TEARS[n]` of it at the n-th time, and says so in LOG once tmux
// has read that part. On SIGUSR2 it passes on the rest. With LOSE_ANSWER it keeps that answer of
// tmux about its size from the app.
const FRAME = "\u001b[?7l";
const FRAME_END = "\u001b[?7h";
const WHERE = "\u001b[6n";
const ANSWER = /.\[\d+;\d+R/s;
const SIZE = /.\[8;\d+;\d+t/gs;
const tears = process.env.TEARS.split(" ").map(Number);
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

function pass(chunk) {
  if (state === "pass") {
    process.stdout.write(chunk);
    return;
  }
  kept += chunk;
  if (state !== "armed") return;
  const start = kept.indexOf(FRAME);
  if (start < 0) {
    // A mark can come in two parts. Nothing else is held back: the app may wait for an answer to it.
    let part = FRAME.length - 1;
    while (!kept.endsWith(FRAME.slice(0, part))) part -= 1;
    process.stdout.write(kept.slice(0, kept.length - part));
    kept = kept.slice(kept.length - part);
    return;
  }
  const end = kept.indexOf(FRAME_END, start);
  if (end < 0) return;
  // The question goes between two sequences: within one it would break it.
  const cut = kept.indexOf("\u001b", start + Math.floor((end - start) * tears.shift()) + 1);
  state = "asking";
  process.stdout.write(kept.slice(0, cut) + WHERE);
  kept = kept.slice(cut);
}

app.onData(pass);
app.onExit(({ exitCode }) => process.exit(exitCode));
process.stdin.setRawMode(true);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  let input = chunk;
  if (state === "asking" && ANSWER.test(input)) {
    input = input.replace(ANSWER, "");
    state = "held";
    say("held");
  }
  input = input.replace(SIZE, (answer) => {
    sizes += 1;
    if (sizes !== Number(process.env.LOSE_ANSWER)) return answer;
    say("lost");
    return "";
  });
  if (input !== "") app.write(input);
});
process.stdout.on("resize", () => {
  app.resize(process.stdout.columns, process.stdout.rows);
  say(`told ${process.stdout.columns}x${process.stdout.rows}`);
});
process.on("SIGUSR1", () => {
  state = "armed";
});
process.on("SIGUSR2", () => {
  if (state !== "held") {
    app.kill("SIGUSR2");
    return;
  }
  state = "pass";
  process.stdout.write(kept);
  kept = "";
});
// The test may have been cut off, and tmux keeps the pane of a program that has ended.
const server = process.env.TMUX.split(",")[0];
setTimeout(() => {
  app.kill("SIGKILL");
  execFileSync("tmux", ["-S", server, "kill-server"]);
}, Number(process.env.LIMIT_MS)).unref();
say(`pid ${process.pid}`);
