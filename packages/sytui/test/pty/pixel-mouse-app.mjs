import { createElement as h, useState } from "react";
import { ColorArea, Slider, SliderThumb, SliderTrack, run, useApp } from "@synthryn/sytui";

// An app whose values show how finely it follows the pointer.
let onKey = () => undefined;

function Screen() {
  const app = useApp();
  const [volume, setVolume] = useState(50);
  const [seen, setSeen] = useState([50]);
  const [colour, setColour] = useState("none");
  const [held, setHeld] = useState("idle");
  const [presses, setPresses] = useState(0);
  onKey = (text) => {
    if (text === "Q") setTimeout(() => app.exit(), 0);
    if (text === "R") app.setMouseReporting(false);
    if (text === "T") app.setMouseReporting(true);
  };
  return h(
    "div",
    { className: "flex-col" },
    h(
      Slider,
      {
        "aria-label": "Volume",
        value: volume,
        onChange: (next) => {
          setVolume(next);
          setSeen((values) => [...values, next]);
        },
        style: { width: "20ch" },
      },
      h(SliderTrack, null, h(SliderThumb)),
    ),
    h("div", null, `volume ${volume} values ${new Set(seen).size}`),
    h(ColorArea, {
      defaultValue: "hsb(210, 50%, 50%)",
      colorSpace: "hsb",
      xChannel: "saturation",
      yChannel: "brightness",
      style: { width: "4ch", height: 32, overflow: "hidden", flexShrink: 0 },
      onChange: (next) => setColour(String(Math.round(next.getChannelValue("saturation")))),
    }),
    h("div", null, `saturation ${colour}`),
    h(
      "button",
      {
        onPointerDown: () => setHeld("down"),
        onPointerUp: () => setHeld("up"),
        onPointerCancel: () => setHeld("cancelled"),
        onClick: () => setPresses((count) => count + 1),
      },
      "hold",
    ),
    h("div", null, `held ${held} presses ${presses}`),
  );
}

run(h(Screen), {
  advanced: {
    interrupts: { enabled: false },
    onRead(receipt) {
      for (const event of receipt.events) if (event.type === "text") onKey(event.text);
    },
  },
});
