import { createElement, useState } from "react";
import { Button, Link, Text, run } from "@synthryn/sytui";

const row = (className, text) => createElement(Text, { className }, text);
let swap;
function Screen() {
  const [swapped, setSwapped] = useState(false);
  swap = () => setSwapped(true);
  return createElement(
    "view",
    { className: "flex flex-col" },
    swapped
      ? row("cursor-help", "help")
      : createElement(Link, { href: "https://example.com" }, "link"),
    createElement("input", { "aria-label": "name" }),
    createElement(Button, { isDisabled: true }, "off"),
    row("cursor-wait", "busy"),
    row("", "plain"),
  );
}

const handle = run(createElement(Screen), {
  keymap: [{ id: "swap", title: "swap", source: "application", keys: "s" }],
  actions: { swap: () => swap() },
});
await handle.waitUntilExit();
