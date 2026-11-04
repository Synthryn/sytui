// Visual-QA gallery: every catalogue component family on one page per concern,
// selected with `--page N` (or SYTUI_GALLERY_PAGE). `--theme default` renders
// with the adaptive ANSI theme instead of the truecolor gallery palette.
//   COLS=120 ROWS=40 SECONDS=5 python kittysim.py out.png [--cell] -- node gallery-app.mjs --page 1
import process from "node:process";
import { runReactApp } from "sytui";
import { Stack, Text } from "sytui/ui";
import { createNativeScreen } from "./native-screen.mjs";
import { PAGES } from "./gallery/pages.mjs";
import { GALLERY_THEME } from "./gallery/theme.mjs";

function option(name) {
  const flag = process.argv.indexOf(`--${name}`);
  return flag >= 0 ? process.argv[flag + 1] : undefined;
}

function pageNumber() {
  const page = Number(option("page") ?? process.env.SYTUI_GALLERY_PAGE ?? 1);
  if (!Number.isInteger(page) || page < 1 || page > PAGES.length) {
    throw new Error(`--page must be 1..${String(PAGES.length)}`);
  }
  return page;
}

const page = PAGES[pageNumber() - 1];

const screen = createNativeScreen({
  initialState: null,
  view: () =>
    Stack({
      direction: "column",
      gap: 1,
      className: "p-1",
      children: [Text({ text: page.title, className: "fg-heading bold" }), ...page.render()],
    }),
});

await runReactApp({
  ...(option("theme") === "default" ? {} : { theme: GALLERY_THEME }),
  element: screen.element,
  actions: {},
});
