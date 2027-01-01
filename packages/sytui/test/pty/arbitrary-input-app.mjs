import { createElement as h, useState } from "react";
import { Button, run, Scrollback, useApp } from "@synthryn/sytui";

const screenMode = process.argv[2];

function Screen() {
  const app = useApp();
  const [draft, setDraft] = useState("");
  const [presses, setPresses] = useState(0);
  const onKeyDown = (event) => {
    if (event.key === "F12") app.exit();
  };
  return h(
    "view",
    { className: "flex flex-col", onKeyDown },
    screenMode === "split-footer"
      ? h(Scrollback, { items: ["printed above"] }, (line) => h("text", { key: line }, line))
      : null,
    h("text", { className: "hover:bg-red-500" }, `ready, pressed ${presses}`),
    h(Button, { onPress: () => setPresses((count) => count + 1) }, "press"),
    h("textarea", { autoFocus: true, value: draft, onChange: setDraft }),
  );
}

run(h(Screen), {
  advanced: {
    screenMode,
    mouseCapture: "capture",
    ...(screenMode === "split-footer" ? { footerHeight: 5 } : {}),
  },
});
