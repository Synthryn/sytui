// Runs in the PTY of late-answer-scroll-pty.test.mjs: scrolls boxes and lets their content grow while
// the terminal has not answered yet, and says when nothing is left to draw.
import { existsSync } from "node:fs";
import { createElement as h, createRef, useEffect, useState } from "react";
import { run, VirtualFeed } from "@synthryn/sytui";
import { until } from "./support/until.mjs";

const COUNT = 30;
const items = Array.from({ length: COUNT }, (_, index) => index);
const refs = Object.fromEntries(
  ["tail", "middle", "read", "plain", "reversed"].map((name) => [name, createRef()]),
);
let grow;

const lines = (name, index, count) =>
  Array.from({ length: count }, (_, line) => h("div", { key: line }, `${name} ${index}.${line}`));

function Feed({ name, tall, position, grown }) {
  return h(VirtualFeed, {
    ref: refs[name],
    className: "flex-1",
    items,
    getKey: (index) => index,
    initialPosition: position,
    renderItem: (index) => h("div", null, lines(name, index, index === tall ? grown : 1)),
  });
}

function Box({ name, tall, grown, className }) {
  return h(
    "div",
    { ref: refs[name], className: `flex flex-1 min-h-0 overflow-y-auto ${className}` },
    items.map((index) =>
      h(
        "div",
        { key: index, className: "shrink-0" },
        lines(name, index, index === tall ? grown : 1),
      ),
    ),
  );
}

function App() {
  const [grown, setGrown] = useState(1);
  useEffect(() => void (grow = setGrown), []);
  return h(
    "div",
    { className: "flex w-full h-full" },
    h(Feed, { name: "tail", tall: COUNT - 1, position: "tail", grown }),
    h(Feed, { name: "middle", tall: 8, position: "start", grown }),
    h(Feed, { name: "read", tall: 7, position: "tail", grown }),
    h(Box, { name: "plain", tall: 2, grown, className: "flex-col" }),
    h(Box, { name: "reversed", tall: 0, grown, className: "flex-col-reverse" }),
    // Its picture tells the parent that the app has moved to graphics.
    h("div", { className: "w-16 h-5 rounded-2xl bg-gradient-to-r from-indigo-700 to-sky-500" }),
  );
}

const app = run(h(App), {
  text: "terminal",
  // The marks have to reach the parent while the app is on screen.
  advanced: { externalOutputMode: "passthrough" },
});
const mark = (type) => process.stdout.write(`\u001b]7777;${type}\u0007`);
// The parent answers F12 if the app wrote nothing since the last mark, F11 otherwise.
const answer = () =>
  new Promise((resolve) => {
    const receive = (data) => {
      const text = String(data);
      const quiet = text.includes("\u001b[24~");
      if (!quiet && !text.includes("\u001b[23~")) return;
      process.stdin.removeListener("data", receive);
      resolve(quiet);
    };
    process.stdin.on("data", receive);
    mark("sync");
  });
const settled = async () => {
  for (let quiet = false; !quiet;) {
    await app.whenIdle();
    quiet = await answer();
  }
};

const { signal } = new AbortController();
await until(
  signal,
  () => refs.tail.current?.isAtTail() && refs.plain.current?.getScroll() !== null,
);
await settled();
refs.middle.current.scrollToIndex(10, "start");
refs.read.current.scrollBy(-9);
refs.plain.current.scrollTo(6);
await settled();
// Above the rows on screen, and at the newest one: layout moves the boxes, nobody asks for it.
grow(4);
await settled();
mark("drawn");
await until(signal, () => existsSync(process.env.SYTUI_TEST_PHASE_GATE));
await settled();
mark(`done:${refs.tail.current.isAtTail()}`);
