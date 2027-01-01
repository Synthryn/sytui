// The application render.mjs captures. SYTUI_MEDIA_PICTURE names what it shows:
// `page:<slug>` a showcase page, `demo:<slug>` one component's example, `sizing:<right|wrong>` the
// two buttons of docs/guides/sizing.md, `web:page` the page of docs/guides/from-web.md.
import process from "node:process";
import { Button, Input, ThemeProvider } from "@synthryn/sytui";
import { createElement as h } from "react";
import {
  COMPONENT_DOCS,
  Showcase,
  THEMES,
  THEME_INFO,
  completeTheme,
} from "../../showcase/dist/index.js";
import { PAGE } from "./from-web-page.mjs";

const [kind, name] = (process.env.SYTUI_MEDIA_PICTURE ?? "").split(":");

function frame(className, ...children) {
  return h(
    ThemeProvider,
    { theme: completeTheme(THEMES.dark), mode: THEME_INFO.dark.scheme },
    h(
      "div",
      { className: `w-full h-full bg-background text-foreground ${className}` },
      ...children,
    ),
  );
}

function demo() {
  const doc = COMPONENT_DOCS.find((entry) => entry.slug === name);
  if (doc === undefined) throw new Error(`no component named ${name}`);
  const example = h(doc.Demo);
  const staged =
    doc.stage === "wide"
      ? h("div", { className: "flex flex-col w-full max-w-[56ch]" }, example)
      : doc.stage === "center"
        ? h("div", { className: "flex flex-row justify-center w-full" }, example)
        : example;
  // A tooltip opens when focus moves to its trigger, so its picture needs a second, blank stop.
  const elsewhere = name === "tooltip" ? h("div", { tabIndex: 0, className: "w-1 h-4" }) : null;
  return frame(
    `flex flex-col p-4 ${doc.stage === "fill" ? "" : "items-center"}`,
    staged,
    elsewhere,
  );
}

function sizing() {
  const right = name === "right";
  return frame(
    "flex flex-row items-start gap-[2ch] p-4",
    h(Input, {
      "aria-label": "Name",
      className: "w-[20ch]",
      defaultValue: "Ada",
      autoFocus: right,
    }),
    h(Button, right ? null : { className: "h-[4rem] px-[6ch] items-start" }, "Save"),
    h(Button, { variant: "secondary", ...(right ? {} : { className: "h-4 px-[1ch]" }) }, "Cancel"),
  );
}

export function App() {
  if (kind === "demo") return demo();
  if (kind === "sizing") return sizing();
  if (kind === "page") return h(Showcase, { initialSlug: name });
  if (kind === "web") return PAGE;
  throw new Error(
    "set SYTUI_MEDIA_PICTURE to page:<slug>, demo:<slug>, sizing:<right|wrong> or web:page",
  );
}
