// A small app with a shell in a pane, for trying one by hand. windows-pane-check.mjs starts it.
import { createElement, useState } from "react";
import { Button, TerminalSurface, run } from "@synthryn/sytui";

const [COMMAND, ...ARGS] =
  process.platform === "win32" ? ["powershell.exe", "-NoLogo", "-NoProfile"] : ["sh"];

function PaneApp() {
  const [open, setOpen] = useState(true);
  const [wide, setWide] = useState(true);
  const [said, setSaid] = useState("running");
  const toggle = () => {
    setSaid(open ? "closed by the button" : "running");
    setOpen(!open);
  };
  return createElement(
    "div",
    { className: "flex flex-col h-full w-full" },
    createElement(
      "span",
      null,
      "Click the box to type in it. Ctrl+\\ leaves it, then Ctrl+C ends this app.",
    ),
    createElement(
      "div",
      { className: "flex flex-row gap-2" },
      createElement(Button, { onPress: toggle }, open ? "Close the pane" : "Open the pane"),
      createElement(
        Button,
        { onPress: () => setWide(!wide) },
        wide ? "Make it narrow" : "Make it wide",
      ),
    ),
    createElement("span", null, `Shell: ${said}`),
    open &&
      createElement(TerminalSurface, {
        command: COMMAND,
        args: ARGS,
        columns: wide ? 76 : 50,
        rows: 16,
        onExit: (exit) => setSaid(`ended by itself with code ${exit.code}`),
        onError: (message) => setSaid(`ERROR ${message}`),
      }),
  );
}

await run(createElement(PaneApp)).waitUntilExit();
