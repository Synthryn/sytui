// Drives the native library from JavaScript so a memory checker sees the generated Node-API glue at
// work: first real flows through the testing API, then every export with plausible and wrong values.
// Needs a built package. See scripts/check/memcheck-node.sh.
import assert from "node:assert/strict";
import { closeSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { render } from "@synthryn/sytui/testing";
import { createElement as h, useState } from "react";

const COLUMNS = 60;

function Form() {
  const [count, setCount] = useState(0);
  return h(
    "view",
    { className: "flex-col gap-1 p-1 border rounded-lg bg-slate-800 text-slate-100 w-full" },
    h("text", { className: "font-bold underline" }, `Hello 世界 🎉 العربية ${count}`),
    h("input", { "aria-label": "Name" }),
    h("button", { onPress: () => setCount((now) => now + 1) }, "Press"),
    h(
      "view",
      { className: "h-4 overflow-y-auto flex-col" },
      ...Array.from({ length: 30 }, (_, index) =>
        h(
          "text",
          { key: index, className: index % 2 ? "shrink-0 text-red-400" : "shrink-0 italic" },
          `row ${index} ${"=".repeat(index)}`,
        ),
      ),
    ),
  );
}

const view = await render(h(Form), { columns: COLUMNS, rows: 20 });
await view.user.keyboard("{Tab}");
await view.user.type("abc é 世");
await view.user.press(view.getByText("Press"));
await view.user.hover(view.getByText("Press"));
await view.user.scroll(view.getByText(/row 0/u), 2);
await view.user.resize(40, 12);
await view.user.advanceTime(500);
assert.match(view.frame(), /Hello/u);
await view.unmount();

const directory = join(import.meta.dirname, "../dist/native");
const library = readdirSync(directory).find((name) => name.endsWith(".node"));
assert.ok(library, `no native library in ${directory}`);
const require = createRequire(import.meta.url);
const native = require(join(directory, library));

let calls = 0;
let threw = 0;
/** Wrong values are meant to throw; the checker, not the result, is the oracle. */
const attempt = (run) => {
  calls += 1;
  try {
    const value = run();
    if (value instanceof Promise) value.catch(() => undefined);
    return value;
  } catch {
    threw += 1;
    return undefined;
  }
};

const markdown = "# T\n\n- a\n- b\n\n```js\nlet x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
attempt(() => native.markdownParse({ source: markdown.repeat(20) }));
attempt(() => native.diffText({ old: "a\nb\nc\n", new: "a\nB\nc\nd\n" }));
attempt(() =>
  native.highlightCode({
    language: "rust",
    code: 'fn main() { println!("世"); }\n'.repeat(30),
    firstLine: 0,
    lineLimit: 40,
    parseBudget: 1000,
  }),
);
attempt(() =>
  native.wrapWindow({
    text: "word 世界 🎉 ".repeat(200),
    columns: 17,
    initialColumn: 0,
    firstRow: 3,
    rowLimit: 20,
  }),
);
attempt(() =>
  native.wrapRowCount({ text: "word 世界 ".repeat(200), columns: 17, initialColumn: 0 }),
);
attempt(() => native.restoreConsole());
attempt(() => native.setConsoleRaw(false));
const sealed = attempt(() => native.createSealedExecutable(Buffer.from("#!/bin/sh\necho hi\n")));
if (sealed?.fd !== undefined) closeSync(sealed.fd);

const parser = new native.NativeInputParser({});
const sequences = [
  "abc",
  "\x1b[A",
  "\x1b[200~paste \u4e16\x1b[201~",
  "\x1b[<0;10;5M",
  "\x1b[97;5u",
  "\x1b]52;c;aGk=\x07",
  "\x1b_Gi=1;OK\x1b\\",
  "\x1b[?62;4c",
  "\xff\xfe\x80",
  `\x1b[${"9;".repeat(300)}m`,
];
for (const [index, text] of sequences.entries())
  attempt(() => parser.feed(Buffer.from(text, "latin1"), index * 10));
attempt(() => parser.advance(5000));
attempt(() => parser.resize(80, 24, 5001));
attempt(() => parser.signal("SIGWINCH", 5002));
attempt(() => parser.composition("start", "に", 1, 5003));
attempt(() => parser.beginRoute("2", 5004));
attempt(() => parser.eof(5005));
attempt(() => parser.reset());

const child = new native.NativeChildPty({
  executable: "/bin/sh",
  args: ["-c", "printf 'hi \\033[31mred\\033[0m\\n'; read x; echo got $x"],
  columns: 40,
  rows: 10,
});
await sleep(300);
attempt(() => child.poll());
attempt(() => child.write(Buffer.from("yes\n")));
attempt(() => child.resize(50, 12));
await sleep(300);
attempt(() => child.poll());
attempt(() => child.screen());
attempt(() => child.close());

const wrong = [
  undefined,
  null,
  0,
  1,
  -1,
  1.5,
  Number.NaN,
  2 ** 40,
  "",
  "1",
  "x\ud800y",
  "acquire",
  true,
  {},
  [],
  [1, "a"],
  Buffer.alloc(0),
  Buffer.from("\x00\x01\x02garbage"),
  Buffer.alloc(4096, 0xff),
  () => {},
  Symbol.iterator,
  10n,
  new Date(0),
  new Uint8Array(3),
];
const pick = (seed) => wrong[seed % wrong.length];
// These block or change the object's lifetime, so they are called only twice each.
const once = new Set([
  "waitForCommit",
  "suspendTerminal",
  "resumeTerminal",
  "dispose",
  "close",
  "setWakeHandler",
]);
const makers = {
  NativeSession: () => native.create({ headless: true }),
  NativeInputParser: () => new native.NativeInputParser({}),
  NativeChildPty: () =>
    new native.NativeChildPty({ executable: "/bin/true", args: [], columns: 10, rows: 4 }),
  NativeMotionAuthoring: () => new native.NativeMotionAuthoring(),
  NativeStyleRegistry: () => new native.NativeStyleRegistry(),
};
for (const [name, make] of Object.entries(makers)) {
  const Type = native[name];
  if (Type === undefined) continue;
  attempt(() => new Type());
  attempt(() => new Type({}));
  attempt(() => new Type(7));
  const target = attempt(make);
  if (target === undefined) continue;
  const members = Object.getOwnPropertyNames(Type.prototype).filter((key) => key !== "constructor");
  for (const key of members.filter((member) => !once.has(member))) {
    const read = attempt(() => target[key]);
    if (typeof read !== "function") continue;
    for (let seed = 0; seed < wrong.length; seed += 1) {
      attempt(() =>
        target[key](
          pick(seed),
          pick(seed * 7 + 3),
          pick(seed * 5 + 1),
          pick(seed * 11 + 2),
          pick(seed * 13 + 4),
        ),
      );
    }
  }
  for (const key of members.filter((member) => once.has(member))) {
    attempt(() => target[key]("1"));
    attempt(() => target[key]());
  }
  // A wrong receiver.
  for (const key of members) attempt(() => Type.prototype[key].call({}));
}
for (const [name, value] of Object.entries(native)) {
  if (typeof value !== "function" || /^[A-Z]/u.test(name)) continue;
  for (const argument of wrong) attempt(() => native[name](argument));
}
globalThis.gc?.();
await sleep(50);
globalThis.gc?.();
console.log(`direct calls: ${calls}, of which threw a JavaScript error: ${threw}`);
process.exit(0);
