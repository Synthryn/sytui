import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createProbeResponder } from "../src/testing-kitty-responder.ts";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const CHILD = fileURLToPath(new URL("./typeahead-pty-child.mjs", import.meta.url));
const BUSY_CHILD = fileURLToPath(new URL("./busy-exit-pty-child.mjs", import.meta.url));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const ESCAPE = "\u001b";
/** How long the answering terminal takes over each answer, as over a slow link. */
const ANSWER_MS = 40;

/** The questions a start asks and what a terminal that knows them all says. */
const ANSWERS = [
  [
    String.raw`\](1[01]);\?(?:\u0007|\u001b\\)`,
    ([, code]) => `]${code};rgb:1010/2020/3030\u001b\\`,
  ],
  [String.raw`\[>0?q`, () => "P>|kitty(0.51.1)\u001b\\"],
  [String.raw`\[c`, () => "[?62;22c"],
  [String.raw`\[5n`, () => "[0n"],
  [String.raw`\[6n`, () => "[3;3R"],
  [String.raw`\[\?u`, () => "[?0u"],
  [String.raw`\[\?(\d+)\$p`, ([, mode]) => `[?${mode};2$y`],
  [String.raw`\[14t`, () => "[4;480;600t"],
  [String.raw`\[16t`, () => "[6;20;10t"],
  [
    String.raw`_G[^;\u001b]*a=q[^;\u001b]*;[^\u001b]*\u001b\\`,
    ([query]) => `_Gi=${/i=(\d+)/u.exec(query)?.[1]};OK\u001b\\`,
  ],
].map(([pattern, answer]) => [new RegExp(`${ESCAPE}${String(pattern)}`, "gu"), answer]);

/** Answer every question in `output` once, in the order asked. */
function answerStartQuestions(terminal) {
  let output = "";
  let answered = 0;
  terminal.onData((chunk) => {
    output += chunk;
    const asked = ANSWERS.flatMap(([pattern, answer]) =>
      [...output.matchAll(pattern)]
        .filter((match) => match.index >= answered)
        .map((match) => ({
          end: match.index + match[0].length,
          at: match.index,
          reply: answer(match),
        })),
    ).toSorted((first, second) => first.at - second.at);
    for (const { end, reply } of asked) {
      answered = Math.max(answered, end);
      setTimeout(() => terminal.write(`${ESCAPE}${reply}`), ANSWER_MS);
    }
  });
}

function spawn(context, file, args, environment) {
  // The terminal, link or multiplexer around the test run would choose the route.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR$|REX_|SSH_|TERM_PROGRAM|TMUX)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn(file, args, {
    cols: 40,
    rows: 8,
    env: { ...inherited, TERM: "xterm-256color", ...environment },
  });
  context.after(() => terminal.kill());
  let output = "";
  terminal.onData((chunk) => {
    output += chunk;
  });
  const exited = new Promise((resolve) => terminal.onExit(resolve));
  return { terminal, exited, output: () => output };
}

const moments = {
  "before the session opens": () => true,
  // The terminal never answers, so the first frame waits on the questions behind this one.
  "while the start questions are open": (output) => output.includes("\u001b[c"),
};

for (const [moment, reached] of Object.entries(moments)) {
  test(`keys typed ${moment} reach the app`, { skip }, async (context) => {
    const run = spawn(context, process.execPath, [CHILD], {});
    let typed = false;
    const type = () => {
      if (typed || !reached(run.output())) return;
      typed = true;
      run.terminal.write("abc");
    };
    run.terminal.onData(type);
    type();
    await run.exited;
    assert.ok(
      run.output().includes("\u001b]9;sytui-typeahead:abc\u0007"),
      JSON.stringify(run.output().slice(-400)),
    );
  });
}

test("keys typed all through the start arrive once and in order", { skip }, async (context) => {
  const keys = "abcdefghijklmnopqrstuvwxyz".repeat(8);
  const run = spawn(context, process.execPath, [CHILD], { KEYS: String(keys.length) });
  answerStartQuestions(run.terminal);
  let next = 0;
  const typing = setInterval(() => {
    run.terminal.write(keys[next]);
    next += 1;
    if (next === keys.length) clearInterval(typing);
  }, 4);
  context.after(() => clearInterval(typing));
  await run.exited;
  const marker = `\u001b]9;sytui-typeahead:${keys}\u0007`;
  assert.ok(run.output().includes(marker), JSON.stringify(run.output().slice(-600)));
});

