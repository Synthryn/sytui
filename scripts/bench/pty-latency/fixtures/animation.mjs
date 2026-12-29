// A running animation for the frame-pacing scenarios: `spin` is a spinner glyph (`animate-spin`),
// `transition` is a card that a timer sends back and forth over a one second transform transition (retargeted every 900 ms, so it never rests).
import process from "node:process";
import { createElement as h, useEffect, useState } from "react";
import { run } from "@synthryn/sytui";

const kind = process.env.SYTUI_BENCH_ANIMATION ?? "spin";

function Transition() {
  const [right, setRight] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setRight((value) => !value), 900);
    return () => clearInterval(timer);
  }, []);
  return h(
    "view",
    {
      className: `w-[80px] h-[64px] rounded-lg bg-[#ff0000] transition-transform duration-1000 ease-linear ${right ? "translate-x-[400px]" : ""}`,
    },
    h("text", null, "moving"),
  );
}

run(
  h(
    "view",
    { className: "flex flex-col w-full h-full bg-zinc-900 p-[16px]" },
    h("text", null, "animation: ready"),
    kind === "spin" ? h("text", { className: "animate-spin" }, "x") : h(Transition),
  ),
);
