import { createElement as h, useState } from "react";
import { TextArea, run } from "../dist/index.js";

// A focused text field and nothing else: an idle screen must not write.
function App() {
  const [value, setValue] = useState("caret-ready");
  return h(TextArea, { autoFocus: true, value, onChange: setValue });
}

run(h(App));
