// The app under kitty-latency.py: every press of the space bar changes the colour of the whole screen.
import { createElement as h, useState } from "react";
import { run } from "@synthryn/sytui";

function App() {
  const [isOn, setOn] = useState(false);
  return h("div", {
    autoFocus: true,
    tabIndex: 0,
    className: `w-full h-full ${isOn ? "bg-[#00ff00]" : "bg-[#0000ff]"}`,
    onKeyDown: (event) => {
      if (event.key === " ") setOn(!isOn);
    },
  });
}

await run(h(App)).waitUntilExit();
