// The app under kitty-centring.py and kitty-input-method.py: one page of controls. After the page has drawn it writes each
// control's cell rectangle, by name (`<size>/<control>`), to the file named on the command line. The page to type in also
// writes each field's value and caret to the second file named, once the frame that shows them has been written.
import { renameSync, writeFileSync } from "node:fs";
import { createElement as h, useEffect, useRef } from "react";
import {
  Badge,
  Button,
  Dialog,
  DialogFooter,
  Heading,
  Input,
  Modal,
  TextArea,
  TextField,
  ToggleButton,
  run,
} from "@synthryn/sytui";

const [page, out, state] = process.argv.slice(2);
let app;
const fields = { line: { value: "hello", caret: 5 }, area: { value: "", caret: 0 } };
const writeOnceShown = async (shown) => {
  await app.whenIdle();
  writeFileSync(`${state}.new`, shown);
  renameSync(`${state}.new`, state);
};
const note = (name, change) => {
  Object.assign(fields[name], change);
  const shown = JSON.stringify(fields);
  // A callback cannot wait for the frame itself, so wait for it after this one has returned.
  setImmediate(() => void writeOnceShown(shown));
};
const typedIn = (name) => ({
  onSelectionChange: ({ cursor }) => note(name, { caret: cursor }),
});
const handles = new Map();
const ref = (name) => (handle) => {
  if (handle) handles.set(name, handle);
};

const controls = (size) =>
  h(
    "div",
    { key: size, className: "flex flex-row items-start gap-[2ch]" },
    h(Button, { size, ref: ref(`${size}/save`) }, "Save"),
    h(ToggleButton, { size, defaultSelected: true, ref: ref(`${size}/bold`) }, "Bold"),
    h(Button, { size, variant: "secondary", ref: ref(`${size}/done`) }, "Done"),
    // An input's own handle is its line of text; the wrapper's rectangle is the whole field.
    h(
      "div",
      { ref: ref(`${size}/input`) },
      h(TextField, { "aria-label": size, defaultValue: "Find" }, h(Input, { size })),
    ),
  );

const PAGES = {
  // One row beside two, and a label the author starts at the left.
  beside: () => [
    h(
      "div",
      { key: "beside", className: "flex flex-row items-center gap-[2ch]" },
      h(Button, { ref: ref("default/save") }, "Save"),
      h("div", { ref: ref("badge/beside") }, h(Badge, null, "New")),
      h(Button, { className: "w-[20ch] justify-start", ref: ref("default/start") }, "Left"),
    ),
  ],
  // Two fields to type in, the first with focus. Their handles are their lines of text.
  typing: () => [
    h(
      TextField,
      {
        key: "line",
        "aria-label": "Line",
        autoFocus: true,
        defaultValue: "hello",
        onChange: (value) => note("line", { value }),
      },
      h(Input, { ref: ref("line"), ...typedIn("line") }),
    ),
    h(
      TextField,
      { key: "area", "aria-label": "Area", onChange: (value) => note("area", { value }) },
      h(TextArea, { rows: 3, ref: ref("area"), ...typedIn("area") }),
    ),
  ],
  sizes: () => ["small", "default", "large"].map(controls),
  dialog: () => [
    h(
      Modal,
      { key: "dialog", isOpen: true },
      h(
        Dialog,
        { className: "w-[50ch]" },
        h(Heading, { slot: "title" }, "Invite a teammate"),
        h(
          DialogFooter,
          null,
          h(Button, { variant: "secondary", ref: ref("default/cancel") }, "Cancel"),
          h(Button, { ref: ref("default/send") }, "Send"),
        ),
      ),
    ),
  ],
};

function App() {
  const written = useRef(false);
  useEffect(() => {
    // Rectangles exist once a frame has been laid out; ask until every control has one.
    const timer = setInterval(() => {
      const rects = [...handles].map(([name, handle]) => [name, handle.getRect()]);
      if (written.current || rects.length === 0 || rects.some(([, rect]) => rect === null)) return;
      written.current = true;
      clearInterval(timer);
      writeFileSync(out, JSON.stringify(Object.fromEntries(rects)));
    }, 100);
    return () => clearInterval(timer);
  }, []);
  return h(
    "div",
    {
      className: "flex flex-col items-start w-full h-full gap-4 p-4 bg-background text-foreground",
    },
    ...PAGES[page](),
  );
}

app = run(h(App));
await app.waitUntilExit();
