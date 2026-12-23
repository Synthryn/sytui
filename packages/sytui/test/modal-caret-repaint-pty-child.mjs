import { createElement as h, useEffect, useState } from "react";
import { Dialog, Input, Modal, TextField } from "@synthryn/sytui";
import { runPainted } from "./support/run-painted.mjs";

let handle;

// An open modal holding a focused text field: moving the caret must not repaint the screen.
function App() {
  const [value, setValue] = useState("abc");
  // Reports an edit once its frame is out, so the test can tell where the caret was.
  useEffect(() => {
    if (value === "abc") return;
    void handle.whenIdle().then(() => process.stdout.write(`\u001b]9;sytui-value:${value}\u0007`));
  }, [value]);
  return h(
    "view",
    { className: "flex flex-col" },
    h("text", null, "background"),
    h(
      Modal,
      { isOpen: true },
      h(
        Dialog,
        { "aria-label": "Search" },
        h(TextField, { autoFocus: true, value, onChange: setValue }, h(Input)),
      ),
    ),
  );
}

handle = await runPainted(h(App));
process.stdout.write("\u001b]9;sytui-phase:ready\u0007");