// The shell reads what is left in the terminal's input once the app is gone.
const SHELL = `stty sane; "$0" "$1"; echo APPDONE; stty raw -echo min 0 time 8
left=$(dd bs=4096 count=1 2>/dev/null | od -An -c | tr -d ' \\n'); stty sane; echo "LEFT<$left>"`;

for (const screen of ["alternate-screen", "split-footer"]) {
  test(
    `${screen}: an app that exits as it starts leaves no answer at the prompt`,
    { skip },
    async (context) => {
      const run = spawn(context, "sh", ["-c", SHELL, process.execPath, CHILD], {
        QUIT: "1",
        SCREEN: screen,
      });
      answerStartQuestions(run.terminal);
      await run.exited;
      const output = run.output();
      const summary = JSON.stringify(output.slice(-600));
      assert.ok(output.includes("LEFT<>"), summary);
      // An answer that came while the line was still echoing shows as typed text.
      assert.ok(!output.includes("^["), summary);
      assert.ok(
        output.lastIndexOf("\u001b[?1049l") >= output.lastIndexOf("\u001b[?1049h"),
        summary,
      );
    },
  );
}

for (const { ending, environment, typed } of [
  { ending: "Ctrl+C", environment: { KEYS: "1000000" }, typed: "echo left-over\r".repeat(400) },
  {
    ending: "a first Ctrl+C that clears the draft and a second that quits",
    environment: { DRAFT: "1" },
    typed: `${"echo left-over ".repeat(400)}\u0003`,
  },
]) {
  test(`nothing typed before ${ending} is left for the shell`, { skip }, async (context) => {
    const run = spawn(context, "sh", ["-c", SHELL, process.execPath, CHILD], {
      BUSY_MS: "400",
      ...environment,
    });
    answerStartQuestions(run.terminal);
    let sent = false;
    run.terminal.onData(() => {
      if (sent || !run.output().includes("sytui-ready")) return;
      sent = true;
      // The first key keeps the app busy, so that the rest waits behind it.
      run.terminal.write("x");
      run.terminal.write(`${typed}\u0003`);
    });
    await run.exited;
    const output = run.output();
    const after = output.slice(output.indexOf("APPDONE"));
    assert.ok(after.includes("LEFT<>"), JSON.stringify(output.slice(-600)));
    assert.ok(!after.includes("left-over"), JSON.stringify(output.slice(-600)));
  });
}

for (const { link, delay, environment } of [
  { link: "a network hop", delay: 150, environment: {} },
  {
    link: "a slow SSH link",
    delay: 400,
    environment: { SSH_CONNECTION: "192.0.2.1 50000 192.0.2.2 22" },
  },
]) {
  test(
    `Ctrl+C with frames unanswered over ${link} leaves no answer at the prompt`,
    { skip },
    async (context) => {
      const run = spawn(context, "sh", ["-c", SHELL, process.execPath, BUSY_CHILD], {
        TERM: "xterm-kitty",
        COLORTERM: "truecolor",
        ENDING: "Ctrl+C",
        FROM: "1000",
        SCREEN: "alternate-screen",
        ...environment,
      });
      const responder = createProbeResponder({
        cols: 40,
        rows: 8,
        cellPixelWidth: 10,
        cellPixelHeight: 20,
      });
      let quit = false;
      run.terminal.onData((chunk) => {
        const reply = responder.feed(chunk);
        if (reply !== "") setTimeout(() => run.terminal.write(reply), delay);
        // Frames in pixels ask one status question each: some are still unanswered now.
        if (quit || run.output().split("\u001b[5n").length <= 5) return;
        quit = true;
        run.terminal.write("\u0003");
      });
      await run.exited;
      const output = run.output();
      const summary = JSON.stringify(output.slice(-600));
      assert.ok(output.includes("LEFT<>"), summary);
      assert.ok(!output.includes("^["), summary);
    },
  );
}
