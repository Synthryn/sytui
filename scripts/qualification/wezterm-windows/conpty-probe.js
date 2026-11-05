// Runs inside a WezTerm pane on Windows (a ConPTY program). Replays the SyTUI startup
// probe sequence byte for byte and appends every reply to probe-log.jsonl beside this file.
// Pure Node, no SyTUI code: the native addon has no verified win32 build.
const fs = require("node:fs");
const path = require("node:path");
const out = path.join(__dirname, "probe-log.jsonl");
const log = (event) => fs.appendFileSync(out, JSON.stringify({ t: Date.now(), ...event }) + "\n");
const E = "\x1b";
const ST = E + "\\";
const hex = (b) => Buffer.from(b).toString("hex");
let pending = [];
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on("data", (d) => {
  pending.push(d);
  log({ kind: "input", hex: d.toString("latin1") === "" ? "" : hex(d) });
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function step(name, bytes, waitMs = 1500) {
  pending = [];
  log({ kind: "send", name, hex: hex(Buffer.from(bytes, "latin1")) });
  process.stdout.write(bytes);
  const started = Date.now();
  // Every command is fenced with DA1, so a device-attributes reply ends the wait early.
  while (Date.now() - started < waitMs) {
    await sleep(25);
    const received = Buffer.concat(pending).toString("latin1");
    if (received.includes(`${E}[?`) && received.endsWith("c")) break;
  }
  await sleep(50);
  const got = Buffer.concat(pending);
  log({ kind: "reply", name, hex: hex(got), text: got.toString("latin1") });
}
void (async () => {
  log({
    kind: "start",
    cols: process.stdout.columns,
    rows: process.stdout.rows,
    env: {
      TERM: process.env.TERM,
      TERM_PROGRAM: process.env.TERM_PROGRAM,
      TERM_PROGRAM_VERSION: process.env.TERM_PROGRAM_VERSION,
      COLORTERM: process.env.COLORTERM,
    },
    node: process.version,
  });
  process.stdout.write(`${E}[?1049h${E}[2J${E}[HSYTUI-QUAL-TEXT-MARKER line one\r\n`);
  await step("csi14t", `${E}[14t`, 800);
  await step("csi16t", `${E}[16t`, 800);
  await step("kgp-rgb-query", `${E}_Gi=33,s=1,v=1,a=q,t=d,f=24;AAAA${ST}${E}[c`);
  await step(
    "kgp-rgba-zlib-query",
    `${E}_Gi=34,s=1,v=1,a=q,t=d,f=32,o=z;eNpjYGBgAAAABAAB${ST}${E}[c`,
  );
  await step(
    "static-display",
    `${E}_Ga=T,q=1,f=32,t=d,s=1,v=1,i=35,p=1,x=0,y=0,w=1,h=1,X=1,Y=1,c=1,r=1,C=1,z=-1;AAAAAA==${ST}${E}_Ga=p,i=35,p=2,c=1,r=1,C=1,z=1${ST}${E}[c`,
  );
  await step(
    "static-cleanup",
    `${E}_Ga=d,q=2,i=35,d=I${ST}${E}_Ga=p,i=35,p=3,c=1,r=1,C=1${ST}${E}[c`,
  );
  await step("decrqm-2026", `${E}[?2026$p${E}[c`, 800);
  await step("cpr", `${E}[6n`, 800);
  await step("kitty-keyboard", `${E}[?u${E}[c`, 800);
  await step("da2", `${E}[>c`, 800);
  await step("xtversion", `${E}[>0q${E}[c`, 800);
  await step("osc11", `${E}]11;?${ST}${E}[c`, 800);
  process.stdout.write(`${E}[?1049l`);
  process.stdout.write("PROBE-DONE-MARKER\r\n");
  log({ kind: "done" });
  process.stdin.on("data", (d) => {
    if (d.toString() === "q") process.exit(0);
  });
  setTimeout(() => process.exit(0), 120000);
})();
