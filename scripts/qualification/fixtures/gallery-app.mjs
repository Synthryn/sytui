// Visual-QA gallery: every catalogue component family on one page per concern,
// selected with `--page N` (or SYTUI_GALLERY_PAGE). Render it on the Kitty and
// forced cell routes and read the screenshots:
//   COLS=120 ROWS=40 SECONDS=5 python kittysim.py out.png [--cell] -- node gallery-app.mjs --page 1
import process from "node:process";
import { createAppSource, runApp } from "sytui";
import { Stack, Text } from "sytui/ui";
import { PAGES } from "./gallery/pages.mjs";

function pageNumber() {
  const flag = process.argv.indexOf("--page");
  const raw = flag >= 0 ? process.argv[flag + 1] : process.env.SYTUI_GALLERY_PAGE;
  const page = Number(raw ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > PAGES.length) {
    throw new Error(`--page must be 1..${String(PAGES.length)}`);
  }
  return page;
}

const page = PAGES[pageNumber() - 1];

await runApp({
  source: createAppSource({
    initialState: null,
    render: () =>
      Stack({
        direction: "column",
        gap: 1,
        className: "p-1",
        children: [
          Text({ text: `${page.title}`, className: "fg-heading bold" }),
          ...page.render(),
        ],
      }),
  }),
  actions: {},
});
