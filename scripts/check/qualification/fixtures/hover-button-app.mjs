// Qualification fixture: the Counter of packages/sytui/docs/quickstart.md with a red Button eight cells wide
// (80 px at the harness' 10 px cells), styled by SYTUI_QUAL_CLASSES. The second line says whether
// the Button is hovered, so a run shows on either route that the pointer reached it.
import process from "node:process";
import { createElement as h, useState } from "react";
import { Button, run } from "sytui";

const classes = process.env.SYTUI_QUAL_CLASSES ?? "";

function App() {
  const [count, setCount] = useState(0);
  const [hovered, setHovered] = useState(false);
  return h(
    "view",
    { className: "flex flex-col w-full h-full bg-zinc-900" },
    h("text", { className: "font-bold" }, "Counter"),
    h("text", {}, `count: ${String(count)} hover: ${hovered ? "on" : "off"}`),
    h("text", {}, ""),
    h(
      Button,
      {
        className: `bg-[#ff0000] text-white ${classes}`,
        style: { width: "8ch", marginLeft: "4ch" },
        onHoverChange: setHovered,
        onPress: () => setCount((value) => value + 1),
      },
      "Add one",
    ),
  );
}

await run(h(App)).waitUntilExit();
