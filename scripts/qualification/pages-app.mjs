// The app under real-terminals.py: `pages-app.mjs <page> [mono | <rects file>]`. The pages `alpha`
// and `beta` share pictures and differ in others; `n` on the keyboard goes from one to the other.
// With `mono` every word is in the terminal's cells, never a picture. The page `seams` writes each
// measured area's cell rectangle, by name, to the rects file.
import { writeFileSync } from "node:fs";
import { createElement as h, useEffect, useRef, useState } from "react";
import { run } from "@synthryn/sytui";

const [initial, extra] = process.argv.slice(2);
const mono = extra === "mono";
const rectsPath = mono ? undefined : extra;
const AREAS = 4;
const handles = new Map();
const area = (name) => (handle) => {
  if (handle) handles.set(name, handle);
};

const box = (className, ...children) => h("div", { className }, ...children);
const line = (text, className = "") => h("span", { className }, text);
const heading = (text) => line(text, mono ? "" : "font-sans text-2xl");

// One colour all over, drawn as a picture because it is a gradient.
const PICTURE = "bg-gradient-to-r from-[#1d4ed8] to-[#1d4ed8]";
const CELLS = "bg-[#1d4ed8]";
const footer = () => box("w-[30ch] rounded-lg bg-[#334155] px-[2ch] py-[16px]", line("tide table"));

const PAGES = {
  alpha: () => [
    line("page-alpha", "font-mono"),
    heading("Orchard"),
    box(
      "flex flex-col w-[30ch] rounded-xl bg-gradient-to-r from-[#3730a3] to-[#0369a1] px-[2ch] py-[16px]",
      line("apples pears"),
    ),
    box("w-[30ch] rounded-md border-4 border-[#f59e0b] px-[2ch]", line("quinces")),
    footer(),
  ],
  beta: () => [
    line("page-beta", "font-mono"),
    heading("Harbour"),
    box(
      "flex flex-col w-[30ch] rounded-xl bg-gradient-to-r from-[#9f1239] to-[#c2410c] px-[2ch] py-[16px]",
      line("anchors ropes"),
    ),
    footer(),
    box(
      "w-[20ch] rounded-2xl ring-2 ring-[#0ea5e9] bg-[#1e293b] px-[2ch] py-[16px]",
      line("buoys"),
    ),
  ],
  seams: () => [
    // A picture over cells, without a gap.
    h(
      "div",
      { ref: area("joined"), className: "flex flex-col w-[48ch]" },
      box(`w-full h-[96px] ${PICTURE}`),
      box(`w-full h-[32px] ${CELLS}`),
    ),
    // A picture's corners beside its own straight middle.
    h("div", { ref: area("rounded"), className: `w-[48ch] h-[80px] rounded-xl ${CELLS}` }),
    // Four corner pictures that meet each other.
    h("div", { ref: area("small"), className: `w-[4ch] h-[32px] rounded-xl ${CELLS}` }),
    // Text drawn as a picture on its background, and under other such text.
    h(
      "div",
      { ref: area("text"), className: `flex flex-col w-[48ch] px-[2ch] py-[16px] ${CELLS}` },
      line("Even around large text", "font-sans text-2xl text-[#ffffff]"),
      line("and between its lines", "font-sans text-2xl text-[#ffffff]"),
      line("and around cells", "font-mono text-[#ffffff]"),
    ),
  ],
};

function App() {
  const [page, setPage] = useState(initial);
  const written = useRef(false);
  useEffect(() => {
    const turn = (data) => {
      if (String(data) === "n") setPage((shown) => (shown === "alpha" ? "beta" : "alpha"));
    };
    process.stdin.on("data", turn);
    return () => process.stdin.off("data", turn);
  }, []);
  useEffect(() => {
    if (rectsPath === undefined) return undefined;
    // Rectangles exist once a frame has been laid out; ask until every area has one.
    const timer = setInterval(() => {
      const rects = [...handles].map(([name, handle]) => [name, handle.getRect()]);
      if (written.current || rects.length < AREAS || rects.some(([, rect]) => rect === null))
        return;
      written.current = true;
      clearInterval(timer);
      writeFileSync(rectsPath, JSON.stringify(Object.fromEntries(rects)));
    }, 100);
    return () => clearInterval(timer);
  }, []);
  return h(
    "div",
    {
      key: page,
      className: `flex flex-col items-start w-full h-full gap-[16px] px-[1ch] bg-[#000000] text-[#e2e8f0] ${mono ? "font-mono" : ""}`,
    },
    ...PAGES[page](),
  );
}

await run(h(App)).waitUntilExit();
