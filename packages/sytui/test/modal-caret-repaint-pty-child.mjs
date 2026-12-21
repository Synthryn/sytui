import { createElement as h, useState } from "react";
import { Dialog, Modal, TextField, run } from "../dist/index.js";

// An open modal holding a focused text field: moving the caret must not repaint the screen.
function App() {
  const [value, setValue] = useState("abc");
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
        h(TextField, { autoFocus: true, value, onChange: setValue }),
      ),
    ),
  );
}

run(h(App));
