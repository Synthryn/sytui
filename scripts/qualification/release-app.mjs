// The app under kitty-images.py: streamed Markdown, a sheet and buttons that are drawn as pictures.
import { createElement as h, useState } from "react";
import { Button, Dialog, DialogTrigger, Heading, Markdown, Sheet, run } from "@synthryn/sytui";

const ANSWER =
  "Here is a **streamed** answer.\n\n- point one\n- point two\n\n```ts\nconst answer = 42;\n```";

function App() {
  const [messages, setMessages] = useState([]);
  const send = () => {
    const id = messages.length;
    let length = 0;
    const timer = setInterval(() => {
      length += 6;
      setMessages((all) => [...all.slice(0, id), ANSWER.slice(0, length)]);
      if (length >= ANSWER.length) clearInterval(timer);
    }, 50);
  };
  return h(
    "div",
    { className: "flex flex-col w-full h-full gap-1 p-1 bg-background text-foreground" },
    h(
      "div",
      { className: "flex flex-row gap-1" },
      h(Button, { autoFocus: true, onPress: send }, "Send"),
      h(
        DialogTrigger,
        null,
        h(Button, null, "Settings"),
        h(
          Sheet,
          { side: "right", isDismissable: true },
          h(
            Dialog,
            null,
            h(Heading, { slot: "title" }, "Display settings"),
            h(Button, { slot: "close", variant: "primary" }, "Save"),
          ),
        ),
      ),
    ),
    messages.map((source, id) =>
      h(
        "div",
        { key: id, className: "flex flex-col self-start px-1 bg-muted rounded-md" },
        h(Markdown, { source }),
      ),
    ),
  );
}

await run(h(App)).waitUntilExit();
